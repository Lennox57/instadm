// End-to-end webhook flows of lib/bot.ts with Meta (lib/ig.ts), Redis (lib/store.ts) and media lookups mocked.
// Run by `npm test` (needs --experimental-test-module-mocks and the tests/resolve-ts.mjs hook).
import { test, mock, beforeEach } from "node:test";
import assert from "node:assert/strict";

type Call = [name: string, ...args: unknown[]];
const calls: Call[] = [];
let rules: Record<string, Record<string, unknown>> = {};
let events: Record<string, { status: string; mediaId?: string }[]> = {};
let pending: Record<string, string> = {};
let bound: Record<string, string> = {};
let seen = new Set<string>();
let media: Record<string, { timestamp: string; media_type: string }> = {};
let buttonRefused = false;
let linkButtonRefused: false | 400 | 403 = false; // how Meta refuses the URL button
let follows = true;
let quickDmRefused = false; // a DM with quick replies (follow first) refused with a 400
const sentryEvents: { message: string; extra?: Record<string, unknown> }[] = [];
let jobs: Record<string, object> = {};
let scheduled: { id: string; dueAt: number }[] = [];
let queueDown = false;
let kill = false;
let paused: { until: number; reason: string } | null = null; // rate-limit pause (lib/guard.ts)
let pauseOnSend = 0; // > 0: the private reply throws SendPaused until this time (a pause that started meanwhile)

class UrlButtonRejected extends Error {
  readonly meta: { status: number; message: string; body: unknown; request?: { traceId?: string } };
  constructor(meta: UrlButtonRejected["meta"]) {
    super(`URL button rejected by Meta: ${meta.message}`);
    this.meta = meta;
  }
}
mock.module("../lib/alerts.ts", {
  namedExports: { alert: async (_level: string, message: string, extra?: Record<string, unknown>) => void sentryEvents.push({ message, extra }) },
});

const record = (name: string) => async (...args: unknown[]) => void calls.push([name, ...args]);

mock.module("../lib/ig.ts", {
  namedExports: {
    sendPrivateReply: async (_igId: string, commentId: string, text: string, button: { title: string; payload: string }, fallback: string) => {
      if (pauseOnSend) throw new SendPaused(pauseOnSend);
      if (buttonRefused) {
        calls.push(["privateText", commentId, fallback]);
        return "text";
      }
      calls.push(["privateReply", commentId, text, button]);
      return "button";
    },
    sendDM: async (_igId: string, to: string, text: string, quick?: unknown[]) => {
      if (quick && quickDmRefused) throw Object.assign(new Error("Instagram API 400: quick reply refused"), { status: 400 });
      calls.push(["dm", to, text, quick]);
    },
    // Same shape as lib/ig.ts: a 400 on the URL button comes back as UrlButtonRejected, anything else as is.
    sendLinkButton: async (to: string, text: string, title: string, url: string) => {
      if (linkButtonRefused === 400)
        throw new UrlButtonRejected({ status: 400, message: "Instagram API 400", body: { code: 100, error_subcode: 2018278, message: "Invalid URL", fbtrace_id: "Tr4ce" } });
      if (linkButtonRefused === 403) throw Object.assign(new Error("Instagram API 403: forbidden"), { status: 403 });
      calls.push(["linkButton", to, text, title, url]);
    },
    UrlButtonRejected,
    replyToComment: record("publicReply"),
    followsMe: async () => follows,
  },
});
const rule = (over: object = {}) => ({
  enabled: true,
  keywords: "TEST-LCL",
  dmMessages: ["Hello {username}, tu veux le lien ?"],
  linkMessage: "Voilà : https://lecadranlibre.com",
  followGate: false,
  followText: "Abonne-toi",
  publicReplies: [],
  ...over,
});
mock.module("../lib/store.ts", {
  namedExports: {
    getAccount: async () => ({ igId: "17841475529640405", username: "lecadranlibre" }),
    getRule: async (k: string) => rules[k] ?? null,
    getRules: async () => rules,
    logEvent: async (k: string, e: { status: string }) => void (events[k] ??= []).push(e),
    firstTime: async (id: string) => (seen.has(id) ? false : (seen.add(id), true)),
    takeJob: async (id: string) => {
      const job = jobs[id] ?? null;
      delete jobs[id];
      return job;
    },
    setPending: async (igsid: string, k: string) => void (pending[igsid] = k),
    getPending: async (igsid: string) => pending[igsid] ?? null,
    clearPending: async (igsid: string) => void delete pending[igsid],
    bindNextRule: async (key: string, mediaId: string) => {
      bound[key] ??= mediaId; // SET NX
      if (rules[key]) rules[key] = { ...rules[key], boundMediaId: bound[key] };
      return bound[key];
    },
  },
});
mock.module("../lib/media.ts", { namedExports: { mediaInfo: async (id: string) => media[id] ?? null } });

