// Admin endpoints (app/api/admin/*): "Authorization: Bearer <ADMIN_SECRET>", compared in constant time.
import { safeEqual } from "./util";

/** Null if the request carries the admin secret; otherwise the response to send back (500 if it isn't set, else 401). */
export function refuseUnlessAdmin(req: Request, what: string): Response | null {
  const secret = process.env.ADMIN_SECRET;
  if (!secret) {
    console.error(`${what} refused: ADMIN_SECRET is not set`);
    return new Response("ADMIN_SECRET not set", { status: 500 });
  }
  if (!safeEqual(req.headers.get("authorization") ?? "", `Bearer ${secret}`)) return new Response("Unauthorized", { status: 401 });
  return null;
}
