import { randomUUID } from "node:crypto";
import { Redis } from "@upstash/redis";
import type { MetaErrorCategory } from "./alerts";
import { BACKOFF_RESET_MS, type AppUsage, type BucUsage } from "./hardened";
import type { Media } from "./ig";
import { freshCount, migrateRule, type DmEvent, type RuleScope } from "./util";

// Vercel's Upstash integration sets KV_REST_API_*; a direct Upstash setup uses UPSTASH_REDIS_REST_*.
const redis = new Redis({
  url: process.env.KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL!,
  token: process.env.KV_REST_API_TOKEN ?? process.env.UPSTASH_REDIS_REST_TOKEN!,
  latencyLogging: !!process.env.DEBUG_TIMING, // logs every Redis round trip; set DEBUG_TIMING=1 to profile
});

const WEEK = 7 * 24 * 60 * 60;

export type Account = { igId: string; username: string };

export type Rule = {
  enabled: boolean;
  keywords: string; // comma-separated, empty = any comment
  dmMessages: string[]; // 1-10 variants of the first DM (reply to the comment); one is picked at random per comment
  optInButtonText?: string; // the button under the first DM; missing = DEFAULT_OPT_IN_BUTTON
  linkMessage: string; // the promised link / repo / code; with a link button, the text above the button
  // Optional "open website" button under the link message (2nd DM). Missing on older rules = plain text.
  linkUrl?: string;
  linkButtonText?: string; // max 20 characters
  followGate: boolean;
  followText: string; // sent when follow gate is on and they don't follow yet
  publicReplies: string[]; // 0-10 variants posted under the comment, one picked at random; empty = off
  // Missing on rules saved before scopes existed = "reel". Rules are keyed by media id ("reel") or "g<hex>" (global).
  scope?: RuleScope;
  createdAt?: number; // ms; "next" / "future" rules cover reels published at or after this
  boundMediaId?: string; // "next" rule: the reel it attached itself to (on that reel's first comment)
};

export const getAccount = () => redis.get<Account>("account");
export const setAccount = (a: Account) => redis.set("account", a);

export const DEFAULT_RULE: Rule = {
  enabled: true,
  keywords: "",
  // The first DM only carries the greeting and the opt-in button; the link follows the tap.
  dmMessages: [
    "Salut {username} ! Merci pour ton commentaire 🙌 Tu veux recevoir le lien ? Appuie sur le bouton 👇",
    "Hello {username} 👋 Merci d'avoir commenté ! Je t'envoie le lien ? Appuie juste en dessous 👇",
  ],
  linkMessage: "",
  followGate: false,
  followText: "Presque ! Abonne-toi d'abord, puis appuie sur « Je suis abonné ✅ » et je t'envoie le lien 🙏",
  publicReplies: [
    "Je t'ai envoyé un DM 📩",
    "Regarde tes DM 🔥",
    "C'est envoyé ! Vérifie tes demandes de messages si tu ne le vois pas 📬",
  ],
};

// Rules saved before variants existed (replyText / publicReply strings) are converted on first read and written
// back, so the Upstash data migrates itself without a one-off script.
async function migrated(rules: Record<string, Rule>) {
  const changed: Record<string, Rule> = {};
  for (const [id, raw] of Object.entries(rules)) {
    const { rule, migrated } = migrateRule(raw, DEFAULT_RULE.publicReplies);
    rules[id] = rule as Rule;
    if (migrated) changed[id] = rule as Rule;
  }
  if (Object.keys(changed).length) {
    await redis.hset("rules", changed).catch((e) => console.error("Rule migration write failed:", e));
    console.log(`Migrated ${Object.keys(changed).length} rule(s) to message variants`);
  }
  return rules;
}

