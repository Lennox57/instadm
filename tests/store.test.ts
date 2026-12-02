// lib/store.ts protections against an in-memory stand-in for the few Redis commands they use.
import { test, mock, beforeEach } from "node:test";
import assert from "node:assert/strict";

const zsets: Record<string, Map<string, number>> = {};
const z = (k: string) => (zsets[k] ??= new Map());
const num = (v: number | string) => (v === "+inf" ? Infinity : Number(v));
const ops = {
  zremrangebyscore: (k: string, min: number, max: number) => {
    const out = [...z(k)].filter(([, s]) => s >= min && s <= max);
    for (const [m] of out) z(k).delete(m);
    return out.length;
  },
  zadd: (k: string, e: { score: number; member: string }) => (z(k).set(e.member, e.score), 1),
  zcard: (k: string) => z(k).size,
  zcount: (k: string, min: number, max: number | string) => [...z(k).values()].filter((s) => s >= min && s <= num(max)).length,
  zrem: (k: string, m: string) => Number(z(k).delete(m)),
  pexpire: (k: string, ms: number) => ((ttls[k] = ms / 1000), 1),
  incr: (k: string) => (kv[k] = Number(kv[k] ?? 0) + 1),
  lpush: (k: string, v: unknown) => ((kv[k] = [v, ...((kv[k] as unknown[]) ?? [])]), (kv[k] as unknown[]).length),
  ltrim: (k: string, start: number, stop: number) => ((kv[k] = ((kv[k] as unknown[]) ?? []).slice(start, stop + 1)), "OK"),
  zrange: (k: string, min: number, max: number | string, o: { offset: number; count: number; withScores: boolean }) =>
    [...z(k)]
      .filter(([, sc]) => sc >= min && sc <= num(max))
      .sort((a, b) => a[1] - b[1])
      .slice(o.offset, o.offset + o.count)
      .flatMap(([m, sc]) => (o.withScores ? [m, sc] : [m])),
  expire: (k: string, seconds: number) => ((ttls[k] = seconds), 1),
};
const kv: Record<string, unknown> = {};
const ttls: Record<string, number> = {};
class FakeRedis {
  get = async (k: string) => kv[k] ?? null;
  del = async (...keys: string[]) => {
    const had = keys.filter((k) => k in kv || k in zsets).length;
    for (const k of keys) {
      delete kv[k];
      delete zsets[k];
    }
    return had;
  };
  // Upstash parses values as JSON on the way out: "1" comes back as the number 1.
  set = async (k: string, v: unknown, o?: { get?: boolean; px?: number; ex?: number }) => {
    const before = kv[k] ?? null;
    kv[k] = typeof v === "string" ? JSON.parse(v) : v;
    if (o?.px) ttls[k] = o.px / 1000;
    return o?.get ? before : "OK";
  };
  zrem = async (k: string, m: string) => ops.zrem(k, m);
  lrange = async (k: string, start: number, stop: number) => ((kv[k] as unknown[]) ?? []).slice(start, stop + 1);
  multi() {
    const queue: (() => unknown)[] = [];
    const tx: Record<string, unknown> = { exec: async () => queue.map((run) => run()) };
    for (const [name, op] of Object.entries(ops)) tx[name] = (...a: never[]) => (queue.push(() => (op as (...x: never[]) => unknown)(...a)), tx);
    return tx;
  }
}
mock.module("@upstash/redis", { namedExports: { Redis: FakeRedis } });
const { extendPause, getKill, getPause, metaCalls, rateLimitStrike, recentMetaErrors, recordMetaCall, recordMetaError, recordReadError, recordSend, sendCounts, setKill } =
  await import("../lib/store.ts");

const T = Date.parse("2026-12-01T11:00:00Z");
const HOUR = 3_600_000;
beforeEach(() => {
  for (const k of Object.keys(zsets)) delete zsets[k];
  for (const k of Object.keys(kv)) delete kv[k];
});

