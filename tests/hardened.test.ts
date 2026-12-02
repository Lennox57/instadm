import { test } from "node:test";
import assert from "node:assert/strict";
import { DM_VARIANTS, dmPool } from "../lib/dmVariants.ts";
import {
  backoffMs,
  blackoutResume,
  inBlackout,
  isHardened,
  nextSendAt,
  parseAppUsage,
  parseBucUsage,
  randomDelayMs,
  tooManyForbidden,
  usageOverLimit,
} from "../lib/hardened.ts";

test("flag: only exactly 1 turns the protections on", () => {
  for (const [v, on] of [["1", true], ["0", false], ["true", false], ["", false]] as const) {
    process.env.SIMPLECHAT_HARDENED = v;
    assert.equal(isHardened(), on);
  }
  delete process.env.SIMPLECHAT_HARDENED;
  assert.equal(isHardened(), false);
});

test("delay spans 3 to 10 seconds, uniformly", () => {
  assert.equal(randomDelayMs(() => 0), 3_000);
  assert.equal(randomDelayMs(() => 0.5), 6_500);
  assert.equal(randomDelayMs(() => 0.999999), 10_000);
  const draws = Array.from({ length: 10_000 }, () => randomDelayMs());
  assert.ok(draws.every((d) => d >= 3_000 && d <= 10_000));
  const lowHalf = draws.filter((d) => d < 6_500).length / draws.length;
  assert.ok(lowHalf > 0.45 && lowHalf < 0.55, `uniform: ${lowHalf} below the middle`);
});

const at = (iso: string) => Date.parse(iso);

test("blackout is 02:00-07:00 in Paris, winter (UTC+1) and summer (UTC+2)", () => {
  for (const [iso, night] of [
    ["2026-12-01T00:59:59Z", false],
    ["2026-12-01T01:00:00Z", true],
    ["2026-12-01T05:59:59Z", true],
    ["2026-12-01T06:00:00Z", false],
    ["2026-07-01T00:00:00Z", true],
    ["2026-07-01T04:59:59Z", true],
    ["2026-07-01T05:00:00Z", false],
    ["2026-06-30T23:59:59Z", false],
  ] as const)
    assert.equal(inBlackout(at(iso)), night, iso);
});

test("blackout resumes at 07:01 Paris, including on clock-change nights", () => {
  const cases = [
    ["2026-12-01T03:20:30Z", "2026-12-01T06:01:00Z"],
    ["2026-07-01T00:00:00Z", "2026-07-01T05:01:00Z"],
    ["2026-03-29T01:30:00Z", "2026-03-29T05:01:00Z"], // 03:30 summer time, just after the jump
    ["2026-10-25T00:30:00Z", "2026-10-25T06:01:00Z"], // 02:30, first pass (summer time)
    ["2026-10-25T01:30:00Z", "2026-10-25T06:01:00Z"], // 02:30, second pass (winter time)
  ];
  for (const [from, to] of cases) assert.equal(new Date(blackoutResume(at(from))).toISOString(), new Date(at(to)).toISOString(), from);
});

test("sends decided at night, or whose delay runs into the night, start from 07:01 plus the delay", () => {
  const resume = at("2026-12-01T06:01:00Z");
  assert.equal(nextSendAt(at("2026-12-01T03:00:00Z"), () => 0), resume + 3_000);
  assert.equal(nextSendAt(at("2026-12-01T00:59:55Z"), () => 1), resume + 10_000); // 01:59:55 + 10 s
  assert.equal(nextSendAt(at("2026-12-01T00:59:55Z"), () => 0), at("2026-12-01T00:59:58Z"));
  assert.equal(nextSendAt(at("2026-12-01T12:00:00Z"), () => 0), at("2026-12-01T12:00:03Z"));
});

test("DM variants: 3-5 distinct generic wordings, all personalised, none with a link", () => {
  assert.ok(DM_VARIANTS.length >= 3 && DM_VARIANTS.length <= 5);
  assert.equal(new Set(DM_VARIANTS).size, DM_VARIANTS.length);
  for (const v of DM_VARIANTS) {
    assert.ok(v.includes("{username}"));
    assert.ok(!/https?:/.test(v));
  }
});

