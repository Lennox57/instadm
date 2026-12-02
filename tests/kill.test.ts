// Kill switch endpoint, the gate in front of every Meta send, and Sentry alerts. fetch, Redis and Sentry mocked.
import { test, mock, beforeEach } from "node:test";
import assert from "node:assert/strict";

let kill = false;
let redisDown = false;
let totals = { sends: 0, forbidden: 0, errors: 0 };
let recordFails = false;
const alerts: { message: string; level: string; severity: string; extra?: Record<string, unknown> }[] = [];
mock.module("@sentry/node", {
  namedExports: {
    initWithoutDefaultIntegrations: () => {},
    captureMessage: (message: string, c: { level: string; tags: { severity: string }; extra?: Record<string, unknown> }) =>
      void alerts.push({ message, level: c.level, severity: c.tags.severity, extra: c.extra }),
    flush: async () => true,
  },
});
mock.module("../lib/store.ts", {
  namedExports: {
    getKill: async () => {
      if (redisDown) throw new Error("Redis down");
      return kill;
    },
    recordSend: async (outcome: "ok" | "forbidden" | "error") => {
      if (recordFails) throw new Error("Redis down");
      totals = { sends: totals.sends + 1, forbidden: totals.forbidden + Number(outcome === "forbidden"), errors: totals.errors + Number(outcome !== "ok") };
      return totals;
    },
    setKill: async (on: boolean) => {
      const was = kill;
      kill = on;
      return was;
    },
    getCachedPageToken: async () => null,
    setCachedPageToken: async () => {},
    clearCachedPageToken: async () => {},
  },
});

const sent: string[] = []; // paths POSTed to Meta
const bodies: unknown[] = []; // their JSON bodies
const requests: { url: string; auth: string | null }[] = []; // every call to Meta, reads included
let respond: (path: string, n: number) => Response = () => Response.json({ ok: true });
mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
  requests.push({ url, auth: new Headers(init?.headers).get("authorization") });
  if (init?.method !== "POST") return Response.json({});
  const path = new URL(url).pathname;
  sent.push(path);
  bodies.push(init.body ? JSON.parse(String(init.body)) : undefined);
  return respond(path, sent.length);
});
mock.method(console, "warn", () => {});
mock.method(console, "error", () => {});

Object.assign(process.env, { IG_ACCESS_TOKEN: "t", SENTRY_DSN: "https://k@example.test/1", ADMIN_SECRET: "s3cret" });
const ig = await import("../lib/ig.ts");
const { SendBlocked } = await import("../lib/guard.ts");
ig.retryPolicy.delayMs = 1;
const { POST } = await import("../app/api/admin/kill/route.ts");

beforeEach(() => {
  kill = false;
  redisDown = false;
  totals = { sends: 0, forbidden: 0, errors: 0 };
  recordFails = false;
  alerts.length = 0;
  sent.length = 0;
  bodies.length = 0;
  requests.length = 0;
  respond = () => Response.json({ ok: true });
  process.env.SIMPLECHAT_HARDENED = "1";
});

const button = { content_type: "text" as const, title: "b", payload: "GET:1" };
const sends = [
  () => ig.sendDM("ig", "u", "x"),
  () => ig.sendLinkButton("u", "x", "t", "https://a.test"),
  () => ig.replyToComment("c", "x"),
  () => ig.sendPrivateReply("ig", "c", "x", button, "y"),
];

test("kill switch on: every kind of send is blocked before reaching Meta, with a Sentry warning", async () => {
  kill = true;
  for (const s of sends) await assert.rejects(s(), SendBlocked);
  assert.deepEqual(sent, []);
  assert.ok(alerts.length >= 4 && alerts.every((a) => a.level === "warning"));
});

test("kill switch off, or flag off: sends go through", async () => {
  for (const s of sends) await s();
  assert.equal(sent.length, 4);
  kill = true;
  delete process.env.SIMPLECHAT_HARDENED;
  for (const s of sends) await s();
  assert.equal(sent.length, 8);
  assert.deepEqual(alerts, []);
});

test("Redis unreadable: nothing is sent", async () => {
  redisDown = true;
  await assert.rejects(sends[0](), /Redis down/);
  assert.deepEqual(sent, []);
});

test("token: sent as a Bearer header, never in the URL, and DEBUG_TIMING doesn't log it", async () => {
  const logs: unknown[][] = [];
  const log = mock.method(console, "log", (...a: unknown[]) => void logs.push(a));
  await ig.followsMe("u").catch(() => {});
  await ig.replyToComment("c", "x");
  await ig.sendDM("ig", "u", "x");
  log.mock.restore();
  assert.ok(requests.length >= 3);
  for (const r of requests) {
    assert.equal(r.auth, "Bearer t");
    assert.doesNotMatch(r.url, /[?&]access_token\b/);
  }
  assert.doesNotMatch(JSON.stringify(logs), /Bearer|[?&]access_token\b/);
});

const post = (body?: string, auth: string | null = "Bearer s3cret") =>
  POST(new Request("http://x/api/admin/kill", { method: "POST", body, headers: auth ? { authorization: auth } : {} }));

test("admin endpoint: refuses without the secret", async () => {
  assert.equal((await post(undefined, null)).status, 401);
  assert.equal((await post(undefined, "Bearer nope")).status, 401);
  delete process.env.ADMIN_SECRET;
  assert.equal((await post(undefined, "Bearer undefined")).status, 500);
  process.env.ADMIN_SECRET = "s3cret";
  assert.equal(kill, false);
});