class SendBlocked extends Error {}
class SendPaused extends SendBlocked {
  readonly until: number;
  constructor(until: number) {
    super("Sending paused");
    this.until = until;
  }
}
mock.module("../lib/guard.ts", {
  namedExports: {
    killed: async () => process.env.SIMPLECHAT_HARDENED === "1" && kill,
    pausedUntil: async () => (process.env.SIMPLECHAT_HARDENED === "1" ? paused : null),
    SendBlocked,
    SendPaused,
  },
});
mock.module("../lib/queue.ts", {
  namedExports: {
    enqueue: async (job: object, dueAt: number) => {
      if (queueDown) throw new Error("QStash down");
      const id = `job${scheduled.length}`;
      jobs[id] = job;
      scheduled.push({ id, dueAt });
    },
  },
});

process.env.IG_ACCESS_TOKEN = "test";
const { handleWebhook, runJob } = await import("../lib/bot.ts");

const comment = (mediaId: string, text: string, id = `c${Math.random()}`, from = "user1") =>
  handleWebhook({ object: "instagram", entry: [{ id: "17841475529640405", changes: [{ field: "comments", value: { id, text, from: { id: from, username: "amy" }, media: { id: mediaId } } }] }] });
const tap = (payload: string, from = "user1") =>
  handleWebhook({ object: "instagram", entry: [{ id: "17841475529640405", messaging: [{ sender: { id: from }, message: { mid: `m${Math.random()}`, text: "Envoie-moi le lien 🔗", quick_reply: { payload } } }] }] });

const RULE_CREATED = Date.parse("2026-11-29T10:00:00Z");
beforeEach(() => {
  calls.length = 0;
  rules = {};
  events = {};
  pending = {};
  bound = {};
  seen = new Set();
  media = {};
  buttonRefused = false;
  linkButtonRefused = false;
  quickDmRefused = false;
  follows = true;
  sentryEvents.length = 0;
  jobs = {};
  scheduled = [];
  queueDown = false;
  kill = false;
  paused = null;
  pauseOnSend = 0;
  delete process.env.SIMPLECHAT_HARDENED;
});

test("comment -> greeting + opt-in button only; no tap -> no second DM", async () => {
  rules["111"] = rule();
  await comment("111", "TEST-LCL");
  assert.equal(calls.length, 1);
  const [name, , text, button] = calls[0] as [string, string, string, { title: string; payload: string }];
  assert.equal(name, "privateReply");
  assert.equal(text, "Hello amy, tu veux le lien ?");
  assert.ok(!text.includes("https://"), "the link must not be in the first DM");
  assert.deepEqual(button, { content_type: "text", title: "Envoie-moi le lien 🔗", payload: "GET:111" });
  assert.deepEqual(events["111"].map((e) => e.status), ["button_sent"]);
  assert.equal(pending.user1, "111");
});

test("tap -> link in a second DM", async () => {
  rules["111"] = rule();
  await comment("111", "TEST-LCL");
  await tap("GET:111");
  assert.deepEqual(calls[1], ["dm", "user1", "Voilà : https://lecadranlibre.com", undefined]);
  assert.deepEqual(events["111"].map((e) => e.status), ["button_sent", "link_sent"]);
  assert.equal(pending.user1, undefined);
});

test("button refused by Instagram -> text asking for a reply; a reply then gets the link", async () => {
  rules["111"] = rule();
  buttonRefused = true;
  await comment("111", "TEST-LCL");
  assert.equal(calls[0][0], "privateText");
  assert.match(calls[0][2] as string, /Réponds à ce message/);
  assert.ok(!(calls[0][2] as string).includes("https://"));
  await handleWebhook({ object: "instagram", entry: [{ id: "x", messaging: [{ sender: { id: "user1" }, message: { mid: "m-reply", text: "ok" } }] }] });
  assert.deepEqual(calls[1], ["dm", "user1", "Voilà : https://lecadranlibre.com", undefined]);
});

