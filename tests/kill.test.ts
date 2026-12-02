// Kill switch endpoint, the gate in front of every Meta send, and Sentry alerts. fetch, Redis and Sentry mocked.
import { test, mock, beforeEach } from "node:test";
import assert from "node:assert/strict";

let kill = false;
let redisDown = false;
let totals = { sends: 0, forbidden: 0, errors: 0 };
let recordFails = false;
let readErrors = 0;
let pause: { until: number; reason: string } | null = null;
let strikes = 0;
let calls = { count: 0, oldest: null as number | null };
let usage: { app?: object; buc?: object } = {};
const recentErrors: [string, Record<string, unknown>][] = [];
type Captured = { error: Error; c: { level: string; tags: Record<string, string>; contexts: { meta: Record<string, unknown> }; extra: { meta_body: unknown } } };
const captured: Captured[] = [];
type SentryOptions = { beforeSend: (e: object) => object; beforeBreadcrumb: (b: object) => object };
let sentryOptions: SentryOptions | undefined;
const alerts: { message: string; level: string; severity: string; extra?: Record<string, unknown> }[] = [];
mock.module("@sentry/node", {
  namedExports: {
    initWithoutDefaultIntegrations: (o: SentryOptions) => void (sentryOptions = o),
    captureMessage: (message: string, c: { level: string; tags: { severity: string }; extra?: Record<string, unknown> }) =>
      void alerts.push({ message, level: c.level, severity: c.tags.severity, extra: c.extra }),
    captureException: (error: Error, c: Captured["c"]) => void captured.push({ error, c }),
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
    recordReadError: async () => ++readErrors,
    recordMetaCall: async (now: number) => void (calls = { count: calls.count + 1, oldest: calls.oldest ?? now }),
    metaCalls: async () => calls,
    saveAppUsage: async (u: object) => void (usage.app = u),
    saveBucUsage: async (u: object) => void (usage.buc = u),
    getPause: async () => pause,
    extendPause: async (p: { until: number; reason: string }) => {
      if (pause && pause.until >= p.until) return false;
      pause = p;
      return true;
    },
    rateLimitStrike: async () => ++strikes,
    recordMetaError: async (category: string, e: Record<string, unknown>) => void recentErrors.push([category, e]),
    getCachedPageToken: async () => null,
    setCachedPageToken: async () => {},
    clearCachedPageToken: async () => {},
  },
});

const sent: string[] = []; // paths POSTed to Meta
const bodies: unknown[] = []; // their JSON bodies
let respond: (path: string, n: number, url: string) => Response = () => Response.json({ ok: true });
let respondRead: (path: string) => Response = () => Response.json({});
mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
  if (init?.method !== "POST") return respondRead(new URL(url).pathname);
  const path = new URL(url).pathname;
  sent.push(path);
  bodies.push(init.body ? JSON.parse(String(init.body)) : undefined);
  return respond(path, sent.length, url);
});
const warn = mock.method(console, "warn", () => {});
const error = mock.method(console, "error", () => {});

Object.assign(process.env, { IG_ACCESS_TOKEN: "t", SENTRY_DSN: "https://k@example.test/1", ADMIN_SECRET: "s3cret", META_APP_SECRET: "appsecret42" });
const ig = await import("../lib/ig.ts");
const { SendBlocked, SendPaused } = await import("../lib/guard.ts");
ig.retryPolicy.delayMs = 1;
const { POST } = await import("../app/api/admin/kill/route.ts");
const { maskToken } = await import("../lib/alerts.ts");

