import test from "node:test";
import assert from "node:assert/strict";
import { rushRoundChanged, shouldResetPlanOnRushSync } from "../public/rush-mode.js";

test("rush plan reset only triggers on a real round change", () => {
  const round10 = { endlessRound: 10, timeCs: 500 };
  assert.equal(rushRoundChanged(null, round10), false);
  assert.equal(rushRoundChanged(round10, { endlessRound: 10, timeCs: 20 }), false);
  assert.equal(rushRoundChanged(round10, { endlessRound: 11, timeCs: 20 }), true);
});

test("rush plan reset respects the enabled preference", () => {
  const previous = { endlessRound: 10, timeCs: 500 };
  const next = { endlessRound: 11, timeCs: 20 };
  assert.equal(shouldResetPlanOnRushSync(previous, next, true), true);
  assert.equal(shouldResetPlanOnRushSync(previous, next, false), false);
  assert.equal(shouldResetPlanOnRushSync(null, next, true), false);
});