// Rules, their events and the pending/button payloads are all keyed by rule key: the media id for a one-reel rule,
// "g<hex>" for a global rule (lib/util.ts isRuleKey).
export const getRules = async () => migrated((await redis.hgetall<Record<string, Rule>>("rules")) ?? {});
export async function getRule(key: string) {
  const rule = await redis.hget<Rule>("rules", key);
  return rule ? (await migrated({ [key]: rule }))[key] : null;
}
export const setRule = (key: string, rule: Rule) => redis.hset("rules", { [key]: rule });
export const deleteRule = (key: string) => Promise.all([redis.hdel("rules", key), redis.del(`events:${key}`, `bound:${key}`)]);

/**
 * Attaches a "next reel" rule to `mediaId`, once: SET NX on bound:<key> settles a race between comments on two
 * new reels. Returns the reel the rule ends up attached to (this one, or the one that won).
 */
export async function bindNextRule(key: string, mediaId: string) {
  const won = (await redis.set(`bound:${key}`, mediaId, { nx: true })) === "OK";
  const bound = won ? mediaId : ((await redis.get<string>(`bound:${key}`)) ?? mediaId);
  const rule = await redis.hget<Rule>("rules", key);
  if (rule && rule.boundMediaId !== bound) await redis.hset("rules", { [key]: { ...rule, boundMediaId: bound } });
  return String(bound);
}
/** Re-arms a "next reel" rule (scope changed, or Sam asked to wait for the following reel). */
export const unbindNextRule = (key: string) => redis.del(`bound:${key}`);

// shortcut: keeps the latest 1000 events per video; move to a real database if videos get more comments than that.
export const logEvent = (key: string, e: DmEvent) =>
  redis.pipeline().lpush(`events:${key}`, e).ltrim(`events:${key}`, 0, 999).exec();
export const getEvents = async (key: string) => (await redis.lrange<DmEvent>(`events:${key}`, 0, 999)) ?? [];

/**
 * Deletes events older than `maxAgeMs` on every rule (one reel or global) (daily cron, app/api/cron/purge-events).
 * Events of deleted automations are already gone (deleteRule). Returns how many events were removed.
 */
export async function purgeOldEvents(maxAgeMs: number, now = Date.now()) {
  const keys = (await redis.hkeys("rules")) ?? [];
  let removed = 0;
  for (const id of keys) {
    const key = `events:${id}`;
    const events = (await redis.lrange<DmEvent>(key, 0, 999)) ?? [];
    const keep = freshCount(events, now - maxAgeMs);
    if (keep === events.length) continue;
    removed += events.length - keep;
    // shortcut: an event pushed between the read and the trim survives until the next run (it is new anyway).
    if (keep === 0) await redis.del(key);
    else await redis.ltrim(key, 0, keep - 1);
  }
  return removed;
}

/** Events for several videos in one Redis round trip. */
export async function getEventsMany(keys: string[]): Promise<DmEvent[][]> {
  if (!keys.length) return [];
  const p = redis.pipeline();
  for (const key of keys) p.lrange(`events:${key}`, 0, 999);
  return ((await p.exec()) as (DmEvent[] | null)[]).map((e) => e ?? []);
}

// Caches for slow Meta lookups (see lib/media.ts and lib/ig.ts).
export type VideoCache = { at: number; videos: Media[] };
export const getVideoCache = () => redis.get<VideoCache>("videos_cache");
export const setVideoCache = (videos: Media[], ttl: number) => redis.set("videos_cache", { at: Date.now(), videos }, { ex: ttl });
export const clearVideoCache = () => redis.del("videos_cache");

// Publication date and type of a commented media, for global rules (lib/media.ts mediaInfo). Neither changes.
export type MediaInfo = { timestamp: string; media_type: string };
export const getMediaInfo = (id: string) => redis.get<MediaInfo>(`media_info:${id}`);
export const setMediaInfo = (id: string, v: MediaInfo) => redis.set(`media_info:${id}`, v, { ex: 30 * 24 * 60 * 60 });

type PageTokenCache = { envHash: string; token: string };
export const getCachedPageToken = () => redis.get<PageTokenCache>("page_token_cache");
export const setCachedPageToken = (v: PageTokenCache, ttl: number) => redis.set("page_token_cache", v, { ex: ttl });
export const clearCachedPageToken = () => redis.del("page_token_cache");