beforeEach(() => {
  kill = false;
  redisDown = false;
  totals = { sends: 0, forbidden: 0, errors: 0 };
  recordFails = false;
  readErrors = 0;
  pause = null;
  strikes = 0;
  calls = { count: 0, oldest: null };
  usage = {};
  recentErrors.length = 0;
  captured.length = 0;
  alerts.length = 0;
  sent.length = 0;
  bodies.length = 0;
  respond = () => Response.json({ ok: true });
  respondRead = () => Response.json({});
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
    assert.equal(captured.length, 1);
    assert.deepEqual(captured[0].c.extra.meta_body, { message: "no", code: 10, fbtrace_id: "tr" });
    assert.equal(captured[0].c.tags.meta_status, String(status));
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

test("fewer than 20 sends in the hour: 403s don't trip the switch, whatever the ratio", async () => {
  totals = { sends: 17, forbidden: 17, errors: 17 };
  respond = refuse(403);
  await assert.rejects(sends[0](), /403/); // 18 of 18
  await assert.rejects(sends[0](), /403/); // 19 of 19
  assert.equal(kill, false);
  await assert.rejects(sends[0](), /403/); // 20 of 20
  assert.equal(kill, true);
});

test("Meta refusal in Sentry: exception with the full context, recipient id cut", async () => {
  respond = () =>
    Response.json(
      { error: { message: "Rate limited", type: "OAuthException", code: 100, error_subcode: 2207051, fbtrace_id: "AbC123" } },
      { status: 429 },
    );
  await assert.rejects(ig.sendDM("ig", "17841400000098765", "x"));
  await assert.rejects(ig.sendPrivateReply("ig", "18000000000000001", "x", button, "y"));
  await assert.rejects(ig.replyToComment("18000000000000002", "x"));
  assert.deepEqual(
    captured.map((x) => x.c.contexts.meta),
    [
      { status: 429, endpoint: "/me/messages", recipient_id_partial: "…8765", meta_error_code: 100, meta_error_message: "Rate limited", meta_error_type: "OAuthException", trace_id: "AbC123" },
      { status: 429, endpoint: "/me/messages", comment_id: "18000000000000001", meta_error_code: 100, meta_error_message: "Rate limited", meta_error_type: "OAuthException", trace_id: "AbC123" },
      { status: 429, endpoint: "/{id}/replies", comment_id: "18000000000000002", meta_error_code: 100, meta_error_message: "Rate limited", meta_error_type: "OAuthException", trace_id: "AbC123" },
    ].map((c) => ({
      comment_id: undefined,
      recipient_id_partial: undefined,
      app_call_count: undefined,
      buc_call_count: undefined,
      call_count_at_time: undefined,
      estimated_time_to_regain_access: undefined,
      ...c,
    })),
  );
  assert.ok(captured.every((x) => x.c.level === "error" && x.c.tags.meta_kind === "send"));
  assert.deepEqual(captured[0].c.extra.meta_body, { message: "Rate limited", type: "OAuthException", code: 100, error_subcode: 2207051, fbtrace_id: "AbC123" });
});

test("scrubber: no token or secret reaches Sentry, in the message, context, body or stack", async () => {
  const leak = `t s3cret appsecret42 https://graph.facebook.com/v27.0/me?access_token=EAAxyz&x=1 Authorization: Bearer EAAother`;
  respond = () => Response.json({ error: { message: leak, type: leak, code: 1, fbtrace_id: "t" } }, { status: 400 });
  await assert.rejects(ig.replyToComment("c", "x"));
  respond = () => Response.json({ error: { message: "x", code: 1 } }, { status: 403 });
  totals = { sends: 30, forbidden: 30, errors: 30 };
  await assert.rejects(ig.sendDM("ig", "u", leak)); // trips the switch: the critical alert is scrubbed too
  const sentToSentry = JSON.stringify([captured.map((x) => [x.error.message, x.error.stack, x.c]), alerts]);
  for (const secret of ["s3cret", "appsecret42", "EAAxyz", "EAAother", "access_token=E", "Bearer E"])
    assert.ok(!sentToSentry.includes(secret), `${secret} leaked`);
  assert.ok(sentToSentry.includes("[Filtered]"));
});

test("reads: 400/403/429 captured as read errors, every failure counted in simplechat:errors:reads, no auto-kill", async () => {
  for (const status of [400, 403, 429, 403, 403]) {
    respondRead = refuse(status);
    await assert.rejects(ig.followsMe("17841400000012345"));
  }
  assert.equal(await ig.getMedia("17900000000000001"), undefined, "a media read still returns undefined on failure");
  respondRead = refuse(404);
  await assert.rejects(ig.followsMe("u"));
  assert.equal(readErrors, 7);
  assert.equal(captured.length, 6, "the 404 is counted, not captured");
  assert.ok(captured.every((x) => x.c.tags.meta_kind === "read"));
  assert.equal(captured[0].c.contexts.meta.endpoint, "/{id}");
  assert.deepEqual(totals, { sends: 0, forbidden: 0, errors: 0 }, "reads are not sends");
  assert.equal(kill, false);
});

test("flag off: reads are not monitored", async () => {
  delete process.env.SIMPLECHAT_HARDENED;
  respondRead = refuse(403);
  await assert.rejects(ig.followsMe("u"));
  assert.equal(readErrors, 0);
  assert.equal(captured.length, 0);
});

test("URL button refused with a 400 -> UrlButtonRejected (bot.ts falls back to text); 403 or quick-reply 400 -> plain error", async () => {
  respond = refuse(400);
  const e = await ig.sendLinkButton("u", "x", "t", "https://a.test").catch((err) => err);
  assert.ok(e instanceof ig.UrlButtonRejected);
  assert.deepEqual(e.meta.body, { message: "no", code: 10, fbtrace_id: "tr" });
  assert.equal(sent.length, 1, "ig.ts itself sends nothing more");

  respond = refuse(403);
  const e403 = await ig.sendLinkButton("u", "x", "t", "https://a.test").catch((err) => err);
  assert.ok(!(e403 instanceof ig.UrlButtonRejected));
  assert.match(e403.message, /Instagram API 403/);

  sent.length = 0;
  respond = refuse(400);
  const quick = await ig.sendDM("ig", "u", "x", [button]).catch((err) => err);
  assert.ok(!(quick instanceof ig.UrlButtonRejected));
  assert.equal(sent.length, 1, "a quick-reply DM refused with a 400 is not retried");
});

// ─── Token masking: the token travels in the query string (Meta refuses Bearer for FLLB Page tokens) ─────────
const TOKEN = "EAAGpagetoken0123456789";

test("maskToken: query parameter, URL-encoded and JSON forms, several in one text", () => {
  assert.equal(
    maskToken(`https://graph.facebook.com/v27.0/me/messages?access_token=${TOKEN}&x=1`),
    "https://graph.facebook.com/v27.0/me/messages?access_token=***MASKED***&x=1",
  );
  assert.equal(maskToken(`a?fields=id&access_token=${TOKEN}`), "a?fields=id&access_token=***MASKED***");
  assert.equal(maskToken(`next=https%3A%2F%2Fg%3Faccess_token%3D${TOKEN}%26after%3DQ`), "next=https%3A%2F%2Fg%3Faccess_token%3D***MASKED***%26after%3DQ");
  assert.equal(maskToken(`{"id":"1","access_token": "${TOKEN}"}`), '{"id":"1","access_token": "***MASKED***"}');
  assert.equal(maskToken(`?access_token=${TOKEN} then ?ACCESS_TOKEN=${TOKEN}#x`), "?access_token=***MASKED*** then ?ACCESS_TOKEN=***MASKED***#x");
  assert.equal(maskToken("/me/messages?fields=access_token,name"), "/me/messages?fields=access_token,name", "a field name is not a value");
});

test("403 from Meta echoing the URL with the token: Sentry gets the URL masked, the console too", async () => {
  respond = (_p, _n, url) =>
    Response.json({ error: { message: `Permissions error for ${url}`, type: "OAuthException", code: 200, fbtrace_id: "Tr" } }, { status: 403 });
  const e = await ig.sendDM("ig", "u", "x").catch((err) => err);
  assert.match(e.message, /access_token=\*\*\*MASKED\*\*\*/, "the error itself (console, dashboard) is masked");
  assert.equal(captured.length, 1);
  const sentToSentry = JSON.stringify([captured[0].error.message, captured[0].error.stack, captured[0].c]);
  assert.match(sentToSentry, /graph\.facebook\.com\/v27\.0\/me\/messages\?access_token=\*\*\*MASKED\*\*\*/);
  assert.doesNotMatch(sentToSentry, /access_token=(?!\*\*\*MASKED)/);
  const logged = JSON.stringify([warn.mock.calls, error.mock.calls].flat().map((c) => c.arguments.map(String)));
  assert.doesNotMatch(logged, /access_token=(?!\*\*\*MASKED)/);
});

test("network error carrying the URL: masked, still retried once on ECONNRESET", async () => {
  respond = (_p, _n, url) => {
    throw new TypeError(`fetch failed: ${url}`, { cause: Object.assign(new Error(`socket hang up ${url}`), { code: "ECONNRESET" }) });
  };
  warn.mock.resetCalls();
  const e = await ig.sendDM("ig", "u", "x").catch((err) => err);
  assert.equal(sent.length, 2, "retried once");
  assert.equal(e.name, "MetaNetworkError");
  assert.equal(e.code, "ECONNRESET");
  assert.equal(e.cause, undefined, "the original error, URL included, is dropped");
  assert.match(e.message, /fetch failed: https:\/\/graph\.facebook\.com\/v27\.0\/me\/messages\?access_token=\*\*\*MASKED\*\*\*: socket hang up/);
  const logged = JSON.stringify(warn.mock.calls.map((c) => c.arguments.map(String)));
  assert.match(logged, /retrying once/);
  assert.doesNotMatch(logged, /access_token=(?!\*\*\*MASKED)/);
});

test("Sentry beforeSend / beforeBreadcrumb: URLs anywhere in the event are masked", async () => {
  await ig.sendDM("ig", "u", "x").catch(() => {}); // make sure Sentry was started
  respond = refuse(403);
  await ig.sendDM("ig", "u", "x").catch(() => {});
  assert.ok(sentryOptions, "Sentry initialised");
  const url = `https://graph.facebook.com/v27.0/me/messages?access_token=${TOKEN}&x=1`;
  const event = sentryOptions.beforeSend({
    message: `GET ${url}`,
    request: { url, query_string: `access_token=${TOKEN}`, headers: { Authorization: `Bearer ${TOKEN}` } },
    exception: { values: [{ value: `Instagram API 403 at ${url}` }] },
    breadcrumbs: [{ category: "fetch", data: { url, method: "POST" } }],
    contexts: { meta: { endpoint: url } },
    extra: { meta_body: { message: url } },
  });
  const crumb = sentryOptions.beforeBreadcrumb({ category: "fetch", data: { url } });
  const out = JSON.stringify([event, crumb]);
  assert.ok(!out.includes(TOKEN), "token leaked");
  assert.equal((event as { request: { url: string } }).request.url, "https://graph.facebook.com/v27.0/me/messages?access_token=***MASKED***&x=1");
});

// ─── Rate limits from Meta's usage headers and errors ────────────────────
const NOW = Date.parse("2026-12-02T11:00:00Z");
const MIN = 60_000;
const rateLimited = (code: number) => () =>
  Response.json({ error: { message: "Application request limit reached", type: "OAuthException", code, fbtrace_id: "rl" } }, { status: 400 });

for (const code of [4, 80004])
  test(`error #${code}: exponential backoff 1, 2, 4, 8 min, sends blocked meanwhile`, async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: NOW });
    const waits: number[] = [];
    for (let i = 0; i < 5; i++) {
      pause = null; // the previous pause is over
      respond = rateLimited(code);
      await assert.rejects(sends[0](), /Instagram API 400/);
      waits.push((pause!.until - NOW) / MIN);
      assert.match(pause!.reason, new RegExp(`#${code}`));
    }
    assert.deepEqual(waits, [1, 2, 4, 8, 8]);
    sent.length = 0;
    respond = () => Response.json({ ok: true });
    const e = await sends[0]().catch((err) => err);
    assert.ok(e instanceof SendPaused && e instanceof SendBlocked);
    assert.equal(e.until, NOW + 8 * MIN);
    assert.equal(sent.length, 0, "nothing reaches Meta during the pause");
    assert.ok(alerts.some((a) => /Sending paused until/.test(a.message)));
  });

