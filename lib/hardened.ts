// Sending protections, all behind one flag. Off (the default) = the bot behaves exactly as without them.
// Pure helpers only, so they can be unit-tested with plain `node --test`.

export const isHardened = () => process.env.SIMPLECHAT_HARDENED === "1";

// ─── Random delay before a private reply ─────────────────────────────────
export const DELAY_MIN_MS = 45_000;
export const DELAY_MAX_MS = 180_000;

/** Uniform between 45 and 180 seconds. */
export const randomDelayMs = (rand = Math.random) => Math.round(DELAY_MIN_MS + rand() * (DELAY_MAX_MS - DELAY_MIN_MS));

/** When a private reply decided at `now` goes out. */
export const nextSendAt = (now: number, rand = Math.random) => now + randomDelayMs(rand);

// ─── Rate limit per sending account (sliding windows) ────────────────────
export const MAX_DMS_PER_HOUR = 8;
export const MAX_DMS_PER_DAY = 50;
