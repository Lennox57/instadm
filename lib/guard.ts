// Last checks around every call to Meta (lib/ig.ts). Inert unless SIMPLECHAT_HARDENED=1.
import { alert, captureMetaError, maskToken, metaErrorCategory, scrub, type MetaContext } from "./alerts";
import {
  type AppUsage,
  type BucUsage,
  backoffMs,
  isHardened,
  MAX_CALLS_PER_HOUR,
  MAX_FORBIDDEN_RATE,
  MIN_SENDS_FOR_KILL,
  parseAppUsage,
  parseBucUsage,
  RATE_LIMIT_CODES,
  tooManyForbidden,
  usageOverLimit,
  USAGE_PAUSE_MS,
} from "./hardened";
import {
  extendPause,
  getKill,
  getPause,
  metaCalls,
  rateLimitStrike,
  recordMetaCall,
  recordMetaError,
  recordReadError,
  recordSend,
  saveAppUsage,
  saveBucUsage,
  setKill,
  type SendOutcome,
} from "./store";

/** Thrown instead of sending while the kill switch is on. */
export class SendBlocked extends Error {}

/** Thrown instead of sending during a rate-limit pause. `until` = when sending may resume (ms). */
export class SendPaused extends SendBlocked {
  readonly until: number;
  constructor(until: number, reason: string) {
    super(`Sending paused until ${new Date(until).toISOString()}: ${reason}`);
    this.until = until;
  }
}

/** What was asked of Meta, for the Sentry context. Ids only: no message text. */
export type MetaRequest = {
  endpoint: string;
  commentId?: string;
  recipientId?: string;
  traceId?: string;
  appUsage?: AppUsage | null; // usage headers on the failed response
  bucUsage?: BucUsage | null;
};

type MetaErrorBody = { message?: string; type?: string; code?: number; error_subcode?: number; fbtrace_id?: string };

/** Meta answered with an error. `body` is Meta's error object as received (`{ message, type, code, fbtrace_id, ... }`). */
export class MetaError extends Error {
  readonly status: number;
  readonly body: unknown;
  readonly request?: MetaRequest;
  constructor(status: number, message: string, body?: unknown, request?: MetaRequest) {
    super(message);
    this.status = status;
    this.body = body;
    this.request = request;
  }
}

/** A 4xx from Meta: never retried (except the quick-reply fallback in lib/ig.ts), sent to Sentry and counted. */
export const isRefusal = (e: unknown): e is MetaError => e instanceof MetaError && e.status >= 400 && e.status < 500;
/** Refusals captured on reads too. */
const CAPTURED_ON_READS = new Set([400, 403, 429]);

// Ids in paths become {id}, so that Sentry groups the same refusal on different comments/users together.
const endpointOf = (path: string) => maskToken(path.split("?")[0]).replace(/\/\d{5,}(?=\/|$)/g, "/{id}");
const partial = (id?: string) => (id ? `…${id.slice(-4)}` : undefined);

export function metaContext(e: MetaError, path: string): MetaContext {
  const body = (e.body ?? {}) as MetaErrorBody;
  const r = e.request;
  return {
    status: e.status,
    endpoint: endpointOf(r?.endpoint ?? path),
    comment_id: r?.commentId,
    recipient_id_partial: partial(r?.recipientId),
    meta_error_code: body.code,
    meta_error_message: body.message,
    meta_error_type: body.type,
    trace_id: body.fbtrace_id ?? r?.traceId,
    app_call_count: r?.appUsage?.call_count,
    buc_call_count: r?.bucUsage?.call_count,
    call_count_at_time: maxOf(r?.appUsage?.call_count, r?.bucUsage?.call_count),
    estimated_time_to_regain_access: r?.bucUsage?.estimated_time_to_regain_access,
  };
}

const maxOf = (...n: (number | undefined)[]) => {
  const known = n.filter((x): x is number => x !== undefined);
  return known.length ? Math.max(...known) : undefined;
};

// ─── Rate limits ─────────────────────────────────────────────────────────
/**
 * When sending may resume, or null if it may go now: a pause set from Meta's usage headers or rate-limit errors, or
 * our own cap of MAX_CALLS_PER_HOUR calls over the last hour (then until the oldest call leaves the hour).
 * Throws if Redis can't be read, like killed(): no send without knowing.
 */
export async function pausedUntil(now = Date.now()): Promise<{ until: number; reason: string } | null> {
  if (!isHardened()) return null;
  const [pause, calls] = await Promise.all([getPause(), metaCalls(now)]);
  const paused = pause && pause.until > now ? pause : null;
  const capped =
    calls.count >= MAX_CALLS_PER_HOUR && calls.oldest !== null
      ? { until: calls.oldest + 60 * 60_000, reason: `${calls.count} calls to Meta in the last hour (cap ${MAX_CALLS_PER_HOUR})` }
      : null;
  if (paused && capped) return paused.until >= capped.until ? paused : capped;
  return paused ?? capped;
}

