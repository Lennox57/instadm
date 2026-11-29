import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { change, freshCount, cleanVariants, charCount, daily, firstDmText, isHttpUrl, linkAsText, isRuleKey, pickGlobalRule, matchesKeyword, migrateRule, pickVariant, summarize, readSigned, signValue, variantId, variantStats, verifySignature } from "../lib/util.ts";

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

test("first DM is the greeting only, never the link", () => {
  assert.equal(firstDmText(" Hey {username}! ", "sam"), "Hey sam!");
  assert.equal(firstDmText("x".repeat(1200), "sam").length, 1000);
});

test("rule keys", () => {
  assert.ok(isRuleKey("18091636220500926"));
  assert.ok(isRuleKey("g1a2b3c4d"));
  assert.ok(!isRuleKey("g12"));
  assert.ok(!isRuleKey("events:1"));
  assert.ok(!isRuleKey(""));
});

test("global rules: scope, date, priority", () => {
  const created = Date.parse("2026-11-29T10:00:00Z");
  const rule = (over: object) => ({ enabled: true, keywords: "", scope: "future" as const, createdAt: created, ...over });
  const reel = (iso: string, media_type = "VIDEO", id = "m1") => ({ id, timestamp: iso.replace("Z", "+0000"), media_type });
  const after = reel("2026-11-29T11:00:00Z");
  const before = reel("2026-11-28T11:00:00Z");

  // "future" only covers reels published at or after the rule's creation; "all" covers every reel.
  assert.equal(pickGlobalRule([["gaaaaaaaa", rule({})]], after, "hi")?.[0], "gaaaaaaaa");
  assert.equal(pickGlobalRule([["gaaaaaaaa", rule({})]], before, "hi"), null);
  assert.equal(pickGlobalRule([["gaaaaaaaa", rule({ scope: "all" })]], before, "hi")?.[0], "gaaaaaaaa");
  // Only reels (videos): photos and carousels are left alone. Specific-reel rules are never candidates.
  assert.equal(pickGlobalRule([["gaaaaaaaa", rule({ scope: "all" })]], reel("2026-11-29T11:00:00Z", "IMAGE"), "hi"), null);
  assert.equal(pickGlobalRule([["123", rule({ scope: "reel" })]], after, "hi"), null);

  // Several global rules: the first (oldest) whose keyword matches wins, whatever the order in Redis.
  const rules: [string, ReturnType<typeof rule>][] = [
    ["gcccccccc", rule({ keywords: "prix", createdAt: created + 2 })],
    ["gbbbbbbbb", rule({ keywords: "montre", createdAt: created + 1 })],
    ["gaaaaaaaa", rule({ keywords: "lien" })],
  ];
  assert.equal(pickGlobalRule(rules, after, "le PRIX stp")?.[0], "gcccccccc");
  assert.equal(pickGlobalRule(rules, after, "montre et prix")?.[0], "gbbbbbbbb");
  // No keyword matches: the oldest active rule records the comment as "no keyword".
  assert.equal(pickGlobalRule(rules, after, "bravo")?.[0], "gaaaaaaaa");
  // Paused rules never win a match; with only paused rules the oldest one records "paused".
  const paused: [string, ReturnType<typeof rule>][] = [["gaaaaaaaa", rule({ keywords: "lien", enabled: false })], ["gbbbbbbbb", rule({ keywords: "", createdAt: created + 1 })]];
  assert.equal(pickGlobalRule(paused, after, "lien")?.[0], "gbbbbbbbb");
  assert.equal(pickGlobalRule([["gaaaaaaaa", rule({ enabled: false })]], after, "lien")?.[0], "gaaaaaaaa");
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

test("freshCount keeps the newest-first prefix at or after the cutoff", () => {
  assert.equal(freshCount([], 100), 0);
  assert.equal(freshCount([{ at: 300 }, { at: 200 }, { at: 100 }, { at: 50 }], 100), 3);
  assert.equal(freshCount([{ at: 300 }, { at: 200 }], 100), 2);
  assert.equal(freshCount([{ at: 99 }, { at: 300 }], 100), 0); // stops at the first older event
});

test("link button helpers", () => {
  assert.ok(isHttpUrl("https://lecadranlibre.com/quiz?utm_source=ig"));
  assert.ok(!isHttpUrl("lecadranlibre.com"));
  assert.ok(!isHttpUrl("javascript:alert(1)"));
  assert.ok(!isHttpUrl("https://localhost"));
  assert.equal(linkAsText({ linkMessage: "Voilà !", linkUrl: "https://x.dev" }), "Voilà !\n\nhttps://x.dev");
  assert.equal(linkAsText({ linkMessage: "Voilà : https://x.dev", linkUrl: "https://x.dev" }), "Voilà : https://x.dev");
  assert.equal(linkAsText({ linkMessage: "Voilà : https://x.dev" }), "Voilà : https://x.dev");
});

test("next-reel rule: any reel after it until attached, then only that reel; it goes before other global rules", () => {
  const created = Date.parse("2026-11-29T10:00:00Z");
  const base = { enabled: true, keywords: "", createdAt: created };
  const reel = (id: string, iso: string) => ({ id, timestamp: iso.replace("Z", "+0000"), media_type: "VIDEO" });
  const before = reel("old", "2026-11-28T10:00:00Z");
  const next = reel("new1", "2026-11-30T10:00:00Z");
  const later = reel("new2", "2026-12-02T10:00:00Z");

  const waiting = { ...base, scope: "next" as const };
  assert.equal(pickGlobalRule([["gaaaaaaaa", waiting]], before, "x"), null);
  assert.equal(pickGlobalRule([["gaaaaaaaa", waiting]], next, "x")?.[0], "gaaaaaaaa");

  const attached = { ...waiting, boundMediaId: "new1" };
  assert.equal(pickGlobalRule([["gaaaaaaaa", attached]], next, "x")?.[0], "gaaaaaaaa");
  assert.equal(pickGlobalRule([["gaaaaaaaa", attached]], later, "x"), null, "the reel after the next one is not covered");

  // Even if an "all reels" rule is older, the next-reel rule prepared for this reel wins.
  const all = { ...base, scope: "all" as const, createdAt: created - 1000 };
  assert.equal(pickGlobalRule([["gbbbbbbbb", all], ["gaaaaaaaa", waiting]], next, "x")?.[0], "gaaaaaaaa");
});

test("button texts are counted in characters, an emoji is one", () => {
  assert.equal(charCount("Envoie-moi le lien 🔗"), 20);
  assert.equal(charCount(""), 0);
});
