import fs from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { loadTimingConfig } from "../src/infrastructure/timing-config.js";

test("timing config is loaded from the shared public JSON file", () => {
  const source = JSON.parse(fs.readFileSync("public/config/timing.json", "utf8"));
  assert.deepEqual(loadTimingConfig(), source);
  assert.equal(source.executionTimeoutCs, 60000);
  assert.deepEqual(Object.keys(source.preciseDiggerTimingCs), ["6", "7", "8", "9"]);
  const values = Object.values(source.preciseDiggerTimingCs).flatMap((row) => Object.values(row));
  assert.equal(values.length, 20);
  assert.equal(values.every((value) => Number.isInteger(value) && value > 0), true);
});
