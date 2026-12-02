// Sending protections, all behind one flag. Off (the default) = the bot behaves exactly as without them.
// Pure helpers only, so they can be unit-tested with plain `node --test`.

export const isHardened = () => process.env.SIMPLECHAT_HARDENED === "1";

// ─── Random delay before a private reply ─────────────────────────────────
// A short jitter, so that replies don't go out at a machine-regular pace. Meta's recommendation (02/12/2026): a few
// seconds, not minutes; volume is kept in check by Meta's own usage headers instead (see the rate limits below).
export const DELAY_MIN_MS = 3_000;
export const DELAY_MAX_MS = 10_000;

/** Uniform between 3 and 10 seconds, to the millisecond. */
export const randomDelayMs = (rand = Math.random) => Math.round(DELAY_MIN_MS + rand() * (DELAY_MAX_MS - DELAY_MIN_MS));

// ─── Night blackout, Paris time ──────────────────────────────────────────
// From 02:00:00 to 06:59:59 nothing is sent. What came in meanwhile goes out from 07:01, plus the random delay.
const BLACKOUT_FROM_HOUR = 2;
const BLACKOUT_TO_HOUR = 7;
const RESUME_MINUTES = 7 * 60 + 1;
const MINUTE_MS = 60_000;

const PARIS = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Paris", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
/** Minutes since midnight on a clock in Paris. */
function parisMinutes(at: number) {
  const parts = PARIS.formatToParts(at);
  const n = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return n("hour") * 60 + n("minute");
}

export const inBlackout = (at: number) => {
  const m = parisMinutes(at);
  return m >= BLACKOUT_FROM_HOUR * 60 && m < BLACKOUT_TO_HOUR * 60;
};

/** 07:01 in Paris on the morning of a blackout instant. */
export function blackoutResume(at: number) {
  const guess = Math.floor(at / MINUTE_MS) * MINUTE_MS + (RESUME_MINUTES - parisMinutes(at)) * MINUTE_MS;
  // On clock-change nights the guess is an hour off: the change happens at 2 or 3 a.m., inside the blackout.
  return guess + (RESUME_MINUTES - parisMinutes(guess)) * MINUTE_MS;
}

/** When a send decided at `now` goes out: the random delay, counted from 07:01 if that falls in the blackout. */
export function nextSendAt(now: number, rand = Math.random) {
  const at = (inBlackout(now) ? blackoutResume(now) : now) + randomDelayMs(rand);
  return inBlackout(at) ? blackoutResume(at) + randomDelayMs(rand) : at;
}

// ─── Meta rate limits ────────────────────────────────────────────────────
// No fixed DM cap any more: sending follows the usage Meta reports on every response (x-app-usage,
// x-business-use-case-usage, in % of the allowed quota) and its rate-limit errors. Meta's recommendation (02/12/2026).
export const APP_USAGE_PAUSE_PCT = 90; // x-app-usage call_count above this -> pause
export const BUC_USAGE_PAUSE_PCT = 85; // x-business-use-case-usage call_count above this -> pause
export const USAGE_PAUSE_MS = 5 * 60_000;
/** Meta errors that mean "slow down": exponential backoff, 1, 2, 4 then 8 minutes. */
export const RATE_LIMIT_CODES: readonly number[] = [4, 80004];
const BACKOFF_STEPS_MS = [1, 2, 4, 8].map((m) => m * 60_000);
/** How long a strike resets: a backoff that calmed things down starts again from 1 minute after this. */
export const BACKOFF_RESET_MS = 30 * 60_000;
export const backoffMs = (strike: number) => BACKOFF_STEPS_MS[Math.min(Math.max(strike, 1), BACKOFF_STEPS_MS.length) - 1];
/** Hard cap on our own side, behind Meta's limits: calls to Meta (reads included) over a sliding hour. */
export const MAX_CALLS_PER_HOUR = 200;

export type AppUsage = { call_count: number; total_time?: number; total_cputime?: number };
export type BucUsage = AppUsage & { business_id?: string; type?: string; estimated_time_to_regain_access?: number };

// Meta sends numbers, but some proxies and older API versions turn them into strings, and key case has varied.
function numbers(o: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!o || typeof o !== "object") return out;
  for (const [k, v] of Object.entries(o)) {
    const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
    if (Number.isFinite(n)) out[k.toLowerCase()] = n;
  }
  return out;
}
function json(header: string | null | undefined): unknown {
  if (!header) return null;
  try {
    return JSON.parse(header);
  } catch {
    return null;
  }
}
function usage(n: Record<string, number>): AppUsage | null {
  if (n.call_count === undefined) return null;
  return { call_count: n.call_count, total_time: n.total_time, total_cputime: n.total_cputime };
}

/** x-app-usage: `{"call_count":28,"total_time":25,"total_cputime":25}`. Null if missing or unreadable. */
export const parseAppUsage = (header: string | null | undefined) => usage(numbers(json(header)));

/**
 * x-business-use-case-usage: `{"<business id>": [{"type": "instagram", "call_count": 10, ..., "estimated_time_to_regain_access": 0}]}`,
 * one or more businesses, each an array (or a single object). Returns the busiest entry; null if none is readable.
 */
export function parseBucUsage(header: string | null | undefined): BucUsage | null {
  const parsed = json(header);
  if (!parsed || typeof parsed !== "object") return null;
  let worst: BucUsage | null = null;
  for (const [business_id, value] of Object.entries(parsed)) {
    for (const entry of Array.isArray(value) ? value : [value]) {
      const n = numbers(entry);
      const u = usage(n);
      if (!u) continue;
      const type = typeof (entry as { type?: unknown }).type === "string" ? (entry as { type: string }).type : undefined;
      const candidate: BucUsage = { ...u, business_id, type, estimated_time_to_regain_access: n.estimated_time_to_regain_access };
      if (!worst || candidate.call_count > worst.call_count) worst = candidate;
    }
  }
  return worst;
}

/** Why the usage Meta reported calls for a pause, or null. */
export function usageOverLimit(app: AppUsage | null, buc: BucUsage | null) {
  if (app && app.call_count > APP_USAGE_PAUSE_PCT) return `x-app-usage call_count ${app.call_count}% > ${APP_USAGE_PAUSE_PCT}%`;
  if (buc && buc.call_count > BUC_USAGE_PAUSE_PCT) return `x-business-use-case-usage call_count ${buc.call_count}% > ${BUC_USAGE_PAUSE_PCT}%`;
  return null;
}

// ─── 403 monitoring ──────────────────────────────────────────────────────
/** Above this share of sends refused with a 403 over the last hour, the kill switch turns itself on... */
export const MAX_FORBIDDEN_RATE = 0.05;
/** ...once the hour holds at least this many sends: below that, one 403 would be enough to stop everything. */
export const MIN_SENDS_FOR_KILL = 20;
export const tooManyForbidden = (sends: number, forbidden: number) =>
  sends >= MIN_SENDS_FOR_KILL && forbidden / sends > MAX_FORBIDDEN_RATE;