test("no keyword -> recorded, no DM", async () => {
  rules["111"] = rule();
  await comment("111", "bravo");
  assert.equal(calls.length, 0);
  assert.deepEqual(events["111"].map((e) => e.status), ["no_match"]);
});

test("future-reels rule covers a new reel, not an older one", async () => {
  rules.gaaaaaaaa = rule({ scope: "future", createdAt: RULE_CREATED });
  media.new1 = { timestamp: "2026-11-30T09:00:00+0000", media_type: "VIDEO" };
  media.old1 = { timestamp: "2026-11-01T09:00:00+0000", media_type: "VIDEO" };
  await comment("new1", "TEST-LCL");
  assert.equal(calls[0][0], "privateReply");
  assert.equal((calls[0][3] as { payload: string }).payload, "GET:gaaaaaaaa");
  assert.deepEqual(events.gaaaaaaaa.map((e) => [e.status, e.mediaId]), [["button_sent", "new1"]]);
  await tap("GET:gaaaaaaaa");
  assert.equal(calls[1][2], "Voilà : https://lecadranlibre.com");

  calls.length = 0;
  await comment("old1", "TEST-LCL", undefined, "user2");
  assert.equal(calls.length, 0, "a reel older than the rule is not covered");
});

test("all-reels rule covers an old reel; a reel's own rule wins over it", async () => {
  rules.gaaaaaaaa = rule({ scope: "all", createdAt: RULE_CREATED, linkMessage: "global" });
  rules["111"] = rule({ keywords: "AUTRE", linkMessage: "specific" });
  media.old1 = { timestamp: "2026-11-01T09:00:00+0000", media_type: "VIDEO" };
  await comment("old1", "TEST-LCL");
  assert.equal((calls[0][3] as { payload: string }).payload, "GET:gaaaaaaaa");

  calls.length = 0;
  await comment("111", "TEST-LCL", undefined, "user2"); // matches the global rule's keyword, not the reel's own
  assert.equal(calls.length, 0);
  assert.deepEqual(events["111"].map((e) => e.status), ["no_match"]);
  assert.equal(events.gaaaaaaaa.length, 1);
});

test("several global rules: first keyword match wins", async () => {
  rules.gaaaaaaaa = rule({ scope: "all", createdAt: RULE_CREATED, keywords: "MONTRE" });
  rules.gbbbbbbbb = rule({ scope: "all", createdAt: RULE_CREATED + 1, keywords: "PRIX" });
  media.r1 = { timestamp: "2026-11-30T09:00:00+0000", media_type: "VIDEO" };
  await comment("r1", "le prix ?");
  assert.equal((calls[0][3] as { payload: string }).payload, "GET:gbbbbbbbb");
});

test("unknown or forged button payload is ignored", async () => {
  await tap("GET:events:111");
  await tap("GET:999");
  assert.equal(calls.length, 0);
});

test("link button: tap -> 2nd DM with an open-website button", async () => {
  rules["111"] = rule({ linkMessage: "Ton quiz est prêt 👇", linkUrl: "https://lecadranlibre.com/quiz", linkButtonText: "Faire le quiz" });
  await comment("111", "TEST-LCL");
  await tap("GET:111");
  assert.deepEqual(calls[1], ["linkButton", "user1", "Ton quiz est prêt 👇", "Faire le quiz", "https://lecadranlibre.com/quiz"]);
  assert.deepEqual(sentryEvents, []);
});

test("URL button refused with a 400 -> one text fallback with the link in clear, sendLink_url_button_rejected in Sentry", async () => {
  rules["111"] = rule({ linkMessage: "Ton quiz est prêt 👇", linkUrl: "https://lecadranlibre.com/quiz", linkButtonText: "Faire le quiz" });
  linkButtonRefused = 400;
  await comment("111", "TEST-LCL");
  await tap("GET:111");
  assert.deepEqual(calls.slice(1), [["dm", "user1", "Ton quiz est prêt 👇\n\nhttps://lecadranlibre.com/quiz", undefined]]);
  assert.deepEqual(events["111"].map((e) => e.status), ["button_sent", "link_sent"]);
  assert.equal(pending.user1, undefined);
  assert.deepEqual(sentryEvents, [
    { message: "sendLink_url_button_rejected", extra: { status: 400, meta_error_code: 100, meta_error_subcode: 2018278, meta_error_message: "Invalid URL", trace_id: "Tr4ce" } },
  ]);
});