test("a rule's single message is completed to 5; 3 or more of its own are kept as they are", () => {
  assert.deepEqual(dmPool(["À moi"]), ["À moi", ...DM_VARIANTS.slice(0, 4)]);
  assert.equal(dmPool([DM_VARIANTS[0]]).length, 5, "no duplicate");
  assert.deepEqual(dmPool(["a", " b ", "c", ""]), ["a", "b", "c"]);
  assert.equal(dmPool([]).length, 5);
});

test("403 rate: strictly more than 5%", () => {
  assert.equal(tooManyForbidden(0, 0), false);
  assert.equal(tooManyForbidden(20, 1), false, "exactly 5%");
  assert.equal(tooManyForbidden(20, 2), true);
  assert.equal(tooManyForbidden(19, 1), false, "fewer than 20 sends");
  assert.equal(tooManyForbidden(19, 19), false, "fewer than 20 sends, even all refused");
  assert.equal(tooManyForbidden(1, 1), false);
  assert.equal(tooManyForbidden(100, 5), false);
  assert.equal(tooManyForbidden(100, 6), true);
});

test("x-app-usage: Meta's format, numbers as strings, other key case; missing or broken -> null", () => {
  assert.deepEqual(parseAppUsage('{"call_count":28,"total_time":25,"total_cputime":25}'), { call_count: 28, total_time: 25, total_cputime: 25 });
  assert.deepEqual(parseAppUsage('{"call_count":"91","total_time":"4"}'), { call_count: 91, total_time: 4, total_cputime: undefined });
  assert.deepEqual(parseAppUsage('{"Call_Count":12}'), { call_count: 12, total_time: undefined, total_cputime: undefined });
  for (const bad of [null, undefined, "", "not json", "[]", "null", '{"total_time":5}', '{"call_count":"abc"}'])
    assert.equal(parseAppUsage(bad), null, String(bad));
});

test("x-business-use-case-usage: one or several businesses, array or single object; the busiest entry wins", () => {
  const one = '{"17841400000000001":[{"type":"instagram","call_count":12,"total_cputime":3,"total_time":4,"estimated_time_to_regain_access":0}]}';
  assert.deepEqual(parseBucUsage(one), {
    call_count: 12,
    total_time: 4,
    total_cputime: 3,
    business_id: "17841400000000001",
    type: "instagram",
    estimated_time_to_regain_access: 0,
  });
  const several = JSON.stringify({
    a: [{ type: "pages", call_count: 40 }, { type: "instagram", call_count: 87, estimated_time_to_regain_access: 12 }],
    b: { type: "messenger", call_count: "60" },
  });
  const worst = parseBucUsage(several);
  assert.equal(worst?.call_count, 87);
  assert.equal(worst?.business_id, "a");
  assert.equal(worst?.estimated_time_to_regain_access, 12);
  assert.equal(parseBucUsage('{"b":{"type":"messenger","call_count":"60"}}')?.call_count, 60);
  for (const bad of [null, "", "nope", "{}", '{"a":[]}', '{"a":[{"type":"x"}]}', '{"a":"str"}']) assert.equal(parseBucUsage(bad), null, String(bad));
});

test("usage thresholds: app above 90%, business use case above 85%", () => {
  const app = (call_count: number) => ({ call_count });
  assert.equal(usageOverLimit(app(90), app(85)), null, "at the threshold: still fine");
  assert.match(usageOverLimit(app(91), null)!, /x-app-usage call_count 91% > 90%/);
  assert.match(usageOverLimit(null, app(86))!, /x-business-use-case-usage call_count 86% > 85%/);
  assert.equal(usageOverLimit(null, null), null);
});

test("backoff: 1, 2, 4 then 8 minutes, and it stays at 8", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 9].map((n) => backoffMs(n) / 60_000), [1, 2, 4, 8, 8, 8]);
  assert.equal(backoffMs(0), 60_000);
});
