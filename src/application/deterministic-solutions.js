import { zombieCost } from "../domain/zombies.js";

const EMPTY = new Set(["", "0", ".", "-"]);
const BACKWARD_ATTACKERS = new Set(["5", "l"]);
const ATTACKERS = new Set(["1", "b", "z", "2", "p", "d", "x", "w", "3", "_", "l", "5", "y", "t"]);
const FORWARD_ATTACKERS = new Set([...ATTACKERS].filter((code) => code !== "_"));

export function findDeterministicSolutions(formation) {
  if (formation.targetRows.length !== 1) return [];
  const targetRow = formation.targetRows[0];
  if (formation.plants.some((row, index) => index !== targetRow - 1 && row.some((code) => !isEmpty(code)))) return [];
  const row = formation.plants[targetRow - 1].map(normalizeCode);
  const candidates = [];
  if (formation.initialSun >= 175 && matchesDiggerImp(row)) candidates.push(diggerImpCandidate(targetRow, row));
  if (formation.initialSun >= 100 && matchesDoubleImp(row)) candidates.push(doubleImpCandidate(targetRow));
  return candidates.sort((left, right) => left.cost - right.cost || left.ruleId.localeCompare(right.ruleId));
}

export function matchesDiggerImp(input) {
  const row = normalizeRow(input);
  if (row[0] === "z" || row.includes("t") || row.includes("c")) return false;
  const spikeCount = row.filter((code) => code === "_").length;
  if (spikeCount > 1) return false;
  const backward = row.map((code, index) => ({ code, index })).filter((plant) => BACKWARD_ATTACKERS.has(plant.code));
  const allowedBackward = backward.length === 0
    || backward.length === 1 && backward[0].index === 0
    || backward.length === 1 && backward[0].index === 1 && backward[0].code === "5";
  if (!allowedBackward || backward.length > 0 && spikeCount > 0) return false;
  return row.every((code, index) => code !== "w" || !row.slice(index + 1).some((next) => FORWARD_ATTACKERS.has(next)));
}

export function matchesDoubleImp(input) {
  const row = normalizeRow(input);
  const spikeOnly = row.filter((code) => code === "_").length === 1 && row.every((code) => code === "_" || !ATTACKERS.has(code));
  const noAttackers = row.every((code) => !ATTACKERS.has(code));
  const fifthForward = row.slice(0, 4).every((code) => !ATTACKERS.has(code)) && new Set(["1", "d", "3"]).has(row[4]);
  const trailingScaredy = row.slice(0, 3).every((code) => !ATTACKERS.has(code)) && row[3] === "x" && row[4] === "x";
  return spikeOnly || noAttackers || fifthForward || trailingScaredy;
}

function diggerImpCandidate(row, plants) {
  const ruleId = "digger-imp-v1";
  const diggerId = `${ruleId}_z1`;
  const impId = `${ruleId}_z2`;
  const colFiveDead = isEmpty(plants[4]) ? { kind: "time.gte", value: 0 } : { kind: "plant.dead", row, col: 5 };
  const cost = zombieCost("digger") + zombieCost("imp");
  return ruleCandidate(ruleId, "矿鬼", cost, {
    version: 1,
    entry: "spawn_digger",
    nodes: {
      spawn_digger: { actions: [{ op: "spawn", zombies: [{ id: diggerId, type: "digger", row, col: 6 }] }], transition: { type: "goto", target: "wait_col_five" } },
      wait_col_five: { actions: [{ op: "wait", until: colFiveDead, pollCs: 20 }], transition: { type: "branch", condition: colFiveDead, then: "delay_imp", else: "failure" } },
      delay_imp: { actions: [{ op: "sleep", cs: 100 }], transition: { type: "goto", target: "spawn_imp" } },
      spawn_imp: { actions: [{ op: "spawn", zombies: [{ id: impId, type: "imp", row, col: 6 }] }], transition: { type: "goto", target: "wait_goal" } },
      ...goalNodes([diggerId, impId])
    }
  });
}

function doubleImpCandidate(row) {
  const ruleId = "double-imp-v1";
  const firstId = `${ruleId}_z1`;
  const secondId = `${ruleId}_z2`;
  const firstFinished = { kind: "any", conditions: [{ kind: "goal.reached" }, { kind: "zombie.dead", id: firstId }] };
  const cost = zombieCost("imp") * 2;
  return ruleCandidate(ruleId, "小鬼×2", cost, {
    version: 1,
    entry: "spawn_imp_1",
    nodes: {
      spawn_imp_1: { actions: [{ op: "spawn", zombies: [{ id: firstId, type: "imp", row, col: 6 }] }], transition: { type: "goto", target: "wait_imp_1" } },
      wait_imp_1: { actions: [{ op: "wait", until: firstFinished, pollCs: 20 }], transition: { type: "branch", condition: { kind: "goal.reached" }, then: "success", else: "spawn_imp_2" } },
      spawn_imp_2: { actions: [{ op: "spawn", zombies: [{ id: secondId, type: "imp", row, col: 6 }] }], transition: { type: "goto", target: "wait_goal" } },
      ...goalNodes([firstId, secondId])
    }
  });
}

function ruleCandidate(ruleId, name, cost, language) {
  language.meta = { solver: "deterministic-rules-v1", ruleId, cost, guarantee: "sufficient", optimality: "not_guaranteed" };
  return { source: "deterministic-rule", ruleId, name, cost, guarantee: "sufficient", optimality: "not_guaranteed", language };
}

function goalNodes(zombieIds) {
  const goal = { kind: "goal.reached" };
  const exhausted = { kind: "all", conditions: zombieIds.map((id) => ({ kind: "zombie.dead", id })) };
  const finished = { kind: "any", conditions: [goal, exhausted] };
  return {
    wait_goal: { actions: [{ op: "wait", until: finished, pollCs: 20 }], transition: { type: "branch", condition: goal, then: "success", else: "failure" } },
    success: { actions: [], transition: { type: "finish", result: "success" } },
    failure: { actions: [], transition: { type: "finish", result: "failure", reason: "Deterministic single-lane solution did not reach the brain" } }
  };
}

function normalizeRow(row) {
  if (!Array.isArray(row) || row.length !== 5) throw new Error("A deterministic single-lane rule requires five plant cells");
  return row.map(normalizeCode);
}

function normalizeCode(code) {
  const value = String(code ?? "0").trim().toLowerCase();
  return EMPTY.has(value) ? "0" : value;
}

function isEmpty(code) {
  return normalizeCode(code) === "0";
}