test("URL button refused with a 403 -> no text fallback, link stays pending", async () => {
  rules["111"] = rule({ linkMessage: "Ton quiz est prêt 👇", linkUrl: "https://lecadranlibre.com/quiz" });
  linkButtonRefused = 403;
  await comment("111", "TEST-LCL");
  await tap("GET:111");
  assert.equal(calls.length, 1, "only the first DM");
  assert.equal(pending.user1, "111");
  assert.deepEqual(events["111"].map((e) => e.status), ["button_sent"]);
  assert.deepEqual(sentryEvents, []);
});

test("quick reply refused with a 400 (follow-first DM) -> no URL-button text fallback", async () => {
  rules["111"] = rule({ followGate: true, linkUrl: "https://lecadranlibre.com/quiz" });
  quickDmRefused = true;
  follows = false;
  await comment("111", "TEST-LCL");
  await tap("GET:111");
  assert.equal(calls.length, 1, "neither the link nor its text version went out");
  assert.equal(pending.user1, "111");
  assert.deepEqual(sentryEvents, []);
});

test("next-reel rule: attaches to the first new reel commented, then ignores the reels after it", async () => {
  rules.gaaaaaaaa = rule({ scope: "next", createdAt: RULE_CREATED });
  media.old1 = { timestamp: "2026-11-28T09:00:00+0000", media_type: "VIDEO" };
  media.new1 = { timestamp: "2026-11-30T09:00:00+0000", media_type: "VIDEO" };
  media.new2 = { timestamp: "2026-12-03T09:00:00+0000", media_type: "VIDEO" };

  await comment("old1", "TEST-LCL");
  assert.equal(calls.length, 0, "a reel published before the rule is not the next one");

  await comment("new1", "TEST-LCL");
  assert.equal((calls[0][3] as { payload: string }).payload, "GET:gaaaaaaaa");
  assert.equal(rules.gaaaaaaaa.boundMediaId, "new1");
  await tap("GET:gaaaaaaaa");
  assert.equal(calls[1][2], "Voilà : https://lecadranlibre.com");

  calls.length = 0;
  await comment("new1", "TEST-LCL", undefined, "user2");
  assert.equal(calls.length, 1, "still covers its reel");
  calls.length = 0;
  await comment("new2", "TEST-LCL", undefined, "user3");
  assert.equal(calls.length, 0, "the reel after the next one is not covered");
});

test("next-reel rule: if another reel already won the attachment, the comment falls back to other rules", async () => {
  rules.gaaaaaaaa = rule({ scope: "next", createdAt: RULE_CREATED, linkMessage: "next" });
  rules.gbbbbbbbb = rule({ scope: "all", createdAt: RULE_CREATED, linkMessage: "all" });
  bound.gaaaaaaaa = "new1"; // attached by a concurrent comment, not yet visible in the rule we read
  media.new2 = { timestamp: "2026-12-03T09:00:00+0000", media_type: "VIDEO" };
  await comment("new2", "TEST-LCL");
  assert.equal((calls[0][3] as { payload: string }).payload, "GET:gbbbbbbbb");
});

test("custom opt-in button text under the first DM; the tap still sends the link", async () => {
  rules["111"] = rule({ optInButtonText: "Oui je le veux 🙌" });
  await comment("111", "TEST-LCL");
  assert.deepEqual(calls[0][3], { content_type: "text", title: "Oui je le veux 🙌", payload: "GET:111" });
  await tap("GET:111");
  assert.equal(calls[1][2], "Voilà : https://lecadranlibre.com");
});

// ─── SIMPLECHAT_HARDENED=1 ───────────────────────────────────────────────
const NOON = Date.parse("2026-12-01T11:00:00Z"); // 12:00 in Paris
const harden = (t: { mock: typeof mock }, now = NOON) => {
  process.env.SIMPLECHAT_HARDENED = "1";
  t.mock.timers.enable({ apis: ["Date"], now });
};