test("sends over the last hour and 24 hours: counted, never capped, and kept when the kill switch is turned off", async () => {
  for (let i = 0; i < 60; i++) await recordSend("ok", T + i * 1000);
  await recordSend("forbidden", T + 2 * HOUR);
  assert.deepEqual(await sendCounts(T + 2 * HOUR), { hour: 1, day: 61 });
  await setKill(false);
  assert.deepEqual(await sendCounts(T + 2 * HOUR), { hour: 1, day: 61 });
  assert.deepEqual(await sendCounts(T + 25 * HOUR), { hour: 0, day: 1 }, "older than 24 hours: gone");
});

test("calls to Meta over a sliding hour, with the oldest one", async () => {
  assert.deepEqual(await metaCalls(T), { count: 0, oldest: null });
  for (let i = 0; i < 3; i++) await recordMetaCall(T + i * 60_000);
  assert.deepEqual(await metaCalls(T + 3 * 60_000), { count: 3, oldest: T });
  assert.deepEqual(await metaCalls(T + HOUR), { count: 2, oldest: T + 60_000 }, "the first one left the hour");
});

test("pause: only ever pushed later, with a TTL matching its end", async () => {
  assert.equal(await getPause(), null);
  assert.equal(await extendPause({ until: T + 5 * 60_000, reason: "a" }, T), true);
  assert.equal(ttls["simplechat:pause"], 300);
  assert.equal(await extendPause({ until: T + 60_000, reason: "b" }, T), false, "a shorter pause doesn't shorten it");
  assert.deepEqual(await getPause(), { until: T + 5 * 60_000, reason: "a" });
  assert.equal(await extendPause({ until: T + 8 * 60_000, reason: "c" }, T), true);
  assert.equal((await getPause())?.reason, "c");
});

test("rate-limit strikes count up and reset after a calm half hour (TTL)", async () => {
  assert.equal(await rateLimitStrike(), 1);
  assert.equal(await rateLimitStrike(), 2);
  assert.equal(await rateLimitStrike(), 3);
  assert.equal(ttls["simplechat:ratelimit:strikes"], 1800);
});

test("kill switch", async () => {
  assert.equal(await getKill(), false);
  assert.equal(await setKill(true), false);
  assert.equal(await getKill(), true);
  assert.equal(await setKill(true), true, "already on");
  await setKill(false);
  assert.equal(await getKill(), false);
  kv["simplechat:kill"] = 0; // set to 0 by hand
  assert.equal(await getKill(), false);
});

test("403 window slides over 1 hour and restarts when the kill switch is turned off", async () => {
  assert.deepEqual(await recordSend("forbidden", T), { sends: 1, forbidden: 1, errors: 1 });
  assert.deepEqual(await recordSend("ok", T + 1), { sends: 2, forbidden: 1, errors: 1 });
  assert.deepEqual(await recordSend("error", T + 2), { sends: 3, forbidden: 1, errors: 2 });
  assert.deepEqual(await recordSend("ok", T + HOUR), { sends: 3, forbidden: 0, errors: 1 });
  await setKill(false);
  assert.deepEqual(await recordSend("forbidden", T + HOUR + 1), { sends: 1, forbidden: 1, errors: 1 });
});

test("read errors: one key per UTC day, 7-day TTL", async () => {
  assert.equal(await recordReadError(T), 1);
  assert.equal(await recordReadError(T + 1000), 2);
  assert.equal(await recordReadError(T + 24 * HOUR), 1, "next day, new key");
  assert.equal(kv["simplechat:errors:reads:2026-12-01"], 2);
  assert.equal(ttls["simplechat:errors:reads:2026-12-01"], 604800);
  assert.equal(ttls["simplechat:errors:reads:2026-12-02"], 604800);
});

test("recent Meta errors: the last 10 per category, newest first, kept a week", async () => {
  for (let i = 0; i < 12; i++) await recordMetaError("rate_limit_app", { at: T + i, kind: "send", status: 400, code: 4, endpoint: "/me/messages" });
  await recordMetaError("permission_denied", { at: T, kind: "read", status: 403, code: 10, endpoint: "/{id}" });
  const recent = await recentMetaErrors();
  assert.deepEqual(recent.rate_limit_app.map((e) => e.at - T), [11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
  assert.equal(recent.permission_denied.length, 1);
  assert.deepEqual([recent.rate_limit_business_use_case, recent.other], [[], []]);
  assert.equal(ttls["meta_errors:rate_limit_app"], 7 * 24 * 3600);
});
