// GET /api/admin/usage: auth, and what it reports. Redis (lib/store.ts) and the pause (lib/guard.ts) mocked.
import { test, mock, beforeEach } from "node:test";
import assert from "node:assert/strict";

const NOW = Date.parse("2026-12-02T11:00:00Z");
const appUsage = { call_count: 42, total_time: 10, total_cputime: 8, at: NOW - 1000 };
const bucUsage = { call_count: 61, business_id: "178", type: "instagram", estimated_time_to_regain_access: 0, at: NOW - 2000 };
const errors = {
  rate_limit_app: Array.from({ length: 10 }, (_, i) => ({ at: NOW - i, kind: "send", status: 400, code: 4, endpoint: "/me/messages" })),
  permission_denied: [{ at: NOW, kind: "read", status: 403, code: 10, endpoint: "/{id}" }],
  rate_limit_business_use_case: [],
  other: [],
};
let pause: { until: number; reason: string } | null = null;
let stored = true;

mock.module("../lib/store.ts", {
  namedExports: {
    getAppUsage: async () => (stored ? appUsage : null),
    getBucUsage: async () => (stored ? bucUsage : null),
    sendCounts: async () => ({ hour: 7, day: 130 }),
    metaCalls: async () => ({ count: 55, oldest: NOW - 3_000_000 }),
    recentMetaErrors: async () => errors,
  },
});
mock.module("../lib/guard.ts", { namedExports: { pausedUntil: async () => pause } });
mock.method(console, "error", () => {});

process.env.ADMIN_SECRET = "s3cret";
const { GET } = await import("../app/api/admin/usage/route.ts");
const get = (auth: string | null = "Bearer s3cret") =>
  GET(new Request("http://x/api/admin/usage", { headers: auth ? { authorization: auth } : {} }));

beforeEach(() => {
  pause = null;
  stored = true;
  process.env.ADMIN_SECRET = "s3cret";
  process.env.SIMPLECHAT_HARDENED = "1";
});

test("refuses without the admin secret, 500 if it isn't set", async () => {
  assert.equal((await get(null)).status, 401);
  assert.equal((await get("Bearer nope")).status, 401);
  assert.equal((await get("s3cret")).status, 401);
  delete process.env.ADMIN_SECRET;
  assert.equal((await get("Bearer undefined")).status, 500);
});

test("reports last usage headers, sends 1h/24h, calls vs cap, pause, last errors per category; never cached", async () => {
  pause = { until: NOW + 300_000, reason: "x-app-usage call_count 93% > 90%" };
  const res = await get();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const body = await res.json();
  assert.equal(body.hardened, true);
  assert.deepEqual(body.appUsage, appUsage);
  assert.deepEqual(body.bucUsage, bucUsage);
  assert.deepEqual(body.sends, { lastHour: 7, last24h: 130 });
  assert.deepEqual(body.metaCalls, { lastHour: 55, cap: 200 });
  assert.deepEqual(body.pause, pause);
  assert.deepEqual(Object.keys(body.errors), ["rate_limit_app", "permission_denied", "rate_limit_business_use_case", "other"]);
  assert.equal(body.errors.rate_limit_app.length, 10);
  assert.equal(body.errors.permission_denied[0].code, 10);
});

test("nothing seen yet: nulls, not an error", async () => {
  stored = false;
  delete process.env.SIMPLECHAT_HARDENED;
  const body = await (await get()).json();
  assert.deepEqual([body.appUsage, body.bucUsage, body.pause, body.hardened], [null, null, null, false]);
});
