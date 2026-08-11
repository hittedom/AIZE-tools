import test from "node:test";
import assert from "node:assert/strict";
import { findDeterministicSolutions, matchesDiggerImp, matchesDoubleImp } from "../src/application/deterministic-solutions.js";
import { AizeService } from "../src/application/service.js";
import { parseScript } from "../src/domain/language.js";

test("digger imp rule accepts only the documented backward-attack placements", () => {
  assert.equal(matchesDiggerImp(["h", "h", "h", "h", "h"]), true);
  assert.equal(matchesDiggerImp(["l", "h", "h", "h", "h"]), true);
  assert.equal(matchesDiggerImp(["5", "h", "h", "h", "h"]), true);
  assert.equal(matchesDiggerImp(["h", "5", "h", "h", "h"]), true);
  assert.equal(matchesDiggerImp(["h", "l", "h", "h", "h"]), false);
  assert.equal(matchesDiggerImp(["l", "5", "h", "h", "h"]), false);
});

test("digger imp rule applies every exclusion", () => {
  assert.equal(matchesDiggerImp(["z", "h", "h", "h", "h"]), false);
  assert.equal(matchesDiggerImp(["h", "t", "h", "h", "h"]), false);
  assert.equal(matchesDiggerImp(["h", "c", "h", "h", "h"]), false);
  assert.equal(matchesDiggerImp(["h", "_", "h", "_", "h"]), false);
  assert.equal(matchesDiggerImp(["l", "_", "h", "h", "h"]), false);
  assert.equal(matchesDiggerImp(["w", "h", "1", "h", "h"]), false);
  assert.equal(matchesDiggerImp(["1", "w", "h", "h", "h"]), true);
});

test("double imp rule accepts every documented shape", () => {
  assert.equal(matchesDoubleImp(["_", "h", "o", "j", "s"]), true);
  assert.equal(matchesDoubleImp(["h", "o", "j", "c", "s"]), true);
  assert.equal(matchesDoubleImp(["h", "o", "j", "s", "1"]), true);
  assert.equal(matchesDoubleImp(["h", "o", "j", "s", "d"]), true);
  assert.equal(matchesDoubleImp(["h", "o", "j", "s", "3"]), true);
  assert.equal(matchesDoubleImp(["h", "o", "j", "x", "x"]), true);
  assert.equal(matchesDoubleImp(["h", "o", "1", "x", "x"]), false);
  assert.equal(matchesDoubleImp(["_", "h", "z", "j", "s"]), false);
});

test("rules require an isolated target row and conservative initial sun", () => {
  const formation = singleLane(["h", "h", "h", "h", "h"], 175, 3);
  const candidates = findDeterministicSolutions(formation);
  assert.deepEqual(candidates.map((candidate) => candidate.ruleId), ["double-imp-v1", "digger-imp-v1"]);
  candidates.forEach((candidate) => assert.equal(parseScript(candidate.language).version, 1));
  formation.plants[0][0] = "3";
  assert.deepEqual(findDeterministicSolutions(formation), []);
  formation.plants[0][0] = "0";
  formation.targetRows = [1, 3];
  assert.deepEqual(findDeterministicSolutions(formation), []);
  const lowSun = singleLane(["h", "h", "h", "h", "h"], 99);
  assert.deepEqual(findDeterministicSolutions(lowSun), []);
  lowSun.initialSun = 100;
  assert.deepEqual(findDeterministicSolutions(lowSun).map((candidate) => candidate.ruleId), ["double-imp-v1"]);
});

test("query returns the cheapest candidate across deterministic rules and database", () => {
  const formationText = "1\n200\nh h h h h\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0";
  const database = { findBest: () => storedRow(75) };
  const service = new AizeService(database, { adapter: "simulator" });
  assert.equal(service.query(formationText).source, "database");
  database.findBest = () => storedRow(125);
  const rule = service.query(formationText);
  assert.equal(rule.source, "deterministic-rule");
  assert.equal(rule.ruleId, "double-imp-v1");
  assert.equal(rule.avgSunSpent, 100);
  assert.equal(rule.alternatives.some((candidate) => candidate.source === "database"), true);
});

function singleLane(row, initialSun, targetRow = 1) {
  const plants = Array.from({ length: 5 }, () => ["0", "0", "0", "0", "0"]);
  plants[targetRow - 1] = row;
  return { version: 1, targetRows: [targetRow], initialSun, plants };
}

function storedRow(cost) {
  return {
    id: 1,
    script_json: JSON.stringify({ version: 1, entry: "success", nodes: { success: { actions: [], transition: { type: "finish", result: "success" } } } }),
    avg_sun_spent: cost,
    min_initial_sun: cost,
    success_rate: 1,
    avg_duration_cs: 100,
    trials: 200
  };
}
