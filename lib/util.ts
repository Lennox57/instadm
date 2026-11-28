// Pure helpers (no imports from the app) so they can be unit-tested with plain `node --test`.
import { createHmac, timingSafeEqual } from "node:crypto";

function safeEqual(a: string, b: string) {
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
 * The one DM Instagram lets us send in reply to a comment.
 * Without the follow gate it carries the link itself, so no reply/webhook round-trip is needed.
 */
export function firstDm(
  rule: { linkMessage: string; followGate: boolean },
  dmMessage: string,
  username: string,
) {
  const greeting = dmMessage.replaceAll("{username}", username).trim();
  if (rule.followGate) return { text: greeting, withButton: true };
  return { text: [greeting, rule.linkMessage.trim()].filter(Boolean).join("\n\n").slice(0, 1000), withButton: false };
}

/** What happened to one commenter on one automated video. Comment events carry `text`. */
export type DmStatus = "paused" | "no_match" | "failed" | "button_sent" | "follow_asked" | "link_sent";
// dmVariant / replyVariant: variantId() of the first-DM and public-reply variants that went out with this comment.
export type DmEvent = {
  at: number;
  igsid: string;
  username?: string;
  text?: string;
  status: DmStatus;
  dmVariant?: string;
  replyVariant?: string;
};
export type Person = { igsid: string; username?: string; text?: string; at: number; status: DmStatus };

// Later in this list = further along; a person's row shows the furthest status they reached.
const RANK: DmStatus[] = ["paused", "no_match", "failed", "button_sent", "follow_asked", "link_sent"];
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
