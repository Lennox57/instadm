import { isHardened } from "@/lib/hardened";
import { getKill, setKill } from "@/lib/store";
import { safeEqual } from "@/lib/util";

// Kill switch. "Authorization: Bearer <ADMIN_SECRET>". Body {"on": true} or {"on": false} sets it; no body toggles it.
export async function POST(req: Request) {
  const secret = process.env.ADMIN_SECRET;
  if (!secret) {
    console.error("Kill switch refused: ADMIN_SECRET is not set");
    return new Response("ADMIN_SECRET not set", { status: 500 });
  }
  if (!safeEqual(req.headers.get("authorization") ?? "", `Bearer ${secret}`)) return new Response("Unauthorized", { status: 401 });

  const raw = await req.text();
  let on: unknown;
  try {
    on = raw ? (JSON.parse(raw) as { on?: unknown } | null)?.on : !(await getKill());
  } catch {
    on = undefined;
  }
  // Anything unclear is refused rather than guessed: a typo must not switch sending back on.
  if (typeof on !== "boolean") return Response.json({ error: 'Send {"on": true}, {"on": false}, or no body to toggle' }, { status: 400 });
  await setKill(on);
  console.warn(`Kill switch turned ${on ? "ON" : "off"} by admin`);
  // `hardened: false` = the switch is stored but has no effect until SIMPLECHAT_HARDENED=1.
  return Response.json({ kill: on, hardened: isHardened() });
}
