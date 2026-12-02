import { runJob } from "@/lib/bot";
import { verifyQstash } from "@/lib/queue";

// Called by QStash when a delayed send is due (lib/queue.ts).
export async function POST(req: Request) {
  const raw = await req.text();
  if (!(await verifyQstash(raw, req.headers.get("upstash-signature")))) {
    console.warn("Job rejected: bad QStash signature");
    return new Response("Bad signature", { status: 401 });
  }
  const { id } = JSON.parse(raw) as { id?: string };
  if (!id) return new Response("Bad request", { status: 400 });
  await runJob(id);
  return new Response("OK", { status: 200 });
}
