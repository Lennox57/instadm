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
  pexpire: () => 1,
  incr: (k: string) => (kv[k] = Number(kv[k] ?? 0) + 1),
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
  set = async (k: string, v: string, o?: { get?: boolean }) => {
    const before = kv[k] ?? null;
    kv[k] = JSON.parse(v);
    return o?.get ? before : "OK";
  };
  zrem = async (k: string, m: string) => ops.zrem(k, m);
  multi() {
    const queue: (() => unknown)[] = [];
    const tx: Record<string, unknown> = { exec: async () => queue.map((run) => run()) };
    for (const [name, op] of Object.entries(ops)) tx[name] = (...a: never[]) => (queue.push(() => (op as (...x: never[]) => unknown)(...a)), tx);
    return tx;
  }
}
mock.module("@upstash/redis", { namedExports: { Redis: FakeRedis } });
const { getKill, recordReadError, recordSend, setKill, takeDmSlot } = await import("../lib/store.ts");

const T = Date.parse("2026-12-01T11:00:00Z");
const HOUR = 3_600_000;
beforeEach(() => {
  for (const k of Object.keys(zsets)) delete zsets[k];
});

test("8 DMs per sliding hour, per account", async () => {
  for (let i = 0; i < 8; i++) assert.equal(await takeDmSlot("a", { now: T + i * 1000 }), null);
  assert.equal(await takeDmSlot("a", { now: T + 9000 }), "hour");
  assert.equal(zsets["dm_sent:a"].size, 8, "a refused send takes no slot");
  assert.equal(await takeDmSlot("b", { now: T + 9000 }), null, "another account has its own window");
  assert.equal(await takeDmSlot("a", { now: T + HOUR - 1 }), "hour");
  assert.equal(await takeDmSlot("a", { now: T + HOUR }), null, "the first slot slid out");
  assert.equal(await takeDmSlot("a", { now: T + HOUR }), "hour");
});

test("50 DMs per sliding day", async () => {
  for (let i = 0; i < 50; i++) assert.equal(await takeDmSlot("a", { now: T + i * 10 * 60_000 }), null);
  const later = T + 50 * 10 * 60_000;
  assert.equal(await takeDmSlot("a", { now: later }), "day");
  assert.equal(await takeDmSlot("a", { now: T + 24 * HOUR }), null);
  assert.equal(await takeDmSlot("a", { now: T + 24 * HOUR }), "day");
});

test("forced slots always pass and count for the others", async () => {
  for (let i = 0; i < 10; i++) assert.equal(await takeDmSlot("a", { force: true, now: T }), null);
  assert.equal(await takeDmSlot("a", { now: T }), "hour");
});

test("concurrent sends never exceed the limit", async () => {
  const r = await Promise.all(Array.from({ length: 30 }, () => takeDmSlot("a", { now: T })));
  assert.ok(r.filter((x) => x === null).length <= 8);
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
