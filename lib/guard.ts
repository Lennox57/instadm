// Last checks around every send to Meta (lib/ig.ts). Inert unless SIMPLECHAT_HARDENED=1.
import { alert } from "./alerts";
import { isHardened } from "./hardened";
import { getKill } from "./store";

/** Thrown instead of sending while the kill switch is on. */
export class SendBlocked extends Error {}

/** Is the kill switch on? Warns in Sentry if so. If Redis can't be read this throws: no send without knowing. */
export async function killed() {
  if (!isHardened() || !(await getKill())) return false;
  await alert("warning", "Send blocked: kill switch is on");
  return true;
}

/** Runs one send to Meta unless the kill switch is on. */
export async function guardedSend<T>(send: () => Promise<T>): Promise<T> {
  if (await killed()) throw new SendBlocked("Kill switch is on");
  return send();
}
