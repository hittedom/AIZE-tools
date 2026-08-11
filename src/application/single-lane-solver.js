import { zombieCost } from "../domain/zombies.js";

const EMPTY_ROW = ["0", "0", "0", "0", "0"];

export function createSingleLaneFormation(row, initialSun = 2000) {
  if (!Array.isArray(row) || row.length !== 5) throw new Error("A single-lane row must contain five plant codes");
  return {
    version: 1,
    targetRows: [1],
    initialSun,
    plants: [row.map(String), ...Array.from({ length: 4 }, () => [...EMPTY_ROW])],
    warnings: []
  };
}

export function serializeSingleLaneFormation(row, initialSun = 2000) {
  const formation = createSingleLaneFormation(row, initialSun);
  return ["1", String(initialSun), ...formation.plants.map((plantRow) => plantRow.join(" "))].join("\n");
}

export function generateSingleLaneCandidates(calculation, options = {}) {
  const maxCost = options.maxCost ?? 250;
  const upperCostExclusive = options.upperCostExclusive ?? Number.POSITIVE_INFINITY;
  const verdicts = calculatorVerdicts(calculation);
  const candidates = candidateCatalog(options.row).filter((candidate) => candidate.cost <= maxCost
    && candidate.cost < upperCostExclusive
    && (!candidate.calculatorStrategy || verdicts.get(candidate.calculatorStrategy) !== -1));
  const hints = calculatorHints(calculation);
  return candidates.map((candidate) => ({ ...candidate, source: verdicts.get(candidate.calculatorStrategy) === 1 || hints.has(candidate.hint) ? "calculator" : "template" })).sort((left, right) => left.cost - right.cost
    || Number(hints.has(right.hint)) - Number(hints.has(left.hint))
    || left.order - right.order
    || left.id.localeCompare(right.id));
}

export function storedSolutionCost(solution, row = []) {
  const metadataCost = Number(solution?.language?.meta?.cost);
  if (Number.isFinite(metadataCost) && metadataCost >= 0) return metadataCost;
  const sunflowerRefund = row.filter((code) => String(code).toLowerCase() === "h").length * 200;
  const averageSpent = Number(solution?.avgSunSpent);
  return Number.isFinite(averageSpent) ? Math.max(0, averageSpent - sunflowerRefund) : Number.POSITIVE_INFINITY;
}

export function candidateCostGroups(candidates) {
  const groups = new Map();
  for (const candidate of candidates) {
    if (!groups.has(candidate.cost)) groups.set(candidate.cost, []);
    groups.get(candidate.cost).push(candidate);
  }
  return [...groups.entries()].sort(([left], [right]) => left - right).map(([cost, items]) => ({ cost, candidates: items }));
}

export async function binarySearchCostGroups(groups, evaluate) {
  let low = 0;
  let high = groups.length - 1;
  let winner = null;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const accepted = await evaluate(groups[middle], { low: groups[low], high: groups[high], middle });
    if (accepted) {
      winner = accepted;
      high = middle - 1;
    } else {
      low = middle + 1;
    }
  }
  return winner;
}

export function buildCandidateScript(candidate, row, options = {}) {
  const executionTimeoutCs = options.executionTimeoutCs ?? 60000;
  const pollCs = options.pollCs ?? 20;
  const meta = { solver: "single-lane-ingest-v1", candidateId: candidate.id, cost: candidate.cost, executionTimeoutCs };
  if (candidate.mode === "timed-sequential") return buildTimedSequentialScript(candidate, meta, executionTimeoutCs, pollCs);
  if (candidate.mode === "digger-clear") return buildDiggerClearScript(candidate, row, meta, executionTimeoutCs, pollCs);
  return buildSpawnScript(candidate, meta, executionTimeoutCs, pollCs);
}

function buildTimedSequentialScript(candidate, meta, executionTimeoutCs, pollCs) {
  const zombies = candidate.zombies.map((zombie, index) => ({ ...zombie, id: `${candidate.id}_z${index + 1}` }));
  const delays = candidate.delaysCs ?? [];
  const nodes = {};
  let elapsedCs = 0;
  zombies.forEach((zombie, index) => {
    const spawnName = `spawn_${index + 1}`;
    const waitName = `wait_${index + 1}`;
    nodes[spawnName] = { actions: [{ op: "spawn", zombies: [zombie] }], transition: { type: "goto", target: index === zombies.length - 1 ? "wait_goal" : waitName } };
    if (index < zombies.length - 1) {
      elapsedCs += Math.max(0, Number(delays[index] ?? 0));
      const ready = { kind: "time.gte", value: elapsedCs };
      nodes[waitName] = {
        actions: [{ op: "wait", until: ready, timeoutCs: executionTimeoutCs, pollCs }],
        transition: { type: "branch", condition: ready, then: `spawn_${index + 2}`, else: "failure" }
      };
    }
  });
  return { version: 1, entry: "spawn_1", meta, nodes: { ...nodes, ...goalNodes(executionTimeoutCs, pollCs, zombies.map((zombie) => zombie.id)) } };
}

