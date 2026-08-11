import test from "node:test";
import assert from "node:assert/strict";
import { binarySearchCostGroups, buildCandidateScript, candidateCostGroups, createSingleLaneFormation, generateSingleLaneCandidates, storedSolutionCost } from "../src/application/single-lane-solver.js";

test("single-lane formation moves a source row to row one", () => {
  const formation = createSingleLaneFormation(["h", "t", "w", "3", "s"], 2000);
  assert.deepEqual(formation.targetRows, [1]);
  assert.equal(formation.initialSun, 2000);
  assert.deepEqual(formation.plants[0], ["h", "t", "w", "3", "s"]);
  assert.ok(formation.plants.slice(1).every((row) => row.every((cell) => cell === "0")));
});

test("calculator recommendation prioritizes matching candidates within a cost", () => {
  const calculation = { columns: ["pole", "slow", "ladder", "football", "pole-ladder"], rows: [{ row: 1, values: [{ rating: 1, text: "10" }, { rating: 0, text: "20" }, {}, {}, {}] }] };
  const candidates = generateSingleLaneCandidates(calculation);
  assert.equal(candidates[0].id, "imp");
  assert.equal(candidates.find((item) => item.cost === 75).id, "pole");
});

test("calculator-denied direct strategies are excluded from candidates", () => {
  const calculation = {
    columns: ["pole", "slow", "ladder", "football", "pole-ladder"],
    rows: [{ row: 1, values: [
      { rating: -1, text: "50" }, { rating: -1, text: "80" }, { rating: -1, text: "0+20" }, { rating: -1, text: "90" }, { rating: -1, text: "0+20" }
    ] }]
  };
  const ids = new Set(generateSingleLaneCandidates(calculation).map((candidate) => candidate.id));
  for (const id of ["pole", "cone", "bucket", "ladder", "football", "ladder-pole", "pole-ladder"]) assert.equal(ids.has(id), false);
  assert.equal(ids.has("double-pole"), true);
  assert.equal(ids.has("cone-imp"), true);
});

test("candidate cost groups are sorted for binary search", () => {
  const groups = candidateCostGroups([
    { id: "high", cost: 175 }, { id: "low-a", cost: 50 }, { id: "low-b", cost: 50 }, { id: "middle", cost: 125 }
  ]);
  assert.deepEqual(groups.map((group) => group.cost), [50, 125, 175]);
  assert.deepEqual(groups[0].candidates.map((candidate) => candidate.id), ["low-a", "low-b"]);
});

test("binary cost search returns the lowest passing sun group", async () => {
  const groups = candidateCostGroups([50, 75, 100, 125, 150, 175, 200].map((cost) => ({ id: String(cost), cost })));
  const visited = [];
  const winner = await binarySearchCostGroups(groups, async (group) => {
    visited.push(group.cost);
    return group.cost >= 125 ? { cost: group.cost } : null;
  });
  assert.equal(winner.cost, 125);
  assert.ok(visited.length <= 3);
});

test("existing solution cost limits candidates to strictly cheaper options", () => {
  const candidates = generateSingleLaneCandidates(null, { upperCostExclusive: 125 });
  assert.ok(candidates.every((candidate) => candidate.cost < 125));
  assert.equal(candidates.some((candidate) => candidate.cost === 125), false);
});

test("stored solution cost prefers script metadata and falls back to sunflower-adjusted spending", () => {
  assert.equal(storedSolutionCost({ language: { meta: { cost: 75 } }, avgSunSpent: 275 }, ["h", "5", "o", "l", "_"]), 75);
  assert.equal(storedSolutionCost({ avgSunSpent: 475 }, ["h", "0", "h", "0", "0"]), 75);
});

test("digger imp waits until all initial plants are gone", () => {
  const candidate = generateSingleLaneCandidates(null).find((item) => item.id === "digger-imp");
  const script = buildCandidateScript(candidate, ["h", "0", "w", "0", "s"]);
  assert.deepEqual(script.nodes.wait_clear.actions[0].until, {
    kind: "all",
    conditions: [
      { kind: "plant.dead", row: 1, col: 1 },
      { kind: "plant.dead", row: 1, col: 3 },
      { kind: "plant.dead", row: 1, col: 5 }
    ]
  });
});

test("bungee candidates target occupied plant columns", () => {
  const candidates = generateSingleLaneCandidates(null, { row: ["h", "0", "w", "0", "s"] });
  const ids = candidates.filter((item) => item.id.startsWith("bungee-imp")).map((item) => item.id);
  assert.deepEqual(ids, ["bungee-imp-c1", "bungee-imp-c3", "bungee-imp-c5"]);
});

test("single-lane candidates stop when all placed zombies are dead", () => {
  const candidate = generateSingleLaneCandidates(null).find((item) => item.id === "double-imp");
  const script = buildCandidateScript(candidate, ["h", "0", "0", "0", "0"]);
  assert.deepEqual(script.nodes.wait_goal.actions[0].until, {
    kind: "any",
    conditions: [
      { kind: "goal.reached" },
      { kind: "all", conditions: [
        { kind: "zombie.dead", id: "double-imp_z1" },
        { kind: "zombie.dead", id: "double-imp_z2" }
      ] }
    ]
  });
});