test("other errors (#10, #200, 403) don't pause", async () => {
  for (const code of [10, 200]) {
    respond = rateLimited(code);
    await assert.rejects(sends[0]());
  }
  respond = refuse(403);
  await assert.rejects(sends[0]());
  assert.equal(pause, null);
  assert.equal(strikes, 0);
});

test("usage headers over the thresholds pause sending 5 minutes; under them, nothing", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const withHeaders = (headers: Record<string, string>) => () => Response.json({ ok: true }, { headers });
  respond = withHeaders({ "x-app-usage": '{"call_count":90,"total_time":10,"total_cputime":10}', "x-business-use-case-usage": '{"1":[{"type":"instagram","call_count":85}]}' });
  await sends[0]();
  assert.equal(pause, null, "at the thresholds: fine");
  assert.deepEqual(usage.app, { call_count: 90, total_time: 10, total_cputime: 10, at: NOW });

  respond = withHeaders({ "x-app-usage": '{"call_count":"91"}' });
  await sends[0]();
  assert.equal(pause?.until, NOW + 5 * MIN);
  assert.match(pause!.reason, /x-app-usage call_count 91% > 90%/);

  pause = null;
  respond = withHeaders({ "x-business-use-case-usage": '{"1":[{"type":"instagram","call_count":86,"estimated_time_to_regain_access":3}]}' });
  await sends[0]();
  assert.equal(pause?.until, NOW + 5 * MIN);
  assert.match(pause!.reason, /x-business-use-case-usage call_count 86% > 85%/);
  await assert.rejects(sends[0](), SendPaused);
});