async function pause(until: number, reason: string, now: number) {
  if (await extendPause({ until, reason }, now))
    await alert("warning", `Sending paused until ${new Date(until).toISOString()}: ${reason}`, { until, reason });
}

/**
 * Called on every response from Meta (lib/ig.ts), sends and reads: counts the call, keeps the last usage headers, and
 * pauses sending for 5 minutes when they are over the thresholds, or with an exponential backoff (1, 2, 4, 8 min) on
 * a rate-limit error (#4, #80004). Never throws: monitoring must not turn a response into an error.
 */
export async function observeMetaResponse(headers: Headers, errorCode?: number, now = Date.now()) {
  if (!isHardened()) return;
  try {
    const app = parseAppUsage(headers.get("x-app-usage"));
    const buc = parseBucUsage(headers.get("x-business-use-case-usage"));
    const work: Promise<unknown>[] = [recordMetaCall(now)];
    if (app) work.push(saveAppUsage({ ...app, at: now }));
    if (buc) work.push(saveBucUsage({ ...buc, at: now }));
    const over = usageOverLimit(app, buc);
    if (over) work.push(pause(now + USAGE_PAUSE_MS, over, now));
    if (errorCode !== undefined && RATE_LIMIT_CODES.includes(errorCode)) {
      const strike = await rateLimitStrike();
      const wait = backoffMs(strike);
      work.push(pause(now + wait, `Meta error #${errorCode} (strike ${strike}: backoff ${wait / 60_000} min)`, now));
    }
    await Promise.all(work);
  } catch (e) {
    console.error("Meta usage monitoring failed:", e);
  }
}

/** Sentry, plus the list of recent errors of its category (GET /api/admin/usage). Never throws. */
async function reportMetaError(kind: "send" | "read", e: MetaError, path: string) {
  const context = metaContext(e, path);
  await captureMetaError(kind, e, context, e.body);
  const recent = {
    at: Date.now(),
    kind,
    status: context.status,
    code: context.meta_error_code,
    type: context.meta_error_type,
    message: context.meta_error_message,
    endpoint: context.endpoint,
    trace_id: context.trace_id,
    call_count_at_time: context.call_count_at_time,
  };
  await recordMetaError(metaErrorCategory(context.meta_error_code), scrub(recent)).catch((err) => console.error("Recent error record failed:", err));
}

/** Is the kill switch on? Warns in Sentry if so. If Redis can't be read this throws: no send without knowing. */
export async function killed() {
  if (!isHardened() || !(await getKill())) return false;
  await alert("warning", "Send blocked: kill switch is on");
  return true;
}

/**
 * Counts one send; too many 403s over the last hour (at least MIN_SENDS_FOR_KILL sends) turn the kill switch on.
 * Never throws: the send already happened.
 */
async function monitor(outcome: SendOutcome) {
  try {
    const totals = await recordSend(outcome);
    if (outcome !== "forbidden" || !tooManyForbidden(totals.sends, totals.forbidden)) return;
    const wasOn = await setKill(true);
    if (!wasOn)
      await alert(
        "critical",
        `Kill switch turned on: more than ${MAX_FORBIDDEN_RATE * 100}% of sends refused by Meta (403) in the last hour (${MIN_SENDS_FOR_KILL}+ sends)`,
        totals,
      );
  } catch (e) {
    console.error("403 monitoring failed:", e);
  }
}

/**
 * Runs one send to Meta unless the kill switch is on, and counts its outcome. A 4xx refusal (400, 403, 429...) goes to
 * Sentry as an exception with its context and Meta's full error body, and is counted as an error (403s also in the
 * kill switch's own count).
 */
export async function guardedSend<T>(send: () => Promise<T>, path: string): Promise<T> {
  if (await killed()) throw new SendBlocked("Kill switch is on");
  if (!isHardened()) return send();
  const paused = await pausedUntil();
  if (paused) throw new SendPaused(paused.until, paused.reason);
  try {
    const result = await send();
    await monitor("ok");
    return result;
  } catch (e) {
    if (isRefusal(e)) {
      await reportMetaError("send", e, path);
      await monitor(e.status === 403 ? "forbidden" : "error");
    } else {
      // Network failure or 5xx (already retried once): it may have gone out, so it counts as a send, not an error.
      await monitor("ok");
    }
    throw e;
  }
}

/**
 * A read from Meta (follow check, media). A 400/403/429 goes to Sentry like a send's; every failure adds one to
 * simplechat:errors:reads:<day>. Reads never count toward the kill switch.
 */
export async function guardedRead<T>(read: () => Promise<T>, path: string): Promise<T> {
  if (!isHardened()) return read();
  try {
    return await read();
  } catch (e) {
    if (e instanceof MetaError && CAPTURED_ON_READS.has(e.status)) await reportMetaError("read", e, path);
    await recordReadError().catch((err) => console.error("Read error count failed:", err));
    throw e;
  }
}
