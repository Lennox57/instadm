import { purgeOldEvents } from "@/lib/store";
import { EVENT_PURGE_AFTER_MS } from "@/lib/util";

// Daily (vercel.json "crons"): deletes commenter data older than the retention period in the privacy policy.
// Vercel sends "Authorization: Bearer <CRON_SECRET>" when the CRON_SECRET env var is set; without it the route refuses.
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    console.error("Purge refused: CRON_SECRET is not set");
    return new Response("CRON_SECRET not set", { status: 500 });
  }
  if (req.headers.get("authorization") !== `Bearer ${secret}`) return new Response("Unauthorized", { status: 401 });
  const removed = await purgeOldEvents(EVENT_PURGE_AFTER_MS);
  console.log(`Purge: ${removed} event(s) older than ${EVENT_PURGE_AFTER_MS / 86_400_000} days removed`);
  return Response.json({ removed });
}