test("usage headers on a read pause sends too, but reads keep going during a pause", async () => {
  respondRead = () => Response.json({ is_user_follow_business: true }, { headers: { "x-app-usage": '{"call_count":95}' } });
  assert.equal(await ig.followsMe("u"), true);
  assert.ok(pause);
  assert.equal(await ig.followsMe("u"), true, "reads are not blocked");
  await assert.rejects(sends[0](), SendPaused);
});

test("hard cap: 200 calls to Meta in the hour (reads included) blocks sends until the oldest one leaves the hour", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  calls = { count: 199, oldest: NOW - 50 * MIN };
  await sends[0](); // the 200th call
  assert.equal(calls.count, 200);
  const e = await sends[0]().catch((err) => err);
  assert.ok(e instanceof SendPaused);
  assert.equal(e.until, NOW + 10 * MIN);
  assert.match(e.message, /200 calls to Meta in the last hour \(cap 200\)/);
});

test("flag off: no call counted, no pause, even with usage at 100%", async () => {
  delete process.env.SIMPLECHAT_HARDENED;
  respond = () => Response.json({ ok: true }, { headers: { "x-app-usage": '{"call_count":100}' } });
  await sends[0]();
  respond = rateLimited(4);
  await assert.rejects(sends[0](), /Instagram API 400/);
  await assert.rejects(sends[0](), /Instagram API 400/);
  assert.equal(sent.length, 3);
  assert.deepEqual([pause, strikes, calls.count], [null, 0, 0]);
});

