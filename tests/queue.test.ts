// lib/queue.ts and the jobs route, with QStash publishing and Redis mocked; signatures use the real Receiver.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { Receiver } from "@upstash/qstash";

const published: Record<string, unknown>[] = [];
const saved: Record<string, unknown> = {};
const ran: string[] = [];
let publishFails = false;
mock.module("@upstash/qstash", {
  namedExports: {
    Receiver,
    Client: class {
      async publishJSON(m: Record<string, unknown>) {
        if (publishFails) throw new Error("down");
        published.push(m);
      }
    },
  },
});
mock.module("../lib/store.ts", {
  namedExports: {
    saveJob: async (id: string, j: unknown) => void (saved[id] = j),
    deleteJob: async (id: string) => void delete saved[id],
  },
});
mock.module("../lib/bot.ts", { namedExports: { runJob: async (id: string) => void ran.push(id) } });

Object.assign(process.env, { QSTASH_TOKEN: "t", QSTASH_CURRENT_SIGNING_KEY: "cur", QSTASH_NEXT_SIGNING_KEY: "next", APP_URL: "https://app.test/" });
const { enqueue } = await import("../lib/queue.ts");
const { POST } = await import("../app/api/jobs/send/route.ts");
const job = { type: "comment" as const, key: "111", commentId: "c1", mediaId: "111", from: "u1", username: "amy" };

test("enqueue stores the job and sends only its id to QStash", async () => {
  await enqueue(job, 1_700_000_000_500);
  const [id] = Object.keys(saved);
  assert.deepEqual(saved[id], job);
  assert.deepEqual(published, [{ url: "https://app.test/api/jobs/send", body: { id }, notBefore: 1_700_000_001, retries: 2 }]);
});

test("enqueue: a publish failure leaves no job behind; a missing token throws", async () => {
  const before = Object.keys(saved).length;
  publishFails = true;
  await assert.rejects(enqueue(job, 0), /down/);
  publishFails = false;
  delete process.env.QSTASH_TOKEN;
  await assert.rejects(enqueue(job, 0), /QSTASH_TOKEN/);
  process.env.QSTASH_TOKEN = "t";
  assert.equal(Object.keys(saved).length, before);
});

const b64 = (x: string | Buffer) => Buffer.from(x).toString("base64url");
function sign(body: string, key: string, sub = "https://app.test/api/jobs/send") {
  const now = Math.floor(Date.now() / 1000);
  const head = b64(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const claims = b64(JSON.stringify({ iss: "Upstash", sub, exp: now + 300, nbf: now - 10, iat: now, jti: "j", body: createHash("sha256").update(body).digest("base64url") }));
  return `${head}.${claims}.${createHmac("sha256", key).update(`${head}.${claims}`).digest("base64url")}`;
}
const post = (body: string, sig?: string) =>
  POST(new Request("http://internal/api/jobs/send", { method: "POST", body, headers: sig ? { "upstash-signature": sig } : {} }));

test("jobs route runs a job signed by QStash and refuses anything else", async () => {
  const body = JSON.stringify({ id: "abc" });
  assert.equal((await post(body)).status, 401);
  assert.equal((await post(body, sign(body, "wrong"))).status, 401);
  assert.equal((await post(body, sign("{}", "cur"))).status, 401);
  assert.equal((await post(body, sign(body, "cur", "https://other.test/"))).status, 401);
  assert.deepEqual(ran, []);
  assert.equal((await post(body, sign(body, "cur"))).status, 200);
  assert.equal((await post(body, sign(body, "next"))).status, 200);
  assert.deepEqual(ran, ["abc", "abc"]);
});
