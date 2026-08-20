import test from "node:test";
import assert from "node:assert/strict";
import { AizeService } from "../src/application/service.js";
import { buildCandidateScript } from "../src/application/single-lane-solver.js";
import { applyDraftCondition, singleLaneDraftNodes } from "../public/single-lane-query-ui.js";

const fullFormation = "1 3\n5000\nh h h h h\n0 0 0 0 0\nz 1 y l j\n0 0 0 0 0\n0 0 0 0 0";

test("single-lane query isolates the selected global row for database lookup", async () => {
  let lookup;
  let calculatorCalled = false;
  const database = {
    findBest(plantKey, targetRows, initialSun) {
      lookup = { plantKey, targetRows, initialSun };
      return storedRow();
    }
  };
  const service = new AizeService(database);
  const result = await service.querySingleLane({ formationText: fullFormation, row: 3 }, async () => {
    calculatorCalled = true;
    return null;
  });
  assert.equal(calculatorCalled, false);
  assert.deepEqual(lookup.targetRows, [1]);
  assert.equal(lookup.initialSun, 5000);
  assert.match(lookup.plantKey, /^1:z 1 y l j$/);
  assert.equal(result.row, 3);
  assert.deepEqual(result.plantRow, ["z", "1", "y", "l", "j"]);
  assert.equal(result.source, "database");
  assert.equal(result.solutions[0].trials, 200);
});

test("single-lane query falls back to calculator recommendations", async () => {
  let calculatedFormation;
  const service = new AizeService({ findBest: () => null });
  const result = await service.querySingleLane({ formationText: fullFormation, row: 3 }, async (formation) => {
    calculatedFormation = formation;
    return { mode: "standard", columns: ["pole"], rows: [{ row: 1, values: [{ text: "3", rating: 1 }] }] };
  });
  assert.deepEqual(calculatedFormation.targetRows, [1]);
  assert.deepEqual(calculatedFormation.plants[0], ["z", "1", "y", "l", "j"]);
  assert.equal(calculatedFormation.plants.slice(1).flat().every((code) => code === "0"), true);
  assert.equal(result.source, "calculator");
  assert.equal(result.solutions[0].id, "pole");
  assert.equal(result.solutions[0].avgSunSpent, 75);
});

test("single-lane query rejects a row outside the board", async () => {
  const service = new AizeService({ findBest: () => null });
  await assert.rejects(() => service.querySingleLane({ formationText: fullFormation, row: 6 }, async () => ({})), /between 1 and 5/);
});

test("single-lane draft remaps every node and condition to the global row", () => {
  const language = buildCandidateScript({
    id: "double-imp",
    mode: "sequential",
    cost: 100,
    zombies: [{ type: "imp", row: 1, col: 6 }, { type: "imp", row: 1, col: 6 }]
  }, ["h", "h", "h", "h", "h"]);
  const nodes = singleLaneDraftNodes(language, 4);
  assert.deepEqual(nodes.map((node) => node.row), [4, 4]);
  assert.equal(nodes[1].conditionRows[0][0].reference, nodes[0].id);
  applyDraftCondition(nodes, 1, "bundle");
  assert.equal(nodes[1].bundleWithPrevious, true);
  assert.deepEqual(nodes[1].conditionRows, []);
});

test("formal single-lane verification can explicitly skip database admission", async () => {
  let candidateCalls = 0;
  const database = {
    saveVerified() { throw new Error("saveVerified must not be called"); },
    recordSolutionCandidate() { candidateCalls += 1; }
  };
  const service = new AizeService(database, { adapter: "simulator" });
  const language = buildCandidateScript({ id: "imp", mode: "batch", cost: 50, zombies: [{ type: "imp", row: 1, col: 6 }] }, ["h", "h", "h", "h", "h"]);
  const result = await service.verify({
    formationText: "1\n5000\nh h h h h\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0",
    language,
    trials: 200,
    minSuccessRate: 0.98,
    store: false,
    simulator: true,
    mode: "single-lane"
  });
  assert.equal(result.stored, false);
  assert.equal(result.storeRequested, false);
  assert.equal(result.runAllTrials, true);
  assert.equal(result.trials, 200);
  assert.equal(result.requestedTrials, 200);
  assert.equal(candidateCalls, 0);
});

function storedRow() {
  return {
    id: 7,
    script_json: JSON.stringify(buildCandidateScript({ id: "pole", mode: "batch", cost: 75, zombies: [{ type: "pole", row: 1, col: 6 }] }, ["z", "1", "y", "l", "j"])),
    avg_sun_spent: 75,
    min_initial_sun: 75,
    success_rate: 1,
    avg_duration_cs: 3200,
    trials: 200
  };
}