function candidateCatalog(row = []) {
  const definitions = [];
  let order = 0;
  const add = (id, zombies, mode = "batch", hint = id, calculatorStrategy = null) => definitions.push({ id, zombies, mode, hint, calculatorStrategy, order: order += 1, cost: zombies.reduce((sum, zombie) => sum + zombieCost(zombie.type), 0) });
  const z = (type, col = 6) => ({ type, row: 1, col });

  add("imp", [z("imp")]);
  add("cone", [z("cone")], "batch", "cone", "slow");
  add("pole", [z("pole")], "batch", "pole", "pole");
  add("double-imp", [z("imp"), z("imp")]);
  add("bucket", [z("bucket")], "batch", "bucket", "slow");
  add("cone-imp", [z("cone"), z("imp")]);
  add("pole-imp", [z("pole"), z("imp")]);
  add("cone-then-imp", [z("cone"), z("imp")], "sequential", "cone-imp");
  add("pole-then-imp", [z("pole"), z("imp")], "sequential", "pole-imp");
  add("triple-imp", [z("imp"), z("imp"), z("imp")]);
  add("double-cone", [z("cone"), z("cone")]);
  add("double-pole", [z("pole"), z("pole")]);
  add("cone-pole", [z("cone"), z("pole")]);
  add("pole-cone", [z("pole"), z("cone")], "sequential", "cone-pole");
  add("ladder", [z("ladder")], "batch", "ladder", "ladder");
  add("digger-imp", [z("digger"), z("imp")], "digger-clear", "digger-imp");
  for (const col of occupiedColumns(row)) add(`bungee-imp-c${col}`, [z("bungee", col), z("imp")], "sequential", "bungee-imp");
  add("cone-double-imp", [z("cone"), z("imp"), z("imp")]);
  add("pole-double-imp", [z("pole"), z("imp"), z("imp")]);
  add("bucket-imp", [z("bucket"), z("imp")]);
  add("football", [z("football")], "batch", "football", "football");
  add("quadruple-imp", [z("imp"), z("imp"), z("imp"), z("imp")]);
  add("double-cone-imp", [z("cone"), z("cone"), z("imp")]);
  add("double-pole-imp", [z("pole"), z("pole"), z("imp")]);
  add("cone-pole-imp", [z("cone"), z("pole"), z("imp")]);
  add("ladder-imp", [z("ladder"), z("imp")]);
  add("bucket-cone", [z("bucket"), z("cone")]);
  add("bucket-pole", [z("bucket"), z("pole")]);
  add("digger-cone", [z("digger"), z("cone")], "sequential");
  add("digger-pole", [z("digger"), z("pole")], "sequential");
  for (const col of occupiedColumns(row)) {
    add(`bungee-cone-c${col}`, [z("bungee", col), z("cone")], "sequential", "bungee-75");
    add(`bungee-pole-c${col}`, [z("bungee", col), z("pole")], "sequential", "bungee-75");
  }
  add("ladder-pole", [z("ladder"), z("pole")], "sequential", "pole-ladder", "pole-ladder");
  add("pole-ladder", [z("pole"), z("ladder")], "sequential", "pole-ladder", "pole-ladder");
  add("triple-cone", [z("cone"), z("cone"), z("cone")]);
  add("triple-pole", [z("pole"), z("pole"), z("pole")]);
  add("double-cone-pole", [z("cone"), z("cone"), z("pole")]);
  add("cone-double-pole", [z("cone"), z("pole"), z("pole")]);
  add("cone-triple-imp", [z("cone"), z("imp"), z("imp"), z("imp")]);
  add("pole-triple-imp", [z("pole"), z("imp"), z("imp"), z("imp")]);
  add("bucket-double-imp", [z("bucket"), z("imp"), z("imp")]);
  add("football-imp", [z("football"), z("imp")]);
  add("football-cone", [z("football"), z("cone")]);
  add("double-bucket", [z("bucket"), z("bucket")]);
  add("digger-bucket", [z("digger"), z("bucket")], "sequential");
  for (const col of occupiedColumns(row)) add(`bungee-bucket-c${col}`, [z("bungee", col), z("bucket")], "sequential", "bungee-bucket");
  return definitions;
}

function occupiedColumns(row) {
  return row.map((code, index) => ({ code: String(code).toLowerCase(), col: index + 1 }))
    .filter((plant) => !["", "0", ".", "-"].includes(plant.code))
    .map((plant) => plant.col);
}

