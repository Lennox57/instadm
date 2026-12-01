// Pure helpers (no imports from the app) so they can be unit-tested with plain `node --test`.
import { createHmac, timingSafeEqual } from "node:crypto";

/** Constant-time string comparison. */
export function safeEqual(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Meta signs webhook bodies: X-Hub-Signature-256: sha256=<hmac of raw body>. Any listed secret may match. */
export function verifySignature(rawBody: string, header: string | null, secrets: (string | undefined)[]) {
  if (!header?.startsWith("sha256=")) return false;
  return secrets.some(
    (s) => !!s && safeEqual(header, "sha256=" + createHmac("sha256", s).update(rawBody).digest("hex")),
  );
}

/** Lowercase words without accents: "TEST-LCL Été !" -> ["test", "lcl", "ete"]. */
const words = (s: string) =>
  s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().split(/[^\p{L}\p{N}_]+/u).filter(Boolean);

/**
 * Empty keyword list = every comment matches. Otherwise any comma-separated keyword, as whole words in order,
 * ignoring case, accents and punctuation: "TEST-LCL" matches "test-lcl", "Test LCL !" and "super TEST-LCL 🙏", but "link" does not match "linkedin".
 */
export function matchesKeyword(text: string, keywords: string) {
  const list = keywords.split(",").map((k) => k.trim()).filter(Boolean);
  if (list.length === 0) return true;
  const tw = words(text);
  return list.some((k) => {
    const kw = words(k);
    // A keyword with no letters or digits (e.g. an emoji) is matched as raw text.
    if (kw.length === 0) return text.includes(k);
    for (let i = 0; i + kw.length <= tw.length; i++) if (kw.every((w, j) => tw[i + j] === w)) return true;
    return false;
  });
}

/**
 * The one DM Instagram lets us send in reply to a comment: the greeting only. The link always waits for the
 * commenter to tap the opt-in button (or reply), so nobody gets a link they did not ask for twice.
 */
export const firstDmText = (dmMessage: string, username: string) => dmMessage.replaceAll("{username}", username).trim().slice(0, 1000);

// ─── Opt-in button ───────────────────────────────────────────────────────
// The quick reply under the first DM. Its text is the rule's choice; Instagram cuts quick-reply titles at 20 characters.
export const DEFAULT_OPT_IN_BUTTON = "Envoie-moi le lien 🔗";
export const QUICK_REPLY_MAX = 20;
/** Characters as people count them (an emoji is one), for the 20-character button limits. */
export const charCount = (s: string) => [...s].length;

// ─── Link button ─────────────────────────────────────────────────────────
// The 2nd DM can carry an "open website" button (Instagram button template): up to 640 characters of text and a
// button title of up to 20 characters.
export const LINK_TEXT_MAX = 640;
export const LINK_BUTTON_MAX = 20;
export const DEFAULT_LINK_BUTTON = "Ouvrir le lien";

/** An absolute http(s) URL, as Instagram requires for a web_url button. */
export function isHttpUrl(s: string) {
  try {
    const u = new URL(s);
    return (u.protocol === "https:" || u.protocol === "http:") && !!u.hostname.includes(".");
  } catch {
    return false;
  }
}

/** The 2nd DM as plain text, when there is no button or Instagram refused it: the URL goes under the text. */
export function linkAsText(r: { linkMessage: string; linkUrl?: string }) {
  const text = r.linkMessage.trim();
  const url = r.linkUrl?.trim();
  if (!url || text.includes(url)) return text;
  return text ? `${text}\n\n${url}` : url;
}

// ─── Rule scope ──────────────────────────────────────────────────────────
// A rule covers one reel (key = the media id, as before), or the next reel published after the rule was saved
// ("next": prepared in advance, it attaches itself to that reel on its first comment), or every reel published
// after the rule was created ("future"), or every reel ("all"). Global rules live in the same Redis hash under a
// "g" + hex key.

export type RuleScope = "reel" | "next" | "future" | "all";
export const RULE_SCOPES: RuleScope[] = ["reel", "next", "future", "all"];
/** Rules saved before scopes existed have none: they cover one reel. */
export const ruleScope = (r: { scope?: RuleScope }): RuleScope => r.scope ?? "reel";
/** A media id, or a global rule key. Anything else coming from a URL, a form or a button payload is refused. */
export const isRuleKey = (k: string) => /^\d+$/.test(k) || /^g[0-9a-f]{8,32}$/.test(k);
export const isGlobalKey = (k: string) => k.startsWith("g");

type GlobalCandidate = { scope?: RuleScope; createdAt?: number; boundMediaId?: string; enabled: boolean; keywords: string };

/** Does a global rule cover this media (already known to be a video)? */
function covers(r: GlobalCandidate, media: { id: string; published: number }) {
  const after = Number.isFinite(media.published) && media.published >= (r.createdAt ?? Infinity);
  switch (ruleScope(r)) {
    case "all":
      return true;
    case "future":
      return after;
    case "next":
      // Attached to its reel once that reel got its first comment; before that, any reel published after it.
      return r.boundMediaId ? r.boundMediaId === media.id : after;
    default:
      return false;
  }
}

/**
 * Which global rule handles a comment on a reel that has no rule of its own. Applicable = the media is a video
 * covered by the rule (see covers). "Next reel" rules come first (they were prepared for that very reel), then the
 * others, oldest first. Among them the first active one whose keywords match wins. If none matches, the first active
 * applicable rule is returned (or the first paused one) so the comment is still recorded there as "no keyword" /
 * "paused". Null = no global rule applies.
 */
export function pickGlobalRule<R extends GlobalCandidate>(
  rules: [key: string, rule: R][],
  media: { id: string; timestamp: string; media_type: string },
  text: string,
): [key: string, rule: R] | null {
  if (media.media_type !== "VIDEO") return null;
  const m = { id: media.id, published: Date.parse(media.timestamp) };
  const rank = (r: R) => (ruleScope(r) === "next" ? 0 : 1);
  const applicable = rules
    .filter(([, r]) => covers(r, m))
    .sort((a, b) => rank(a[1]) - rank(b[1]) || (a[1].createdAt ?? 0) - (b[1].createdAt ?? 0) || a[0].localeCompare(b[0]));
  return (
    applicable.find(([, r]) => r.enabled && matchesKeyword(text, r.keywords)) ??
    applicable.find(([, r]) => r.enabled) ??
    applicable[0] ??
    null
  );
}

/** What happened to one commenter on one automated video. Comment events carry `text`. */
export type DmStatus = "paused" | "no_match" | "queued" | "skipped" | "failed" | "button_sent" | "follow_asked" | "link_sent";
// dmVariant / replyVariant: variantId() of the first-DM and public-reply variants that went out with this comment.
export type DmEvent = {
  at: number;
  igsid: string;
  mediaId?: string; // the reel commented on; set on comment events, useful for global rules that cover several reels
  username?: string;
  text?: string;
  status: DmStatus;
  dmVariant?: string;
  replyVariant?: string;
};
export type Person = { igsid: string; username?: string; text?: string; at: number; status: DmStatus };

// Later in this list = further along; a person's row shows the furthest status they reached.
const RANK: DmStatus[] = ["paused", "no_match", "queued", "skipped", "failed", "button_sent", "follow_asked", "link_sent"];
const DM_SENT: DmStatus[] = ["button_sent", "follow_asked", "link_sent"];

/** Per-video analytics: one row per commenter plus totals. */
export function summarize(events: DmEvent[]) {
  const people = new Map<string, Person>();
  for (const e of [...events].sort((a, b) => a.at - b.at)) {
    const p = people.get(e.igsid) ?? { igsid: e.igsid, at: e.at, status: e.status };
    if (e.username) p.username = e.username;
    if (e.text !== undefined) p.text = e.text;
    if (RANK.indexOf(e.status) >= RANK.indexOf(p.status)) p.status = e.status;
    p.at = e.at;
    people.set(e.igsid, p);
  }
  const rows = [...people.values()].sort((a, b) => b.at - a.at);
  return {
    rows,
    comments: events.filter((e) => e.text !== undefined).length,
    dmsSent: events.filter((e) => DM_SENT.includes(e.status)).length,
    linksDelivered: rows.filter((r) => r.status === "link_sent").length,
  };
}

const DAY = 86_400_000;

/** Events are kept at most this long (privacy policy: 30 days). The daily purge cuts at 29 days so nothing outlives 30. */
export const EVENT_RETENTION_DAYS = 30;
export const EVENT_PURGE_AFTER_MS = (EVENT_RETENTION_DAYS - 1) * DAY;

/**
 * Events are stored newest first (LPUSH), so the ones to keep are a prefix: how many leading events are at or after
 * `cutoff`. Stops at the first older one.
 */
export function freshCount(events: { at: number }[], cutoff: number) {
  let n = 0;
  while (n < events.length && events[n].at >= cutoff) n++;
  return n;
}

/**
 * Comments and DMs per day for the last `days` days, oldest first.
 * shortcut: days are cut at server midnight (UTC on Vercel); pass a timezone through if the chart looks a day off.
 */
export function daily(events: DmEvent[], days: number, now = Date.now()) {
  const start = Math.floor(now / DAY) * DAY - (days - 1) * DAY;
  const out = Array.from({ length: days }, (_, i) => ({ day: start + i * DAY, comments: 0, dms: 0 }));
  for (const e of events) {
    const slot = out[Math.floor((e.at - start) / DAY)];
    if (!slot) continue;
    if (e.text !== undefined) slot.comments++;
    if (DM_SENT.includes(e.status)) slot.dms++;
  }
  return out;
}

/** Percent change from `before` to `after`; null when there is nothing to compare against. */
export const change = (after: number, before: number) => (before ? Math.round(((after - before) / before) * 100) : null);

// ─── Message variants ────────────────────────────────────────────────────
// A rule holds 1-10 first-DM variants and 0-10 public-reply variants; each trigger picks one uniformly at random.

export const MAX_VARIANTS = 10;

/** One variant picked uniformly at random among the non-empty ones; null if there are none. */
export function pickVariant(variants: string[], rand = Math.random) {
  const list = variants.map((v) => v.trim()).filter(Boolean);
  return list.length ? list[Math.floor(rand() * list.length)] : null;
}

/** Short stable id of a variant's text, logged with each event so stats survive reordering and edits elsewhere. */
export const variantId = (text: string) => createHmac("sha256", "variant").update(text.trim()).digest("hex").slice(0, 10);

/** Trims, drops empty entries and caps the count and length of a list of variants coming from the form. */
export const cleanVariants = (values: unknown[], maxLength: number) =>
  values.map((v) => String(v ?? "").trim().slice(0, maxLength)).filter(Boolean).slice(0, MAX_VARIANTS);

type StoredRule = { replyText?: string; publicReply?: string; dmMessages?: string[]; publicReplies?: string[] };

/**
 * Rules saved before variants existed have `replyText` (one first DM) and `publicReply` (one reply per line, or
 * missing = default). Returns the rule with `dmMessages` / `publicReplies` arrays and whether it had to be converted.
 */
export function migrateRule<R extends StoredRule>(raw: R, defaultReplies: string[]) {
  if (Array.isArray(raw.dmMessages) && Array.isArray(raw.publicReplies)) return { rule: raw, migrated: false };
  const { replyText, publicReply, ...rest } = raw;
  const rule = {
    ...rest,
    dmMessages: raw.dmMessages ?? (replyText?.trim() ? [replyText.trim()] : []),
    publicReplies: raw.publicReplies ?? (publicReply === undefined ? defaultReplies : cleanVariants(publicReply.split("\n"), 1000)),
  };
  return { rule, migrated: true };
}

export type VariantStat = { text: string; sent: number; share: number; linked?: number };

/**
 * How often each current variant went out, from the events' variant ids. Events whose id matches no current
 * variant (edited or removed since) are counted in `other`. For first-DM variants, `linked` = how many of the
 * people who got that variant ended up with the link.
 */
export function variantStats(variants: string[], events: DmEvent[], kind: "dm" | "reply") {
  const key = kind === "dm" ? "dmVariant" : "replyVariant";
  const counts = new Map<string, number>();
  const byPerson = new Map<string, string>(); // igsid -> variant id of their latest triggering comment
  const linked = new Set<string>();
  for (const e of [...events].sort((a, b) => a.at - b.at)) {
    const id = e[key];
    if (id) {
      counts.set(id, (counts.get(id) ?? 0) + 1);
      byPerson.set(e.igsid, id);
    }
    if (e.status === "link_sent") linked.add(e.igsid);
  }
  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  const ids = variants.map(variantId);
  const rows: VariantStat[] = variants.map((text, i) => {
    const sent = counts.get(ids[i]) ?? 0;
    const row: VariantStat = { text, sent, share: total ? Math.round((sent / total) * 100) : 0 };
    if (kind === "dm") row.linked = [...byPerson].filter(([p, id]) => id === ids[i] && linked.has(p)).length;
    return row;
  });
  const other = total - rows.reduce((a, r) => a + r.sent, 0);
  return { rows, other, total };
}

/** Signed session value: "<igId>.<hmac>". */
export function signValue(value: string, secret: string) {
  return value + "." + createHmac("sha256", secret).update(value).digest("hex");
}

export function readSigned(signed: string | undefined, secret: string) {
  if (!signed) return null;
  const i = signed.lastIndexOf(".");
  if (i < 1) return null;
  const value = signed.slice(0, i);
  return safeEqual(signed, signValue(value, secret)) ? value : null;
}
