import { refuseUnlessAdmin } from "@/lib/admin";
import { pausedUntil } from "@/lib/guard";
import { isHardened, MAX_CALLS_PER_HOUR } from "@/lib/hardened";
import { getAppUsage, getBucUsage, metaCalls, recentMetaErrors, sendCounts } from "@/lib/store";

// Rate-limit observability. "Authorization: Bearer <ADMIN_SECRET>". The last usage headers Meta sent, sends over the
// last hour and 24 hours (counted, no longer capped), calls to Meta against our own hourly cap, the current pause if
// any, and the last 10 Meta errors of each category (rate_limit_app #4, permission_denied #10,
// rate_limit_business_use_case #80004, other).
export async function GET(req: Request) {
  const refused = refuseUnlessAdmin(req, "Usage");
  if (refused) return refused;
  const now = Date.now();
  const [appUsage, bucUsage, sends, calls, pause, errors] = await Promise.all([
    getAppUsage(),
    getBucUsage(),
    sendCounts(now),
    metaCalls(now),
    pausedUntil(now),
    recentMetaErrors(),
  ]);
  return Response.json(
    {
      hardened: isHardened(),
      at: now,
      appUsage,
      bucUsage,
      sends: { lastHour: sends.hour, last24h: sends.day },
      metaCalls: { lastHour: calls.count, cap: MAX_CALLS_PER_HOUR },
      pause,
      errors,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