// ─── Meta error categories in Sentry ─────────────────────────────────────
test("(#4), (#10), (#80004): distinct Sentry categories, with error_code, call_count_at_time, estimated_time_to_regain_access", async () => {
  const usageHeaders = {
    "x-app-usage": '{"call_count":97,"total_time":40,"total_cputime":35}',
    "x-business-use-case-usage": '{"178":[{"type":"instagram","call_count":88,"total_time":5,"total_cputime":5,"estimated_time_to_regain_access":14}]}',
  };
  for (const [code, status] of [[4, 400], [10, 403], [80004, 400], [100, 400]]) {
    pause = null;
    respond = () => Response.json({ error: { message: `error ${code}`, type: "OAuthException", code } }, { status, headers: usageHeaders });
    await assert.rejects(sends[0]());
  }
  assert.deepEqual(
    captured.map((x) => [x.c.tags.meta_error_category, x.c.tags.error_code, x.c.tags.call_count_at_time, x.c.tags.estimated_time_to_regain_access]),
    [
      ["rate_limit_app", "4", "97", "14"],
      ["permission_denied", "10", "97", "14"],
      ["rate_limit_business_use_case", "80004", "97", "14"],
      ["other", "100", "97", "14"],
    ],
  );
  const fingerprints = captured.map((x) => (x.c as unknown as { fingerprint: string[] }).fingerprint);
  assert.deepEqual(fingerprints.slice(0, 3), [["meta", "rate_limit_app"], ["meta", "permission_denied"], ["meta", "rate_limit_business_use_case"]]);
  assert.equal(fingerprints[3][0], "meta");
  assert.equal(fingerprints[3].length, 5, "other errors keep the status/endpoint/code grouping");
  assert.deepEqual(
    [captured[0].c.contexts.meta.app_call_count, captured[0].c.contexts.meta.buc_call_count, captured[0].c.contexts.meta.call_count_at_time],
    [97, 88, 97],
  );
});

test("each Meta error lands in its category's recent list, without user ids or token", async () => {
  respond = (_p, _n, url) => Response.json({ error: { message: `limit for ${url}`, type: "OAuthException", code: 4, fbtrace_id: "Z" } }, { status: 400 });
  await assert.rejects(ig.sendDM("ig", "17841400000098765", "x"));
  respondRead = () => Response.json({ error: { message: "nope", code: 10 } }, { status: 403 });
  await assert.rejects(ig.followsMe("17841400000012345"));
  assert.deepEqual(recentErrors.map(([c, e]) => [c, e.kind, e.code, e.endpoint]), [
    ["rate_limit_app", "send", 4, "/me/messages"],
    ["permission_denied", "read", 10, "/{id}"],
  ]);
  const stored = JSON.stringify(recentErrors);
  assert.ok(!stored.includes("98765") && !stored.includes("12345"), "no user ids");
  assert.match(stored, /access_token=\*\*\*MASKED\*\*\*/);
});

test("no usage headers on the error: tags say unknown", async () => {
  respond = () => Response.json({ error: { message: "x", code: 10 } }, { status: 403 });
  await assert.rejects(sends[0]());
  assert.deepEqual([captured[0].c.tags.call_count_at_time, captured[0].c.tags.estimated_time_to_regain_access], ["unknown", "unknown"]);
});
