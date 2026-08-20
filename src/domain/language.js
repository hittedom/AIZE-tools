import { AppError, assert } from "./errors.js";

const ACTIONS = new Set(["spawn", "wait", "sleep", "mark"]);
const TRANSITIONS = new Set(["goto", "branch", "finish"]);
const CONDITIONS = new Set([
  "all", "any", "not", "sun.gte", "sun.lte", "time.gte", "plant.dead", "plant.alive",
  "plant.hp.lte", "plant.ize.sun.remaining.lte", "plant.ize.sun.remaining.gte",
  "plant.magnet.sucking", "plant.magnet.countdown.lte", "plant.magnet.any.countdown.lte",
  "plant.attack.slowest", "plant.memory.before", "plant.memory.after",
  "zombie.dead", "zombie.alive", "zombie.spawned", "zombie.hp.lte", "zombie.metal.present", "zombie.metal.removed", "zombie.pole.landed",
  "zombie.spawn.elapsed.gte", "zombie.grid.lte", "zombie.grid.gte", "zombie.x.lte", "zombie.x.gte", "zombie.memory.before",
  "goal.reached", "board.clear", "row.completed", "row.not_completed"
]);

export function parseScript(input) {
  let script = input;
  if (typeof input === "string") {
    try { script = JSON.parse(input); }
    catch (error) { throw new AppError("SCRIPT_JSON", `???????? JSON?${error.message}`); }
  }
  validateScript(script);
  return structuredClone(script);
}

function validateCondition(condition, path) {
  assert(condition && typeof condition === "object", "SCRIPT_CONDITION", `${path} ???????`);
  assert(CONDITIONS.has(condition.kind), "SCRIPT_CONDITION_KIND", `${path}.kind ????${condition.kind}`);
  if (condition.kind === "all" || condition.kind === "any") {
    assert(Array.isArray(condition.conditions) && condition.conditions.length > 0, "SCRIPT_CONDITION_LIST", `${path}.conditions ????`);
    condition.conditions.forEach((item, index) => validateCondition(item, `${path}.conditions[${index}]`));
  } else if (condition.kind === "not") {
    validateCondition(condition.condition, `${path}.condition`);
  } else if (condition.kind === "plant.magnet.any.countdown.lte") {
  } else if (condition.kind === "row.completed" || condition.kind === "row.not_completed") {
    assert(Number.isInteger(condition.row) && condition.row >= 1 && condition.row <= 5, "SCRIPT_TARGET_ROW", `${path}.row must be 1-5`);
  } else if (condition.kind === "plant.memory.before" || condition.kind === "plant.memory.after") {
    assert(Number.isInteger(condition.row) && condition.row >= 1 && condition.row <= 5, "SCRIPT_PLANT_ROW", `${path}.row must be 1-5`);
    assert(Number.isInteger(condition.col) && condition.col >= 1 && condition.col <= 5, "SCRIPT_PLANT_COL", `${path}.col must be 1-5`);
    assert(Number.isInteger(condition.otherRow) && condition.otherRow >= 1 && condition.otherRow <= 5, "SCRIPT_OTHER_PLANT_ROW", `${path}.otherRow must be 1-5`);
    assert(Number.isInteger(condition.otherCol) && condition.otherCol >= 1 && condition.otherCol <= 5, "SCRIPT_OTHER_PLANT_COL", `${path}.otherCol must be 1-5`);
  } else if (condition.kind === "zombie.memory.before") {
    assert(typeof condition.id === "string" && condition.id, "SCRIPT_ZOMBIE_ID", `${path}.id is required`);
    assert(typeof condition.otherId === "string" && condition.otherId, "SCRIPT_OTHER_ZOMBIE_ID", `${path}.otherId is required`);
  } else if (condition.kind.startsWith("plant.")) {
    assert(Number.isInteger(condition.row) && condition.row >= 1 && condition.row <= 5, "SCRIPT_PLANT_ROW", `${path}.row ??? 1-5`);
    assert(Number.isInteger(condition.col) && condition.col >= 1 && condition.col <= 5, "SCRIPT_PLANT_COL", `${path}.col ??? 1-5`);
  } else if (condition.kind.startsWith("zombie.")) {
    assert(typeof condition.id === "string" && condition.id, "SCRIPT_ZOMBIE_ID", `${path}.id ????`);
    if (condition.kind === "zombie.grid.lte" || condition.kind === "zombie.grid.gte") {
      assert(condition.value >= 0 && condition.value <= 9, "SCRIPT_ZOMBIE_GRID", `${path}.value must be between 0 and 9`);
    }
  }
  if (condition.kind.endsWith(".lte") || condition.kind.endsWith(".gte")) {
    assert(Number.isFinite(condition.value), "SCRIPT_CONDITION_VALUE", `${path}.value ?????`);
  }
}