// shortcut: one pending rule per commenter (latest comment wins); store a list if people often comment on several videos at once.
export const setPending = (igsid: string, ruleKey: string) => redis.set(`pending:${igsid}`, ruleKey, { ex: WEEK });
export const getPending = (igsid: string) => redis.get<string>(`pending:${igsid}`);
export const clearPending = (igsid: string) => redis.del(`pending:${igsid}`);

// Delayed sends (lib/queue.ts). takeJob reads and deletes in one step, so each job runs at most once.
// "comment" = the private reply to a comment; "tap" = the answer to an opt-in that came in during the night blackout.
export type CommentJob = { type: "comment"; key: string; commentId: string; mediaId: string; from: string; username?: string };
export type SendJob = CommentJob | { type: "tap"; key: string; from: string };
export const saveJob = (id: string, job: SendJob) => redis.set(`job:${id}`, job, { ex: 24 * 60 * 60 });
export const takeJob = (id: string) => redis.getdel<SendJob>(`job:${id}`);
export const deleteJob = (id: string) => redis.del(`job:${id}`);

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

// Sends to Meta over the last hour, those refused with a 403, and every send refused with a 4xx (403 included).
const SENDS = "send_outcomes:all";
const FORBIDDEN = "send_outcomes:403";
const ERRORS = "send_outcomes:errors";

// Every send over the last 24 hours, for the usage endpoint only: no cap is derived from it any more. Kept apart from
// SENDS, which turning the kill switch off clears.
const SEND_LOG = "send_log";

export type SendOutcome = "ok" | "forbidden" | "error";

/** Records one send and returns the totals over the last hour, this one included. */
export async function recordSend(outcome: SendOutcome, now = Date.now()) {
  const entry = { score: now, member: randomUUID() };
  const p = redis.multi();
  p.zadd(SEND_LOG, entry).zremrangebyscore(SEND_LOG, 0, now - DAY_MS).pexpire(SEND_LOG, DAY_MS);
  p.zadd(SENDS, entry);
  if (outcome === "forbidden") p.zadd(FORBIDDEN, entry);
  if (outcome !== "ok") p.zadd(ERRORS, entry);
  for (const key of [SENDS, FORBIDDEN, ERRORS]) p.zremrangebyscore(key, 0, now - HOUR_MS).pexpire(key, HOUR_MS);
  const r = (await p.zcard(SENDS).zcard(FORBIDDEN).zcard(ERRORS).exec()) as number[];
  return { sends: r[r.length - 3], forbidden: r[r.length - 2], errors: r[r.length - 1] };
}

/**
 * Failed reads from Meta (follow check, media), one key per UTC day (simplechat:errors:reads:YYYY-MM-DD) kept 7 days.
 * For visibility only: never turns the kill switch on. Returns that day's count.
 */
export const READ_ERRORS_TTL = 7 * 24 * 60 * 60;
export async function recordReadError(now = Date.now()) {
  const key = `simplechat:errors:reads:${new Date(now).toISOString().slice(0, 10)}`;
  const [count] = (await redis.multi().incr(key).expire(key, READ_ERRORS_TTL).exec()) as [number, number];
  return count;
}

/** Sends over the last hour and the last 24 hours (observability only). */
export async function sendCounts(now = Date.now()) {
  const [hour, day] = (await redis.multi().zcount(SEND_LOG, now - HOUR_MS + 1, "+inf").zcount(SEND_LOG, now - DAY_MS + 1, "+inf").exec()) as number[];
  return { hour, day };
}

