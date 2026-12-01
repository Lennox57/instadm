import { test } from "node:test";
import assert from "node:assert/strict";
import { isHardened, randomDelayMs } from "../lib/hardened.ts";

test("flag: only exactly 1 turns the protections on", () => {
  for (const [v, on] of [["1", true], ["0", false], ["true", false], ["", false]] as const) {
    process.env.SIMPLECHAT_HARDENED = v;
    assert.equal(isHardened(), on);
  }
  delete process.env.SIMPLECHAT_HARDENED;
  assert.equal(isHardened(), false);
});

test("delay spans 45 to 180 seconds", () => {
  assert.equal(randomDelayMs(() => 0), 45_000);
  assert.equal(randomDelayMs(() => 0.5), 112_500);
  assert.equal(randomDelayMs(() => 1), 180_000);
});