test("flag off: the DM goes out at once, nothing is scheduled", async () => {
  rules["111"] = rule();
  await comment("111", "TEST-LCL");
  assert.equal(calls.length, 1);
  assert.equal(scheduled.length, 0);
});

test("hardened: the private reply waits 3-10 s, then goes out once", async (t) => {
  harden(t);
  rules["111"] = rule({ publicReplies: ["Regarde tes DM"] });
  await comment("111", "TEST-LCL", "c1");
  assert.equal(calls.length, 0);
  assert.ok(scheduled[0].dueAt >= NOON + 3_000 && scheduled[0].dueAt <= NOON + 10_000);
  await runJob("job0");
  assert.deepEqual(calls.map((c) => [c[0], c[1]]), [["privateReply", "c1"], ["publicReply", "c1"]]);
  assert.deepEqual(events["111"].map((e) => [e.status, "text" in e]), [["queued", true], ["button_sent", false]], "the comment counts once");
  await runJob("job0");
  assert.equal(calls.length, 2, "a redelivered job sends nothing");
});

test("hardened: a rule paused or deleted during the delay sends nothing", async (t) => {
  harden(t);
  rules["111"] = rule();
  await comment("111", "TEST-LCL");
  rules["111"].enabled = false;
  await runJob("job0");
  await comment("111", "TEST-LCL", undefined, "user2"); // paused: recorded, not queued
  rules["111"].enabled = true;
  await comment("111", "TEST-LCL", undefined, "user3");
  delete rules["111"];
  await runJob("job1");
  assert.equal(calls.length, 0);
  assert.deepEqual(events["111"].map((e) => e.status), ["queued", "skipped", "paused", "queued"]);
});

test("hardened: scheduling failure is recorded as failed, not sent without delay", async (t) => {
  harden(t);
  queueDown = true;
  rules["111"] = rule();
  await comment("111", "TEST-LCL");
  assert.equal(calls.length, 0);
  assert.deepEqual(events["111"].map((e) => e.status), ["failed"]);
});

test("hardened: no fixed DM cap any more: 60 comments in an hour all get their private reply", async (t) => {
  harden(t);
  rules["111"] = rule();
  for (let i = 0; i < 60; i++) await comment("111", "TEST-LCL", `c${i}`, `user${i}`);
  for (const { id } of [...scheduled]) await runJob(id);
  assert.equal(calls.filter((c) => c[0] === "privateReply").length, 60);
});

test("hardened: a job due during a rate-limit pause waits for its end (plus the jitter), then goes out", async (t) => {
  harden(t);
  const warn = t.mock.method(console, "warn", () => {});
  rules["111"] = rule();
  await comment("111", "TEST-LCL");
  paused = { until: NOON + 5 * 60_000, reason: "x-app-usage call_count 93% > 90%" };
  await runJob("job0");
  assert.equal(calls.length, 0);
  assert.ok(scheduled[1].dueAt >= paused.until + 3_000 && scheduled[1].dueAt <= paused.until + 10_000);
  assert.match(String(warn.mock.calls[0].arguments[0]), /postponed.*x-app-usage/);
  t.mock.timers.setTime(scheduled[1].dueAt);
  paused = null;
  await runJob("job1");
  assert.equal(calls[0][0], "privateReply");
  assert.deepEqual(events["111"].map((e) => e.status), ["queued", "button_sent"]);
});

test("hardened: a pause that starts during the send re-queues the reply instead of dropping it", async (t) => {
  harden(t);
  t.mock.method(console, "warn", () => {});
  rules["111"] = rule({ publicReplies: ["Regarde tes DM"] });
  await comment("111", "TEST-LCL", "c1");
  pauseOnSend = NOON + 2 * 60_000;
  await runJob("job0");
  assert.equal(calls.length, 0, "no public reply either");
  assert.ok(scheduled[1].dueAt >= pauseOnSend + 3_000 && scheduled[1].dueAt <= pauseOnSend + 10_000);
  assert.deepEqual(events["111"].map((e) => e.status), ["queued", "queued"]);
  pauseOnSend = 0;
  await runJob("job1");
  assert.deepEqual(calls.map((c) => c[0]), ["privateReply", "publicReply"]);
});

