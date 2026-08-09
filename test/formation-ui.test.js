import test from "node:test";
import assert from "node:assert/strict";
import { parseSingleLaneClipboard } from "../public/formation-ui.js";

test("single-lane clipboard accepts exactly one row of five plant codes", () => {
  assert.deepEqual(parseSingleLaneClipboard("h t w 3 s"), ["h", "t", "w", "3", "s"]);
  assert.throws(() => parseSingleLaneClipboard("h t w 3 s\nz 1 y l j"), /只接受一行/);
  assert.throws(() => parseSingleLaneClipboard("h t w 3"), /5个植物编码/);
  assert.throws(() => parseSingleLaneClipboard("h t invalid 3 s"), /不支持的植物编码/);
});