function collectZombieConditionIds(condition, found) {
  if (condition.kind === "all" || condition.kind === "any") condition.conditions.forEach((item) => collectZombieConditionIds(item, found));
  else if (condition.kind === "not") collectZombieConditionIds(condition.condition, found);
  else if (condition.kind.startsWith("zombie.")) {
    found.add(condition.id);
    if (condition.otherId) found.add(condition.otherId);
  }
}

function validateAction(action, path) {
  assert(action && typeof action === "object" && ACTIONS.has(action.op), "SCRIPT_ACTION", `${path}.op ????${action?.op}`);
  if (action.op === "spawn") {
    assert(Array.isArray(action.zombies) && action.zombies.length > 0, "SCRIPT_SPAWN", `${path}.zombies ????`);
    const ids = new Set();
    action.zombies.forEach((zombie, index) => {
      assert(zombie && typeof zombie.id === "string" && zombie.id, "SCRIPT_ZOMBIE_ID", `${path}.zombies[${index}].id ????`);
      assert(!ids.has(zombie.id), "SCRIPT_ZOMBIE_ID", `${path} ??? id ???${zombie.id}`);
      ids.add(zombie.id);
      assert(typeof zombie.type === "string" && zombie.type, "SCRIPT_ZOMBIE_TYPE", `${path}.zombies[${index}].type ????`);
      assert(Number.isInteger(zombie.row) && zombie.row >= 1 && zombie.row <= 5, "SCRIPT_ZOMBIE_ROW", `${path}.zombies[${index}].row ??? 1-5`);
      if (zombie.col !== undefined) {
        const isBungee = ["bungee", "bj", "xt"].includes(zombie.type);
        const validCol = isBungee ? zombie.col >= 1 && zombie.col <= 5 : zombie.col >= 6 && zombie.col <= 9;
        assert(Number.isInteger(zombie.col) && validCol, "SCRIPT_ZOMBIE_COL", `${path}.zombies[${index}].col is invalid for ${zombie.type}`);
      }
    });
    if (action.delayCs !== undefined) assert(Number.isInteger(action.delayCs) && action.delayCs >= 0, "SCRIPT_DELAY", `${path}.delayCs ???????`);
  } else if (action.op === "wait") {
    validateCondition(action.until, `${path}.until`);
    if (action.timeoutCs !== undefined) assert(Number.isInteger(action.timeoutCs) && action.timeoutCs > 0, "SCRIPT_TIMEOUT", `${path}.timeoutCs ??????`);
    if (action.pollCs !== undefined) assert(Number.isInteger(action.pollCs) && action.pollCs > 0, "SCRIPT_POLL", `${path}.pollCs ??????`);
  } else if (action.op === "sleep") {
    assert(Number.isInteger(action.cs) && action.cs >= 0, "SCRIPT_SLEEP", `${path}.cs ???????`);
  } else if (action.op === "mark") {
    assert(typeof action.name === "string" && action.name, "SCRIPT_MARK", `${path}.name ????`);
  }
}

