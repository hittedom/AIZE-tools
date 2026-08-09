import test from "node:test";
import assert from "node:assert/strict";
import { canonicalPlantKey, parseFormation, serializeFormation } from "../src/domain/formation.js";

test("???? 7 ?????????", () => {
  const input = "5 1 3\n750\n0 0 0 0 0\n1 h o t b\n0 0 0 0 0\n5 c y s _\n0 0 0 0 0";
  const formation = parseFormation(input);
  assert.deepEqual(formation.targetRows, [1, 3, 5]);
  assert.equal(formation.initialSun, 750);
  assert.equal(parseFormation(serializeFormation(formation)).plants[1][1], "h");
});

test("????????????", () => {
  const six = parseFormation("900\n0 0 0 0 0\n\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0");
  assert.deepEqual(six.targetRows, [1, 2, 3, 4, 5]);
  assert.deepEqual(six.plants[1], ["0", "0", "0", "0", "0"]);
  const five = parseFormation("0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0");
  assert.equal(five.warnings.length, 1);
});

test("??????????????????", () => {
  const formation = parseFormation("1\n500\n0 0 0 0 0\n1 0 0 0 0\n0 0 0 0 0\nh 0 0 0 0\n0 0 0 0 0");
  assert.equal(canonicalPlantKey(formation), "2:1 0 0 0 0\n3:0 0 0 0 0\n4:h 0 0 0 0");
});

test("target and sun format may omit an empty fifth plant row", () => {
  const formation = parseFormation("1 5\n150\nh t w 3 s\nz 1 y l j\nd h 5 h o\nh h b z c");
  assert.deepEqual(formation.targetRows, [1, 5]);
  assert.equal(formation.initialSun, 150);
  assert.deepEqual(formation.plants[4], ["0", "0", "0", "0", "0"]);
});