test("admin endpoint: toggles, sets, and refuses an unclear body", async () => {
  assert.deepEqual(await (await post()).json(), { kill: true, hardened: true });
  assert.deepEqual(await (await post()).json(), { kill: false, hardened: true });
  await post('{"on": true}');
  await post('{"on": true}');
  assert.equal(kill, true);
  for (const bad of ["{", "null", "{}", '{"on":"false"}']) assert.equal((await post(bad)).status, 400);
  assert.equal(kill, true);
  delete process.env.SIMPLECHAT_HARDENED;
  assert.deepEqual(await (await post('{"on": false}')).json(), { kill: false, hardened: false });
});

const refuse = (status: number) => () => Response.json({ error: { message: "no", code: 10, fbtrace_id: "tr" } }, { status });
const critical = () => alerts.filter((a) => a.severity === "critical");

test("403s above 5% of sends: one critical alert, kill switch on, next sends blocked", async () => {
  totals = { sends: 37, forbidden: 1, errors: 1 };
  respond = refuse(403);
  await assert.rejects(sends[0](), /Instagram API 403/); // 2 of 38
  assert.equal(kill, true);
  assert.deepEqual(critical().map((a) => [a.level, a.severity]), [["fatal", "critical"]]);
  await assert.rejects(sends[0](), SendBlocked);
  assert.equal(sent.length, 1);
});

test("a 403 at 5% or under, or other errors, don't trip it", async () => {
  totals = { sends: 39, forbidden: 1, errors: 1 };
  respond = refuse(403);
  await assert.rejects(sends[0]()); // 2 of 40
  respond = refuse(400);
  await assert.rejects(sends[0]());
  respond = () => Response.json({ ok: true });
  await sends[0]();
  assert.deepEqual(totals, { sends: 42, forbidden: 2, errors: 3 });
  assert.equal(kill, false);
  assert.deepEqual(critical(), []);
});

test("private reply: quick-reply button refused with a 400 -> one text fallback, without the button", async () => {
  respond = (_p, n) => (n === 1 ? refuse(400)() : Response.json({ ok: true }));
  assert.equal(await sends[3](), "text");
  assert.equal(sent.length, 2);
  assert.ok((bodies[0] as { message: { quick_replies?: unknown } }).message.quick_replies);
  assert.deepEqual((bodies[1] as { message: unknown }).message, { text: "y" });
});

for (const status of [403, 429, 404])
  test(`private reply refused with a ${status}: no text fallback, Meta body in Sentry, counted as an error`, async () => {
    respond = refuse(status);
    await assert.rejects(sends[3](), new RegExp(`Instagram API ${status}`));
    assert.equal(sent.length, 1);
    assert.deepEqual(totals, { sends: 1, forbidden: Number(status === 403), errors: 1 });
    const warning = alerts.find((a) => a.message.includes("refused by Meta"));
    assert.deepEqual(warning?.extra, { status, endpoint: "/me/messages", meta: { message: "no", code: 10, fbtrace_id: "tr" } });
  });

test("400 on a send without a quick reply (link button, public reply): not retried", async () => {
  respond = refuse(400);
  await assert.rejects(sends[1]());
  await assert.rejects(sends[2]());
  assert.equal(sent.length, 2);
  assert.equal(totals.errors, 2);
});

test("5xx, then OK: retried once; twice 5xx: fails after one retry", async () => {
  respond = (_p, n) => (n === 1 ? refuse(503)() : Response.json({ ok: true }));
  await sends[0]();
  assert.equal(sent.length, 2);
  assert.deepEqual(totals, { sends: 1, forbidden: 0, errors: 0 }, "one send counted");
  sent.length = 0;
  respond = refuse(500);
  await assert.rejects(sends[0](), /Instagram API 500/);
  assert.equal(sent.length, 2);
});

test("ECONNRESET / ETIMEDOUT: retried once; other network errors: not retried", async () => {
  const fail = (code: string) => {
    throw new TypeError("fetch failed", { cause: Object.assign(new Error(code), { code }) });
  };
  for (const code of ["ECONNRESET", "ETIMEDOUT"]) {
    sent.length = 0;
    respond = (_p, n) => (n === 1 ? fail(code) : Response.json({ ok: true }));
    await sends[0]();
    assert.equal(sent.length, 2, code);
  }
  sent.length = 0;
  respond = () => fail("ENOTFOUND");
  await assert.rejects(sends[0](), /fetch failed/);
  assert.equal(sent.length, 1);
});

test("private reply refused with a 403 that trips the switch: nothing else is sent", async () => {
  totals = { sends: 30, forbidden: 1, errors: 1 };
  respond = refuse(403);
  await assert.rejects(sends[3](), /Instagram API 403/);
  assert.equal(kill, true);
  await assert.rejects(sends[3](), SendBlocked);
  assert.equal(sent.length, 1);
});

test("monitoring failure doesn't turn a sent DM into an error; flag off counts nothing", async () => {
  recordFails = true;
  await sends[0]();
  recordFails = false;
  delete process.env.SIMPLECHAT_HARDENED;
  respond = refuse(403);
  await assert.rejects(sends[0](), /403/);
  assert.deepEqual(totals, { sends: 0, forbidden: 0, errors: 0 });
  assert.equal(kill, false);
});