test("hardened: taps during a pause get one answer when it ends", async (t) => {
  harden(t);
  t.mock.method(console, "warn", () => {});
  rules["111"] = rule();
  paused = { until: NOON + 8 * 60_000, reason: "Meta error #4" };
  await tap("GET:111");
  await tap("GET:111");
  assert.equal(calls.length, 0);
  assert.equal(scheduled.length, 1);
  assert.ok(scheduled[0].dueAt >= paused.until + 3_000 && scheduled[0].dueAt <= paused.until + 10_000);
  paused = null;
  t.mock.timers.setTime(scheduled[0].dueAt);
  await runJob("job0");
  assert.deepEqual(calls.map((c) => c[0]), ["dm"]);
});

test("flag off: pauses are ignored", async () => {
  paused = { until: Date.now() + 60_000, reason: "x" };
  rules["111"] = rule();
  await comment("111", "TEST-LCL");
  await tap("GET:111");
  assert.equal(calls.length, 2);
});

const NIGHT = Date.parse("2026-12-01T02:00:00Z"); // 03:00 in Paris
const MORNING = Date.parse("2026-12-01T06:01:00Z"); // 07:01 in Paris
const inMorningWindow = (t: number) => t >= MORNING + 3_000 && t <= MORNING + 10_000;

test("hardened: a night comment is stored and sent after 07:01", async (t) => {
  harden(t, NIGHT);
  rules["111"] = rule();
  await comment("111", "TEST-LCL");
  assert.equal(calls.length, 0);
  assert.ok(inMorningWindow(scheduled[0].dueAt));
  t.mock.timers.setTime(scheduled[0].dueAt);
  await runJob("job0");
  assert.equal(calls[0][0], "privateReply");
});

test("hardened: a job called back during the night waits for the morning", async (t) => {
  harden(t, NIGHT - 2 * 3_600_000);
  rules["111"] = rule();
  await comment("111", "TEST-LCL");
  t.mock.timers.setTime(NIGHT);
  await runJob("job0");
  assert.equal(calls.length, 0);
  assert.ok(inMorningWindow(scheduled[1].dueAt));
  t.mock.timers.setTime(scheduled[1].dueAt);
  await runJob("job1");
  assert.equal(calls[0][0], "privateReply");
});

test("hardened: taps at night get one link in the morning; by day the link is immediate", async (t) => {
  harden(t, NIGHT);
  rules["111"] = rule();
  await tap("GET:111");
  await tap("GET:111");
  assert.equal(calls.length, 0);
  assert.equal(scheduled.length, 1);
  assert.ok(inMorningWindow(scheduled[0].dueAt));
  t.mock.timers.setTime(scheduled[0].dueAt);
  await runJob("job0");
  assert.deepEqual(calls.map((c) => c[0]), ["dm"]);
  assert.deepEqual(events["111"].map((e) => e.status), ["link_sent"]);
  await tap("GET:111", "user2");
  assert.equal(calls.length, 2);
});

test("hardened: the first DM is drawn from the rule's message and the shared variants", async (t) => {
  harden(t);
  rules["111"] = rule();
  const texts = new Set<string>();
  let r = 0;
  t.mock.method(Math, "random", () => r);
  for (r of [0, 0.25, 0.45, 0.65, 0.85]) {
    await comment("111", "TEST-LCL", `c-${r}`);
    await runJob(scheduled.at(-1)!.id);
    texts.add(calls.at(-1)![2] as string);
  }
  assert.equal(texts.size, 5);
  assert.ok(texts.has("Hello amy, tu veux le lien ?"));
});

test("hardened: kill switch -> no scheduling, no queued send, no link", async (t) => {
  harden(t);
  rules["111"] = rule({ publicReplies: ["Regarde tes DM"] });
  await comment("111", "TEST-LCL"); // queued before the switch
  kill = true;
  await runJob("job0");
  await comment("111", "TEST-LCL", undefined, "user2");
  pending.user3 = "111";
  await tap("GET:111", "user3");
  assert.equal(calls.length, 0);
  assert.equal(scheduled.length, 1);
  assert.deepEqual(events["111"].map((e) => e.status), ["queued", "skipped", "skipped"]);
  kill = false;
  await tap("GET:111", "user3");
  assert.equal(calls.length, 1, "they can tap again");
});
