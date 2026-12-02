// Last checks around every send to Meta (lib/ig.ts). Inert unless SIMPLECHAT_HARDENED=1.
import { alert } from "./alerts";
import { isHardened, MAX_FORBIDDEN_RATE, tooManyForbidden } from "./hardened";
import { getKill, recordSend, setKill, type SendOutcome } from "./store";

/** Thrown instead of sending while the kill switch is on. */
export class SendBlocked extends Error {}

/** Meta answered with an error. `body` is Meta's error object as received (`{ message, type, code, fbtrace_id, ... }`). */
export class MetaError extends Error {
  readonly status: number;
  readonly body: unknown;
  constructor(status: number, message: string, body?: unknown) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

/** A 4xx from Meta: never retried (except the quick-reply fallback in lib/ig.ts), logged and counted. */
export const isRefusal = (e: unknown): e is MetaError => e instanceof MetaError && e.status >= 400 && e.status < 500;

/** Is the kill switch on? Warns in Sentry if so. If Redis can't be read this throws: no send without knowing. */
export async function killed() {
  if (!isHardened() || !(await getKill())) return false;
  await alert("warning", "Send blocked: kill switch is on");
  return true;
}

/** Counts one send; too many 403s over the last hour turn the kill switch on. Never throws: the send already happened. */
async function monitor(outcome: SendOutcome) {
  try {
    const totals = await recordSend(outcome);
    if (outcome !== "forbidden" || !tooManyForbidden(totals.sends, totals.forbidden)) return;
    const wasOn = await setKill(true);
    if (!wasOn)
      await alert("critical", `Kill switch turned on: more than ${MAX_FORBIDDEN_RATE * 100}% of sends refused by Meta (403) in the last hour`, totals);
  } catch (e) {
    console.error("403 monitoring failed:", e);
  }
}

/**
 * Runs one send to Meta unless the kill switch is on, and counts its outcome. A 4xx refusal is sent to Sentry with
 * Meta's full error body and counted as an error (403s also in the kill switch's own count).
 */
export async function guardedSend<T>(send: () => Promise<T>, endpoint: string): Promise<T> {
  if (await killed()) throw new SendBlocked("Kill switch is on");
  if (!isHardened()) return send();
  try {
    const result = await send();
    await monitor("ok");
    return result;
  } catch (e) {
    if (isRefusal(e)) {
      await alert("warning", `Send refused by Meta (${e.status})`, { status: e.status, endpoint: endpoint.split("?")[0], meta: e.body });
      await monitor(e.status === 403 ? "forbidden" : "error");
    } else {
      // Network failure or 5xx (already retried once): it may have gone out, so it counts as a send, not an error.
      await monitor("ok");
    }
    throw e;
  }
}
