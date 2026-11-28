import { Redis } from "@upstash/redis";
import type { Media } from "./ig";
import type { DmEvent } from "./util";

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
  replyText: string; // first DM sent as a reply to the comment
  linkMessage: string; // the promised link / repo / code
  followGate: boolean;
  followText: string; // sent when follow gate is on and they don't follow yet
  publicReply?: string; // replies posted under the comment, one per line (random pick); empty = off; missing on older rules
};

export const getAccount = () => redis.get<Account>("account");
export const setAccount = (a: Account) => redis.set("account", a);

export const DEFAULT_RULE: Rule = {
  enabled: true,
  keywords: "",
  replyText: "Salut {username} ! Merci pour ton commentaire 🙌 Voici ce que je t'avais promis :",
  linkMessage: "",
  followGate: false,
  followText: "Presque ! Abonne-toi d'abord, puis appuie sur « Je suis abonné ✅ » et je t'envoie le lien 🙏",
  publicReply: "Je t'ai envoyé un DM 📩\nRegarde tes DM 🔥\nC'est envoyé ! Vérifie tes demandes de messages si tu ne le vois pas 📬",
};

export const getRules = async () => (await redis.hgetall<Record<string, Rule>>("rules")) ?? {};
export const getRule = (mediaId: string) => redis.hget<Rule>("rules", mediaId);
export const setRule = (mediaId: string, rule: Rule) => redis.hset("rules", { [mediaId]: rule });
export const deleteRule = (mediaId: string) => Promise.all([redis.hdel("rules", mediaId), redis.del(`events:${mediaId}`)]);

// shortcut: keeps the latest 1000 events per video; move to a real database if videos get more comments than that.
export const logEvent = (mediaId: string, e: DmEvent) =>
  redis.pipeline().lpush(`events:${mediaId}`, e).ltrim(`events:${mediaId}`, 0, 999).exec();
export const getEvents = async (mediaId: string) => (await redis.lrange<DmEvent>(`events:${mediaId}`, 0, 999)) ?? [];

/** Events for several videos in one Redis round trip. */
export async function getEventsMany(mediaIds: string[]): Promise<DmEvent[][]> {
  if (!mediaIds.length) return [];
  const p = redis.pipeline();
  for (const id of mediaIds) p.lrange(`events:${id}`, 0, 999);
  return ((await p.exec()) as (DmEvent[] | null)[]).map((e) => e ?? []);
}

// Caches for slow Meta lookups (see lib/media.ts and lib/ig.ts).
export type VideoCache = { at: number; videos: Media[] };
export const getVideoCache = () => redis.get<VideoCache>("videos_cache");
export const setVideoCache = (videos: Media[], ttl: number) => redis.set("videos_cache", { at: Date.now(), videos }, { ex: ttl });
export const clearVideoCache = () => redis.del("videos_cache");

type PageTokenCache = { envHash: string; token: string };
export const getCachedPageToken = () => redis.get<PageTokenCache>("page_token_cache");
export const setCachedPageToken = (v: PageTokenCache, ttl: number) => redis.set("page_token_cache", v, { ex: ttl });
export const clearCachedPageToken = () => redis.del("page_token_cache");

// shortcut: one pending video per commenter (latest comment wins); store a list if people often comment on several videos at once.
export const setPending = (igsid: string, mediaId: string) => redis.set(`pending:${igsid}`, mediaId, { ex: WEEK });
export const getPending = (igsid: string) => redis.get<string>(`pending:${igsid}`);
export const clearPending = (igsid: string) => redis.del(`pending:${igsid}`);

/** True the first time an id is seen (Meta can redeliver webhooks). */
export const firstTime = async (id: string) => (await redis.set(`seen:${id}`, 1, { nx: true, ex: WEEK })) === "OK";
