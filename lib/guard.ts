// Last checks around every call to Meta (lib/ig.ts). Inert unless SIMPLECHAT_HARDENED=1.
import { alert, captureMetaError, maskToken, type MetaContext } from "./alerts";
import { isHardened, MAX_FORBIDDEN_RATE, MIN_SENDS_FOR_KILL, tooManyForbidden } from "./hardened";
import { getKill, recordReadError, recordSend, setKill, type SendOutcome } from "./store";

/** Thrown instead of sending while the kill switch is on. */
export class SendBlocked extends Error {}

/** What was asked of Meta, for the Sentry context. Ids only: no message text. */
export type MetaRequest = { endpoint: string; commentId?: string; recipientId?: string; traceId?: string };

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
  };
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
  try {
    const result = await send();
    await monitor("ok");
    return result;
  } catch (e) {
    if (isRefusal(e)) {
      await captureMetaError("send", e, metaContext(e, path), e.body);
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
    if (e instanceof MetaError && CAPTURED_ON_READS.has(e.status)) await captureMetaError("read", e, metaContext(e, path), e.body);
    await recordReadError().catch((err) => console.error("Read error count failed:", err));
    throw e;
  }
}
