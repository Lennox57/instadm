// Kill switch endpoint, the gate in front of every Meta send, and Sentry alerts. fetch, Redis and Sentry mocked.
import { test, mock, beforeEach } from "node:test";
import assert from "node:assert/strict";

let kill = false;
let redisDown = false;
let totals = { sends: 0, forbidden: 0 };
let recordFails = false;
const alerts: { message: string; level: string; severity: string }[] = [];
mock.module("@sentry/node", {
  namedExports: {
    initWithoutDefaultIntegrations: () => {},
    captureMessage: (message: string, c: { level: string; tags: { severity: string } }) => void alerts.push({ message, level: c.level, severity: c.tags.severity }),
    flush: async () => true,
  },
});
mock.module("../lib/store.ts", {
  namedExports: {
    getKill: async () => {
      if (redisDown) throw new Error("Redis down");
      return kill;
    },
    recordSend: async (forbidden: boolean) => {
      if (recordFails) throw new Error("Redis down");
      totals = { sends: totals.sends + 1, forbidden: totals.forbidden + Number(forbidden) };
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
let respond: (path: string) => Response = () => Response.json({ ok: true });
mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
  if (init?.method !== "POST") return Response.json({});
  const path = new URL(url).pathname;
  sent.push(path);
  return respond(path);
});
mock.method(console, "warn", () => {});
mock.method(console, "error", () => {});

Object.assign(process.env, { IG_ACCESS_TOKEN: "t", SENTRY_DSN: "https://k@example.test/1", ADMIN_SECRET: "s3cret" });
const ig = await import("../lib/ig.ts");
const { SendBlocked } = await import("../lib/guard.ts");
const { POST } = await import("../app/api/admin/kill/route.ts");

beforeEach(() => {
  kill = false;
  redisDown = false;
  totals = { sends: 0, forbidden: 0 };
  recordFails = false;
  alerts.length = 0;
  sent.length = 0;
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

const refuse = (status: number) => () => Response.json({ error: { message: "no" } }, { status });

test("403s above 5% of sends: one critical alert, kill switch on, next sends blocked", async () => {
  totals = { sends: 37, forbidden: 1 };
  respond = refuse(403);
  await assert.rejects(sends[0](), /Instagram API 403/); // 2 of 38
  assert.equal(kill, true);
  assert.deepEqual(alerts.map((a) => [a.level, a.severity]), [["fatal", "critical"]]);
  await assert.rejects(sends[0](), SendBlocked);
  assert.equal(sent.length, 1);
});

test("a 403 at 5% or under, or other errors, don't trip it", async () => {
  totals = { sends: 39, forbidden: 1 };
  respond = refuse(403);
  await assert.rejects(sends[0]()); // 2 of 40
  respond = refuse(400);
  await assert.rejects(sends[0]());
  respond = () => Response.json({ ok: true });
  await sends[0]();
  assert.deepEqual(totals, { sends: 42, forbidden: 2 });
  assert.equal(kill, false);
  assert.deepEqual(alerts, []);
});

test("private reply refused with a 403 that trips the switch: the text retry is blocked", async () => {
  respond = refuse(403);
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
  assert.deepEqual(totals, { sends: 0, forbidden: 0 });
  assert.equal(kill, false);
});