// ─── Meta rate limits (lib/guard.ts) ─────────────────────────────────────
// Calls to Meta over the last hour (reads included), for the hard cap of MAX_CALLS_PER_HOUR.
const META_CALLS = "meta_calls";
export async function recordMetaCall(now = Date.now()) {
  await redis
    .multi()
    .zadd(META_CALLS, { score: now, member: randomUUID() })
    .zremrangebyscore(META_CALLS, 0, now - HOUR_MS)
    .pexpire(META_CALLS, HOUR_MS)
    .exec();
}
/** Calls over the last hour, and when the oldest of them was made (null if none). */
export async function metaCalls(now = Date.now()) {
  const [count, oldest] = (await redis
    .multi()
    .zcount(META_CALLS, now - HOUR_MS + 1, "+inf")
    .zrange(META_CALLS, now - HOUR_MS + 1, "+inf", { byScore: true, offset: 0, count: 1, withScores: true })
    .exec()) as [number, (string | number)[]];
  return { count, oldest: oldest.length >= 2 ? Number(oldest[1]) : null };
}

// The last usage headers Meta sent (kept a day: past that they say nothing about now).
export type SeenUsage<T> = T & { at: number };
export const saveAppUsage = (u: SeenUsage<AppUsage>) => redis.set("meta_usage:app", u, { ex: 24 * 60 * 60 });
export const saveBucUsage = (u: SeenUsage<BucUsage>) => redis.set("meta_usage:buc", u, { ex: 24 * 60 * 60 });
export const getAppUsage = () => redis.get<SeenUsage<AppUsage>>("meta_usage:app");
export const getBucUsage = () => redis.get<SeenUsage<BucUsage>>("meta_usage:buc");

// Pause: no send before `until`. Only ever pushed later, never shortened by a shorter pause.
export type Pause = { until: number; reason: string };
const PAUSE = "simplechat:pause";
export const getPause = () => redis.get<Pause>(PAUSE);
/** Returns true if the pause was set or pushed later. */
export async function extendPause(pause: Pause, now = Date.now()) {
  const current = await getPause();
  if (current && current.until >= pause.until) return false;
  await redis.set(PAUSE, pause, { px: Math.max(1, pause.until - now) });
  return true;
}

/** One more rate-limit error from Meta: returns the strike number (1, 2, 3...), back to 1 after a calm half hour. */
export async function rateLimitStrike() {
  const [strike] = (await redis.multi().incr("simplechat:ratelimit:strikes").pexpire("simplechat:ratelimit:strikes", BACKOFF_RESET_MS).exec()) as [number, number];
  return strike;
}

// The last Meta errors of each category (lib/alerts.ts), newest first, for GET /api/admin/usage. No user ids.
export type RecentMetaError = {
  at: number;
  kind: "send" | "read";
  status: number;
  code?: number;
  type?: string;
  message?: string;
  endpoint: string;
  trace_id?: string;
  call_count_at_time?: number;
};
export const RECENT_ERRORS = 10;
export const META_ERROR_LISTS: readonly MetaErrorCategory[] = ["rate_limit_app", "permission_denied", "rate_limit_business_use_case", "other"];
export async function recordMetaError(category: MetaErrorCategory, e: RecentMetaError) {
  const key = `meta_errors:${category}`;
  await redis.multi().lpush(key, e).ltrim(key, 0, RECENT_ERRORS - 1).expire(key, WEEK).exec();
}
export async function recentMetaErrors() {
  const lists = await Promise.all(META_ERROR_LISTS.map((c) => redis.lrange<RecentMetaError>(`meta_errors:${c}`, 0, RECENT_ERRORS - 1)));
  return Object.fromEntries(META_ERROR_LISTS.map((c, i) => [c, lists[i]])) as Record<MetaErrorCategory, RecentMetaError[]>;
}

// Kill switch: "1" = nothing is sent. Can also be set by hand in the Upstash console.
const KILL = "simplechat:kill";
export const getKill = async () => String(await redis.get(KILL)) === "1";
/** Returns whether it was already on. */
export async function setKill(on: boolean) {
  // Resuming starts a fresh 403 window: the refusals that stopped sending must not stop it again on their own.
  if (!on) return (await redis.del(KILL, SENDS, FORBIDDEN, ERRORS)) > 0;
  return String(await redis.set(KILL, "1", { get: true })) === "1";
}

/** True the first time an id is seen (Meta can redeliver webhooks). */
export const firstTime = async (id: string) => (await redis.set(`seen:${id}`, 1, { nx: true, ex: WEEK })) === "OK";
