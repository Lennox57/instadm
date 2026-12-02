// Delayed sends: the job (who, which rule) waits in Redis and QStash calls /api/jobs/send back at the due time.
// Not a setTimeout: a serverless function would have to stay alive, and a deploy or crash would lose the send.
import { randomUUID } from "node:crypto";
import { Client, Receiver } from "@upstash/qstash";
import { deleteJob, saveJob, type SendJob } from "./store";

/** Public URL QStash calls. Production domain on Vercel; APP_URL overrides it. */
function jobsUrl() {
  const host = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  const base = process.env.APP_URL?.replace(/\/+$/, "") || (host && `https://${host}`);
  if (!base) throw new Error("APP_URL is not set: QStash has no address to call back");
  return `${base}/api/jobs/send`;
}

/** Stores the job and schedules it. Throws if it could not be scheduled (nothing is left behind in that case). */
export async function enqueue(job: SendJob, dueAt: number) {
  const token = process.env.QSTASH_TOKEN;
  if (!token) throw new Error("SIMPLECHAT_HARDENED needs QSTASH_TOKEN: the send can't be scheduled");
  const url = jobsUrl();
  const id = randomUUID();
  await saveJob(id, job);
  try {
    // Only the id leaves for QStash, no commenter data. Retries are safe: a job is claimed once (takeJob), so a
    // retried delivery can never send twice. They only cover a callback that never reached the app.
    await new Client({ token }).publishJSON({ url, body: { id }, notBefore: Math.ceil(dueAt / 1000), retries: 2 });
  } catch (e) {
    await deleteJob(id).catch(() => {});
    throw e;
  }
  console.log(`Job ${id} (${job.type}) scheduled for ${new Date(dueAt).toISOString()}`);
}

/** Was this request really sent by QStash to our jobs URL? False without signing keys. */
export async function verifyQstash(body: string, signature: string | null) {
  const currentSigningKey = process.env.QSTASH_CURRENT_SIGNING_KEY;
  const nextSigningKey = process.env.QSTASH_NEXT_SIGNING_KEY;
  if (!signature || !currentSigningKey || !nextSigningKey) return false;
  try {
    return await new Receiver({ currentSigningKey, nextSigningKey }).verify({ signature, body, url: jobsUrl() });
  } catch {
    return false;
  }
}