export function validateScript(script) {
  assert(script && typeof script === "object", "SCRIPT_OBJECT", "?????????");
  assert(script.version === 1, "SCRIPT_VERSION", "??????? version=1");
  assert(typeof script.entry === "string" && script.entry, "SCRIPT_ENTRY", "entry ????");
  assert(script.nodes && typeof script.nodes === "object" && !Array.isArray(script.nodes), "SCRIPT_NODES", "nodes ?????");
  assert(script.nodes[script.entry], "SCRIPT_ENTRY", `????????${script.entry}`);
  if (script.meta?.executionTimeoutCs !== undefined) {
    assert(Number.isInteger(script.meta.executionTimeoutCs) && script.meta.executionTimeoutCs > 0, "SCRIPT_TIMEOUT", "meta.executionTimeoutCs must be a positive integer");
  }
  const nodeNames = new Set(Object.keys(script.nodes));
  const zombieIds = new Set();

  for (const [name, node] of Object.entries(script.nodes)) {
    assert(/^[A-Za-z_][A-Za-z0-9_-]*$/.test(name), "SCRIPT_NODE_NAME", `??????${name}`);
    assert(node && typeof node === "object", "SCRIPT_NODE", `?? ${name} ??`);
    assert(Array.isArray(node.actions), "SCRIPT_ACTIONS", `?? ${name}.actions ?????`);
    node.actions.forEach((action, index) => {
      validateAction(action, `nodes.${name}.actions[${index}]`);
      if (action.op === "spawn") for (const zombie of action.zombies) {
        assert(!zombieIds.has(zombie.id), "SCRIPT_ZOMBIE_ID", `???? id ???${zombie.id}`);
        zombieIds.add(zombie.id);
      }
    });
    assert(node.transition && TRANSITIONS.has(node.transition.type), "SCRIPT_TRANSITION", `?? ${name}.transition ??`);
    if (node.maxVisits !== undefined) assert(Number.isInteger(node.maxVisits) && node.maxVisits > 0, "SCRIPT_VISITS", `?? ${name}.maxVisits ??????`);
    const transition = node.transition;
    if (transition.type === "goto") assert(nodeNames.has(transition.target), "SCRIPT_TARGET", `?? ${name} ?????? ${transition.target}`);
    if (transition.type === "branch") {
      validateCondition(transition.condition, `nodes.${name}.transition.condition`);
      assert(nodeNames.has(transition.then), "SCRIPT_TARGET", `?? ${name} then ?????? ${transition.then}`);
      assert(nodeNames.has(transition.else), "SCRIPT_TARGET", `?? ${name} else ?????? ${transition.else}`);
    }
    if (transition.type === "finish") assert(["success", "failure"].includes(transition.result), "SCRIPT_FINISH", `?? ${name} finish.result ??`);
  }
  const referencedZombieIds = new Set();
  for (const node of Object.values(script.nodes)) {
    for (const action of node.actions) if (action.op === "wait") collectZombieConditionIds(action.until, referencedZombieIds);
    if (node.transition.type === "branch") collectZombieConditionIds(node.transition.condition, referencedZombieIds);
  }
  for (const zombieId of referencedZombieIds) assert(zombieIds.has(zombieId), "SCRIPT_ZOMBIE_REFERENCE", `Zombie condition references unknown id: ${zombieId}`);
  validateCycles(script);
  return { valid: true, nodeCount: nodeNames.size, zombieCount: zombieIds.size };
}

function validateCycles(script) {
  const visiting = new Set();
  const visited = new Set();
  const path = [];
  const targets = (node) => node.transition.type === "goto" ? [node.transition.target] : node.transition.type === "branch" ? [node.transition.then, node.transition.else] : [];
  function walk(name) {
    if (visiting.has(name)) {
      const cycle = path.slice(path.indexOf(name));
      assert(cycle.some((nodeName) => (script.nodes[nodeName].maxVisits ?? 1) > 1), "SCRIPT_UNBOUNDED_LOOP", `????????${[...cycle, name].join(" -> ")}`);
      return;
    }
    if (visited.has(name)) return;
    visiting.add(name); path.push(name);
    for (const target of targets(script.nodes[name])) walk(target);
    path.pop(); visiting.delete(name); visited.add(name);
  }
  walk(script.entry);
}

export function scriptTemplate() {
  return {
    version: 1,
    entry: "start",
    nodes: {
      start: { actions: [{ op: "spawn", zombies: [{ id: "z1", type: "bucket", row: 1 }] }], transition: { type: "goto", target: "wait_goal" } },
      wait_goal: { actions: [{ op: "wait", until: { kind: "goal.reached" }, timeoutCs: 6000, pollCs: 5 }], transition: { type: "branch", condition: { kind: "goal.reached" }, then: "success", else: "failure" } },
      success: { actions: [], transition: { type: "finish", result: "success" } },
      failure: { actions: [], transition: { type: "finish", result: "failure", reason: "?????????" } }
    }
  };
}
