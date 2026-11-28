import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { change, cleanVariants, daily, firstDm, matchesKeyword, migrateRule, pickVariant, summarize, readSigned, signValue, variantId, variantStats, verifySignature } from "../lib/util.ts";

test("keywords", () => {
  assert.ok(matchesKeyword("anything", ""));
  assert.ok(matchesKeyword("Send me the LINK please", "link, repo"));
  assert.ok(matchesKeyword("repo!", "link, repo"));
  assert.ok(!matchesKeyword("linkedin", "link"));
  assert.ok(matchesKeyword("please send code now", "send code"));
  assert.ok(!matchesKeyword("nice video", "link"));
  // Hyphenated keywords used to never match (the comment was split on "-", the keyword was not).
  assert.ok(matchesKeyword("TEST-LCL", "TEST-LCL"));
  assert.ok(matchesKeyword("Super ! test-lcl 🙏", "TEST-LCL"));
  assert.ok(matchesKeyword("test lcl", "TEST-LCL"));
  assert.ok(matchesKeyword("TEST-LCL", "lien, TEST-LCL"));
  assert.ok(!matchesKeyword("TEST", "TEST-LCL"));
  assert.ok(!matchesKeyword("lcl test", "TEST-LCL"));
  assert.ok(matchesKeyword("Le PRIX stp", "prix"));
  assert.ok(matchesKeyword("c'est quoi le modèle", "modele"));
  assert.ok(matchesKeyword("je veux 🔥", "🔥"));
});

test("webhook signature", () => {
  const body = '{"object":"instagram"}';
  const sig = "sha256=" + createHmac("sha256", "s2").update(body).digest("hex");
  assert.ok(verifySignature(body, sig, [undefined, "s1", "s2"]));
  assert.ok(!verifySignature(body + " ", sig, ["s2"]));
  assert.ok(!verifySignature(body, null, ["s2"]));
  assert.ok(!verifySignature(body, sig, [undefined]));
});

test("signed session", () => {
  const v = signValue("12345", "secret");
  assert.equal(readSigned(v, "secret"), "12345");
  assert.equal(readSigned(v, "other"), null);
  assert.equal(readSigned("12345.deadbeef", "secret"), null);
  assert.equal(readSigned(undefined, "secret"), null);
});

test("first DM", () => {
  const rule = { linkMessage: "https://x.dev", followGate: false };
  assert.deepEqual(firstDm(rule, "Hey {username}!", "sam"), { text: "Hey sam!\n\nhttps://x.dev", withButton: false });
  assert.deepEqual(firstDm({ ...rule, followGate: true }, "Hey {username}!", "sam"), { text: "Hey sam!", withButton: true });
  assert.equal(firstDm(rule, "", "sam").text, "https://x.dev");
});

test("summarize", () => {
  const s = summarize([
    { at: 1, igsid: "a", username: "amy", text: "link pls", status: "button_sent" },
    { at: 2, igsid: "a", status: "follow_asked" },
    { at: 3, igsid: "a", status: "link_sent" },
    { at: 4, igsid: "b", username: "bob", text: "nice", status: "no_match" },
    { at: 5, igsid: "a", username: "amy", text: "thanks", status: "no_match" },
  ]);
  assert.equal(s.comments, 3);
  assert.equal(s.dmsSent, 3);
  assert.equal(s.linksDelivered, 1);
  assert.deepEqual(s.rows.map((r) => [r.username, r.status, r.text]), [["amy", "link_sent", "thanks"], ["bob", "no_match", "nice"]]);
});

test("daily + change", () => {
  const DAY = 86_400_000;
  const now = 10 * DAY + 5;
  const d = daily(
    [
      { at: 10 * DAY + 1, igsid: "a", text: "x", status: "link_sent" },
      { at: 9 * DAY, igsid: "b", status: "follow_asked" },
      { at: 1 * DAY, igsid: "c", text: "old", status: "no_match" },
    ],
    3,
    now,
  );
  assert.deepEqual(d.map((x) => [x.comments, x.dms]), [[0, 0], [0, 1], [1, 1]]);
  assert.equal(change(15, 10), 50);
  assert.equal(change(5, 0), null);
});

test("pickVariant is uniform over non-empty variants", () => {
  assert.equal(pickVariant(["a", "  ", " b ", "c"], () => 0.5), "b");
  assert.equal(pickVariant(["a", "b", "c"], () => 0.999), "c");
  assert.equal(pickVariant(["", "  "], () => 0), null);
  const seen = new Map<string, number>();
  for (let i = 0; i < 30000; i++) {
    const v = pickVariant(["a", "b", "c"])!;
    seen.set(v, (seen.get(v) ?? 0) + 1);
  }
  for (const n of seen.values()) assert.ok(Math.abs(n - 10000) < 600, `count ${n} too far from 10000`);
});

test("cleanVariants", () => {
  assert.deepEqual(cleanVariants([" a ", "", "  ", "bcdef"], 3), ["a", "bcd"]);
  assert.equal(cleanVariants(Array(15).fill("x"), 5).length, 10);
});

test("migrateRule", () => {
  const old = { enabled: true, replyText: " Hi ", publicReply: "one\n\n two " };
  assert.deepEqual(migrateRule(old, ["d"]), { rule: { enabled: true, dmMessages: ["Hi"], publicReplies: ["one", "two"] }, migrated: true });
  assert.deepEqual(migrateRule({ replyText: "Hi" }, ["d"]).rule, { dmMessages: ["Hi"], publicReplies: ["d"] });
  assert.deepEqual(migrateRule({ replyText: "Hi", publicReply: "" }, ["d"]).rule.publicReplies, []);
  const fresh = { dmMessages: ["x"], publicReplies: [] };
  assert.deepEqual(migrateRule(fresh, ["d"]), { rule: fresh, migrated: false });
});

test("variantStats", () => {
  const [a, b] = ["Hello", "Hi"];
  const s = variantStats(
    [a, b],
    [
      { at: 1, igsid: "p1", text: "x", status: "button_sent", dmVariant: variantId(a) },
      { at: 2, igsid: "p1", status: "link_sent" },
      { at: 3, igsid: "p2", text: "x", status: "button_sent", dmVariant: variantId(a) },
      { at: 4, igsid: "p3", text: "x", status: "button_sent", dmVariant: variantId(b) },
      { at: 5, igsid: "p4", text: "x", status: "button_sent", dmVariant: variantId("removed") },
    ],
    "dm",
  );
  assert.deepEqual(s.rows.map((r) => [r.text, r.sent, r.share, r.linked]), [["Hello", 2, 50, 1], ["Hi", 1, 25, 0]]);
  assert.equal(s.other, 1);
  assert.equal(s.total, 4);
});