function calculatorHints(calculation) {
  const values = calculation?.rows?.find((row) => row.row === 1)?.values ?? [];
  const hints = new Set();
  if (values[0]?.rating === 1) hints.add("pole");
  if (values[1]?.rating === 1) hints.add(Number(values[1].text) <= 25 ? "cone" : "bucket");
  if (values[2]?.rating === 1) hints.add("ladder");
  if (values[3]?.rating === 1) hints.add("football");
  if (values[4]?.rating === 1) hints.add("pole-ladder");
  return hints;
}

function calculatorVerdicts(calculation) {
  const columns = calculation?.columns ?? [];
  const values = calculation?.rows?.find((row) => row.row === 1)?.values ?? [];
  return new Map(columns.map((column, index) => [column, Number(values[index]?.rating ?? 0)]).filter(([column]) => column));
}

function buildSpawnScript(candidate, meta, executionTimeoutCs, pollCs) {
  const zombies = candidate.zombies.map((zombie, index) => ({ ...zombie, id: `${candidate.id}_z${index + 1}` }));
  if (candidate.mode === "sequential") return buildSequentialScript(candidate, zombies, meta, executionTimeoutCs, pollCs);
  return {
    version: 1,
    entry: "spawn",
    meta,
    nodes: {
      spawn: { actions: [{ op: "spawn", zombies }], transition: { type: "goto", target: "wait_goal" } },
      ...goalNodes(executionTimeoutCs, pollCs, zombies.map((zombie) => zombie.id))
    }
  };
}

function buildSequentialScript(candidate, zombies, meta, executionTimeoutCs, pollCs) {
  const nodes = {};
  zombies.forEach((zombie, index) => {
    const spawnName = `spawn_${index + 1}`;
    const nextSpawn = `spawn_${index + 2}`;
    const waitName = `wait_${index + 1}`;
    nodes[spawnName] = { actions: [{ op: "spawn", zombies: [zombie] }], transition: { type: "goto", target: index === zombies.length - 1 ? "wait_goal" : waitName } };
    if (index < zombies.length - 1) {
      nodes[waitName] = {
        actions: [{ op: "wait", until: { kind: "zombie.dead", id: zombie.id }, timeoutCs: executionTimeoutCs, pollCs }],
        transition: { type: "branch", condition: { kind: "zombie.dead", id: zombie.id }, then: nextSpawn, else: "failure" }
      };
    }
  });
  return { version: 1, entry: "spawn_1", meta, nodes: { ...nodes, ...goalNodes(executionTimeoutCs, pollCs, zombies.map((zombie) => zombie.id)) } };
}

function buildDiggerClearScript(candidate, row, meta, executionTimeoutCs, pollCs) {
  const diggerId = `${candidate.id}_z1`;
  const impId = `${candidate.id}_z2`;
  const plantConditions = row.map((code, index) => ({ code: String(code).toLowerCase(), col: index + 1 }))
    .filter((plant) => !["0", ".", "-", ""].includes(plant.code))
    .map((plant) => ({ kind: "plant.dead", row: 1, col: plant.col }));
  const cleared = plantConditions.length ? { kind: "all", conditions: plantConditions } : { kind: "time.gte", value: 0 };
  return {
    version: 1,
    entry: "spawn_digger",
    meta,
    nodes: {
      spawn_digger: { actions: [{ op: "spawn", zombies: [{ ...candidate.zombies[0], id: diggerId }] }], transition: { type: "goto", target: "wait_clear" } },
      wait_clear: {
        actions: [{ op: "wait", until: cleared, timeoutCs: executionTimeoutCs, pollCs }],
        transition: { type: "branch", condition: cleared, then: "spawn_imp", else: "failure" }
      },
      spawn_imp: { actions: [{ op: "spawn", zombies: [{ ...candidate.zombies[1], id: impId }] }], transition: { type: "goto", target: "wait_goal" } },
      ...goalNodes(executionTimeoutCs, pollCs, [diggerId, impId])
    }
  };
}

function goalNodes(executionTimeoutCs, pollCs, zombieIds = []) {
  const goal = { kind: "goal.reached" };
  const exhausted = zombieIds.length === 1
    ? { kind: "zombie.dead", id: zombieIds[0] }
    : { kind: "all", conditions: zombieIds.map((id) => ({ kind: "zombie.dead", id })) };
  const finished = zombieIds.length ? { kind: "any", conditions: [goal, exhausted] } : goal;
  return {
    wait_goal: {
      actions: [{ op: "wait", until: finished, timeoutCs: executionTimeoutCs, pollCs }],
      transition: { type: "branch", condition: goal, then: "success", else: "failure" }
    },
    success: { actions: [], transition: { type: "finish", result: "success" } },
    failure: { actions: [], transition: { type: "finish", result: "failure", reason: "Single-lane candidate did not reach the brain" } }
  };
}
