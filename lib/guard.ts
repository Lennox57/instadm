// Last checks around every send to Meta (lib/ig.ts). Inert unless SIMPLECHAT_HARDENED=1.
import { alert } from "./alerts";
import { isHardened, MAX_FORBIDDEN_RATE, tooManyForbidden } from "./hardened";
import { getKill, recordSend, setKill } from "./store";

/** Thrown instead of sending while the kill switch is on. */
export class SendBlocked extends Error {}

export class MetaError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Is the kill switch on? Warns in Sentry if so. If Redis can't be read this throws: no send without knowing. */
export async function killed() {
  if (!isHardened() || !(await getKill())) return false;
  await alert("warning", "Send blocked: kill switch is on");
  return true;
}

/** Counts one send; too many 403s over the last hour turn the kill switch on. Never throws: the send already happened. */
async function monitor(forbidden: boolean) {
  try {
    const totals = await recordSend(forbidden);
    if (!forbidden || !tooManyForbidden(totals.sends, totals.forbidden)) return;
    const wasOn = await setKill(true);
    if (!wasOn)
      await alert("critical", `Kill switch turned on: more than ${MAX_FORBIDDEN_RATE * 100}% of sends refused by Meta (403) in the last hour`, totals);
  } catch (e) {
    console.error("403 monitoring failed:", e);
  }
}

/** Runs one send to Meta unless the kill switch is on, and counts its outcome. */
export async function guardedSend<T>(send: () => Promise<T>): Promise<T> {
  if (await killed()) throw new SendBlocked("Kill switch is on");
  if (!isHardened()) return send();
  try {
    const result = await send();
    await monitor(false);
    return result;
  } catch (e) {
    await monitor(e instanceof MetaError && e.status === 403);
    throw e;
  }
}
