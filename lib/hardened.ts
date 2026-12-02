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

// ─── Rate limit per sending account (sliding windows) ────────────────────
export const MAX_DMS_PER_HOUR = 8;
export const MAX_DMS_PER_DAY = 50;

// ─── 403 monitoring ──────────────────────────────────────────────────────
/** Above this share of sends refused with a 403 over the last hour, the kill switch turns itself on... */
export const MAX_FORBIDDEN_RATE = 0.05;
/** ...once the hour holds at least this many sends: below that, one 403 would be enough to stop everything. */
export const MIN_SENDS_FOR_KILL = 20;
export const tooManyForbidden = (sends: number, forbidden: number) =>
  sends >= MIN_SENDS_FOR_KILL && forbidden / sends > MAX_FORBIDDEN_RATE;
