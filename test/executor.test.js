import fs from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { parseFormation } from "../src/domain/formation.js";
import { createPlantTimingTracker, executeScript, runTrials } from "../src/domain/executor.js";
import { SimulatorAdapter } from "../src/adapters/simulator.js";

const formation = parseFormation(fs.readFileSync("examples/demo-formation.txt", "utf8"));
const script = fs.readFileSync("examples/demo-script.json", "utf8");

test("plant timing tracker marks the cooldown reset as slowest attack timing", () => {
  const track = createPlantTimingTracker();
  const plant = { row: 1, col: 1, alive: true, canAttack: true, maxGenerateCountdownCs: 150, launchCountdownCs: 0, memoryAddress: 1000 };
  track({ timeCs: 10, plants: [{ ...plant, generateCountdownCs: 1 }] });
  const reset = track({ timeCs: 11, plants: [{ ...plant, generateCountdownCs: 146 }] });
  assert.equal(reset.plants[0].attackSlowest, true);
  const sameFrame = track({ timeCs: 11, plants: [{ ...plant, generateCountdownCs: 146 }] });
  assert.equal(sameFrame.plants[0].attackSlowest, true);
  const next = track({ timeCs: 12, plants: [{ ...plant, generateCountdownCs: 145 }] });
  assert.equal(next.plants[0].attackSlowest, false);
});

test("plant timing tracker reads its cs thresholds from config", () => {
  const track = createPlantTimingTracker({ attackCooldownReadyCs: 3, attackCooldownRandomWindowCs: 20 });
  const plant = { row: 1, col: 1, alive: true, canAttack: true, maxGenerateCountdownCs: 150, launchCountdownCs: 0, memoryAddress: 1001 };
  track({ timeCs: 20, plants: [{ ...plant, generateCountdownCs: 3 }] });
  const reset = track({ timeCs: 21, plants: [{ ...plant, generateCountdownCs: 131 }] });
  assert.equal(reset.plants[0].attackSlowest, true);
});

test("??????????????", async () => {
  const result = await executeScript({ formation, script, adapter: new SimulatorAdapter(1) });
  assert.equal(result.success, true);
  assert.equal(result.sunSpent, 175);
  assert.deepEqual(result.targetRowsCompleted, [1]);
});

test("verified sun cost includes the full IZE sunflower refund while minimum sun uses the lowest balance", async () => {
  const sunflowerFormation = parseFormation("1\n500\nh h 0 0 0\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0");
  const adapter = {
    async start() {},
    async snapshot() { return { timeCs: 10, sun: 300, plants: [], zombies: [], goalReached: true, targetRowsCompleted: [1] }; },
    async close() {}
  };
  const finishImmediately = { version: 1, entry: "success", nodes: { success: { actions: [], transition: { type: "finish", result: "success" } } } };
  const result = await executeScript({ formation: sunflowerFormation, script: finishImmediately, adapter, requireGoal: false, advanceRoundOnSuccess: false });
  assert.equal(result.sunSpent, 600);
  assert.equal(result.minInitialSun, 200);
});

test("visual sunflower remaining-sun condition is evaluated during node scheduling", async () => {
  const visualFormation = parseFormation("1\n500\nh 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0");
  let spawned = false;
  const adapter = {
    async start() {},
    async snapshot() {
      return {
        timeCs: 10,
        sun: 500,
        plants: [{ code: "h", row: 1, col: 1, hp: 159, alive: true }],
        zombies: spawned ? [{ id: "n1_z1", alive: false }] : [],
        goalReached: spawned,
        targetRowsCompleted: spawned ? [1] : []
      };
    },
    async spawn() { spawned = true; return { ok: true, cost: 50 }; },
    async step() {},
    async close() {}
  };
  const visualScript = {
    version: 1,
    entry: "success",
    meta: { editor: "aize-visual-v1", executionTimeoutCs: 100, visualNodes: [{ id: "n1", zombieType: "imp", row: 1, col: 6, conditionRows: [[{ kind: "plant_ize_sun_remaining_lte", plantRow: 1, plantCol: 1, value: 100 }]], sunThreshold: 50 }] },
    nodes: { success: { actions: [], transition: { type: "finish", result: "success" } } }
  };
  const result = await executeScript({ formation: visualFormation, script: visualScript, adapter, requireGoal: true, advanceRoundOnSuccess: false });
  assert.equal(result.success, true);
  assert.equal(spawned, true);
});

test("????????", async () => {
  const lowSun = structuredClone(formation); lowSun.initialSun = 10;
  const result = await executeScript({ formation: lowSun, script, adapter: new SimulatorAdapter(1) });
  assert.equal(result.success, false);
  assert.equal(result.failureReason.includes("10"), true);
});

test("?????? 99% ????", async () => {
  const summary = await runTrials({ formation, script, trials: 10, adapterFactory: (seed) => new SimulatorAdapter(seed) });
  assert.equal(summary.accepted, true);
  assert.equal(summary.successRate, 1);
});

test("reused batch adapter resets sun from the formation before every trial", async () => {
  const starts = [];
  let advanceCalls = 0;
  const adapter = {
    timeCs: 0,
    sun: 0,
    async start(inputFormation) { this.timeCs = 0; this.sun = inputFormation.initialSun; starts.push(this.sun); return { ok: true }; },
    async snapshot() { return { timeCs: this.timeCs, sun: this.sun, plants: [], zombies: [], goalReached: true, targetRowsCompleted: [] }; },
    async step(cs) { this.timeCs += cs; },
    async advanceRound() { advanceCalls += 1; return { ok: true, completedRound: 1, nextRound: 2, nextBoardBrains: 5, giftDue: false, giftClaimed: true }; },
    async close() {}
  };
  const finishImmediately = { version: 1, entry: "success", nodes: { success: { actions: [], transition: { type: "finish", result: "success" } } } };
  const batchFormation = structuredClone(formation);
  batchFormation.initialSun = 4321;
  const summary = await runTrials({ formation: batchFormation, script: finishImmediately, trials: 3, reuseAdapter: true, requireGoal: false, adapterFactory: () => adapter });
  assert.deepEqual(starts, [4321, 4321, 4321]);
  assert.equal(advanceCalls, 0);
  assert.equal(summary.successRate, 1);
});

test("batch visual polling combines ordinary frame steps into one RPC", async () => {
  const deltas = [];
  const adapter = {
    timeCs: 0,
    async start() { this.timeCs = 0; },
    async snapshot() { return { timeCs: this.timeCs, sun: 500, plants: [], zombies: [], goalReached: this.timeCs >= 40, targetRowsCompleted: this.timeCs >= 40 ? [1] : [] }; },
    async stepAndSnapshot(cs) { deltas.push(cs); this.timeCs += cs; return this.snapshot(); },
    async close() {}
  };
  const pendingBranch = visualScript([{ id: "n1", zombieType: "imp", row: 1, col: 6, trigger: "plant_alive", plantRow: 5, plantCol: 5 }]);
  const summary = await runTrials({ formation, script: pendingBranch, trials: 1, minSuccessRate: 1, sharedAdapter: adapter, closeSharedAdapter: false });
  assert.equal(summary.accepted, true);
  assert.deepEqual(deltas, [20, 20]);
});

test("batch verification stops once the requested success rate is impossible", async () => {
  let starts = 0;
  const adapter = {
    async start() { starts += 1; },
    async snapshot() { return { timeCs: 0, sun: 500, plants: [], zombies: [], goalReached: false, targetRowsCompleted: [] }; },
    async close() {}
  };
  const rejected = { version: 1, entry: "failure", nodes: { failure: { actions: [], transition: { type: "finish", result: "failure", reason: "rejected" } } } };
  const summary = await runTrials({ formation, script: rejected, trials: 200, minSuccessRate: 0.98, sharedAdapter: adapter, closeSharedAdapter: false, requireGoal: false });
  assert.equal(summary.accepted, false);
  assert.equal(summary.trials, 5);
  assert.equal(summary.requestedTrials, 200);
  assert.equal(starts, 5);
});

test("single execution can succeed after placement while verification still requires the goal", async () => {
  const placementOnly = {
    version: 1,
    entry: "spawn",
    nodes: {
      spawn: {
        actions: [{ op: "spawn", zombies: [{ id: "z1", type: "imp", row: 4, col: 6 }] }],
        transition: { type: "goto", target: "success" }
      },
      success: { actions: [], transition: { type: "finish", result: "success" } }
    }
  };

  const execution = await executeScript({ formation, script: placementOnly, adapter: new SimulatorAdapter(1), requireGoal: false });
  assert.equal(execution.success, true);
  assert.equal(execution.sunSpent > 0, true);

  const verification = await executeScript({ formation, script: placementOnly, adapter: new SimulatorAdapter(1), requireGoal: true });
  assert.equal(verification.success, false);
  assert.equal(verification.failureReason, "Script finished before reaching the goal");
});

test("spawn waits for enough sun before placing zombies", async () => {
  const waitingFormation = structuredClone(formation);
  waitingFormation.initialSun = 25;
  const snapshots = [];
  const adapter = {
    timeCs: 0,
    sun: 25,
    async start() {},
    async step() { this.timeCs += 1; this.sun += 25; },
    async snapshot() { const value = { timeCs: this.timeCs, sun: this.sun, goalReached: false }; snapshots.push(value); return value; },
    async spawn(zombies) { assert.equal(this.sun >= 75, true); this.sun -= 75; return { ok: true, zombies }; },
    async close() {}
  };
  const placementOnly = {
    version: 1,
    entry: "spawn",
    nodes: {
      spawn: { actions: [{ op: "spawn", zombies: [{ id: "z1", type: "cone", row: 1, col: 6 }] }], transition: { type: "goto", target: "success" } },
      success: { actions: [], transition: { type: "finish", result: "success" } }
    }
  };
  const result = await executeScript({ formation: waitingFormation, script: placementOnly, adapter, requireGoal: false });
  assert.equal(result.success, true);
  assert.equal(result.sunRemaining, 0);
  assert.equal(snapshots.some((snapshot) => snapshot.sun === 75), true);
  assert.equal(result.trace.some((item) => item.waitForSun === 75), true);
});

test("spawn fails after the default sun wait times out", async () => {
  const lowSun = structuredClone(formation);
  lowSun.initialSun = 25;
  const placementOnly = {
    version: 1,
    entry: "spawn",
    nodes: {
      spawn: { actions: [{ op: "spawn", zombies: [{ id: "z1", type: "cone", row: 1, col: 6 }] }], transition: { type: "finish", result: "success" } }
    }
  };
  const result = await executeScript({ formation: lowSun, script: placementOnly, adapter: new SimulatorAdapter(1), requireGoal: false, spawnSunTimeoutCs: 3 });
  assert.equal(result.success, false);
  assert.equal(result.failureReason, "Timed out waiting for sun: need 75, current 25");
});

test("execution enforces a wall-clock timeout", async () => {
  const placementOnly = {
    version: 1,
    entry: "wait",
    nodes: {
      wait: { actions: [{ op: "wait", until: { kind: "sun.gte", value: 9999 }, timeoutCs: 100, pollCs: 1 }], transition: { type: "finish", result: "success" } }
    }
  };
  const adapter = new SimulatorAdapter(1);
  const result = await executeScript({ formation, script: placementOnly, adapter, requireGoal: false, maxWallTimeMs: -1 });
  assert.equal(result.success, false);
  assert.equal(result.failureReason, "Execution exceeded -1ms wall time");
});

function visualScript(visualNodes, executionTimeoutCs = 60000) {
  return {
    version: 1,
    entry: "success",
    meta: { editor: "aize-visual-v1", executionTimeoutCs, visualNodes },
    nodes: { success: { actions: [], transition: { type: "finish", result: "success" } } }
  };
}

function priorityAdapter(initialSun, sunPerStep = 0) {
  return {
    timeCs: 0,
    sun: initialSun,
    spawns: [],
    zombies: [],
    async start() {},
    async step(cs) { this.timeCs += cs; this.sun += sunPerStep * cs; },
    async snapshot() { return { timeCs: this.timeCs, sun: this.sun, goalReached: false, plants: [], zombies: this.zombies }; },
    async spawn(zombies) {
      const costs = { imp: 50, cone: 75, bucket: 125, digger: 125 };
      const cost = zombies.reduce((sum, zombie) => sum + costs[zombie.type], 0);
      assert.equal(this.sun >= cost, true);
      this.sun -= cost;
      this.spawns.push(zombies.map((zombie) => zombie.id));
      this.zombies.push(...zombies.map((zombie) => ({ ...zombie, alive: true, hp: 100, spawnedAtCs: this.timeCs })));
      return { ok: true, zombies };
    },
    async close() {}
  };
}

test("visual executor gives the upper eligible node priority", async () => {
  const adapter = priorityAdapter(75, 50);
  const visualNodes = [
    { id: "n1", zombieType: "cone", row: 1, col: 6, trigger: "immediate" },
    { id: "n2", zombieType: "imp", row: 2, col: 6, trigger: "immediate" }
  ];
  const currentFormation = structuredClone(formation);
  currentFormation.initialSun = 75;
  const result = await executeScript({ formation: currentFormation, script: visualScript(visualNodes), adapter, requireGoal: false });
  assert.equal(result.success, true);
  assert.deepEqual(adapter.spawns[0], ["n1_z1"]);
  assert.deepEqual(adapter.spawns[1], ["n2_z1"]);
});

test("visual executor succeeds immediately when the goal is reached with optional nodes pending", async () => {
  const adapter = priorityAdapter(125);
  adapter.snapshot = async function snapshot() {
    return {
      timeCs: this.timeCs,
      sun: this.sun,
      goalReached: this.timeCs >= 2,
      targetRowsCompleted: this.timeCs >= 2 ? [1] : [],
      plants: [],
      zombies: this.zombies
    };
  };
  const visualNodes = [
    { id: "n1", zombieType: "imp", row: 1, col: 6, trigger: "immediate" },
    { id: "n2", zombieType: "cone", row: 1, col: 6, trigger: "plant_alive", plantRow: 5, plantCol: 5 }
  ];
  const result = await executeScript({ formation, script: visualScript(visualNodes), adapter, requireGoal: true, advanceRoundOnSuccess: false });
  assert.equal(result.success, true);
  assert.deepEqual(result.targetRowsCompleted, [1]);
  assert.deepEqual(adapter.spawns, [["n1_z1"]]);
  assert.equal(adapter.timeCs, 2);
});

test("visual executor places a node when the referenced zombie reaches X", async () => {
  const adapter = priorityAdapter(125);
  adapter.snapshot = async function snapshot() {
    return {
      timeCs: this.timeCs,
      sun: this.sun,
      goalReached: false,
      plants: [],
      zombies: this.zombies.map((zombie) => ({ ...zombie, x: zombie.id === "n1_z1" ? 420 : 600 }))
    };
  };
  const visualNodes = [
    { id: "n1", zombieType: "imp", row: 1, col: 6, conditionRows: [] },
    { id: "n2", zombieType: "imp", row: 1, col: 6, conditionRows: [[{ kind: "node_x_lte", reference: "n1", value: 420 }]] }
  ];
  const currentFormation = structuredClone(formation);
  currentFormation.initialSun = 125;
  const result = await executeScript({ formation: currentFormation, script: visualScript(visualNodes), adapter, requireGoal: false });
  assert.equal(result.success, true);
  assert.deepEqual(adapter.spawns, [["n1_z1"], ["n2_z1"]]);
});

test("precise digger waits for removed metal and the timing-table countdown", async () => {
  const adapter = priorityAdapter(500);
  adapter.snapshot = async function snapshot() {
    return {
      timeCs: this.timeCs,
      sun: this.sun,
      goalReached: false,
      targetRowsCompleted: [],
      plants: [{ code: "c", row: 1, col: 1, alive: true, stateCountdownCs: this.timeCs === 1 ? 600 : this.timeCs >= 2 ? 587 : 0 }],
      zombies: this.zombies.map((zombie) => ({ ...zombie, alive: true, hasMetal: zombie.id === "n1_z1" ? this.timeCs < 1 : true }))
    };
  };
  const visualNodes = [
    { id: "n1", zombieType: "bucket", row: 1, col: 6, trigger: "immediate" },
    { id: "n2", nodeMode: "precise_digger", zombieType: "digger", row: 1, col: 8, emergeCol: 3, precisePrevious: "n1" }
  ];
  const result = await executeScript({ formation, script: visualScript(visualNodes, 20), adapter, requireGoal: false });
  assert.equal(result.success, true);
  assert.deepEqual(adapter.spawns, [["n1_z1"], ["n2_z1"]]);
  assert.equal(adapter.timeCs, 2);
});

test("precise digger delay starts when the previous zombie loses its metal", async () => {
  const adapter = priorityAdapter(500);
  adapter.snapshot = async function snapshot() {
    return {
      timeCs: this.timeCs,
      sun: this.sun,
      goalReached: false,
      plants: [{ code: "c", alive: true, stateCountdownCs: this.timeCs >= 2 ? 587 : this.timeCs === 1 ? 600 : 0 }],
      zombies: this.zombies.map((zombie) => ({ ...zombie, alive: true, hasMetal: zombie.id === "n1_z1" ? this.timeCs < 1 : true }))
    };
  };
  const visualNodes = [
    { id: "n1", zombieType: "bucket", row: 1, col: 6, trigger: "immediate" },
    { id: "n2", nodeMode: "precise_digger", zombieType: "digger", row: 1, col: 8, emergeCol: 3, precisePrevious: "n1", placementDelayCs: 3 }
  ];
  const result = await executeScript({ formation, script: visualScript(visualNodes, 20), adapter, requireGoal: false });
  assert.equal(result.success, true);
  assert.equal(adapter.timeCs, 4);
});

test("precise digger does not trigger on an inactive zero countdown", async () => {
  const adapter = priorityAdapter(500);
  adapter.snapshot = async function snapshot() {
    return {
      timeCs: this.timeCs,
      sun: this.sun,
      goalReached: false,
      plants: [{ code: "c", alive: true, stateCountdownCs: 0 }],
      zombies: this.zombies.map((zombie) => ({ ...zombie, alive: true, hasMetal: false }))
    };
  };
  const visualNodes = [
    { id: "n1", zombieType: "bucket", row: 1, col: 6, trigger: "immediate" },
    { id: "n2", nodeMode: "precise_digger", zombieType: "digger", row: 1, col: 8, emergeCol: 3, precisePrevious: "n1" }
  ];
  const result = await executeScript({ formation, script: visualScript(visualNodes, 3), adapter, requireGoal: false });
  assert.equal(result.success, false);
  assert.deepEqual(adapter.spawns, [["n1_z1"]]);
});

test("loop node respawns after death until its row-completed condition is met", async () => {
  const adapter = priorityAdapter(500);
  adapter.snapshot = async function snapshot() {
    return {
      timeCs: this.timeCs,
      sun: this.sun,
      goalReached: false,
      targetRowsCompleted: this.timeCs >= 3 ? [5] : [],
      plants: [],
      zombies: this.zombies.map((zombie) => ({ ...zombie, alive: this.timeCs - zombie.spawnedAtCs < 1 }))
    };
  };
  const visualNodes = [{
    id: "n1",
    nodeMode: "loop",
    zombieType: "imp",
    row: 5,
    col: 6,
    trigger: "immediate",
    terminationCondition: { kind: "row_completed", row: 5 }
  }];
  const result = await executeScript({ formation, script: visualScript(visualNodes, 20), adapter, requireGoal: false });
  assert.equal(result.success, true);
  assert.deepEqual(adapter.spawns, [["n1_z1"], ["n1_loop_2"], ["n1_loop_3"]]);
  assert.equal(adapter.timeCs, 3);
});

test("loop node stops after death when sun is insufficient for another zombie", async () => {
  const adapter = priorityAdapter(100);
  adapter.snapshot = async function snapshot() {
    return {
      timeCs: this.timeCs,
      sun: this.sun,
      goalReached: false,
      targetRowsCompleted: [],
      plants: [],
      zombies: this.zombies.map((zombie) => ({ ...zombie, alive: this.timeCs - zombie.spawnedAtCs < 1 }))
    };
  };
  const visualNodes = [{ id: "n1", nodeMode: "loop", zombieType: "imp", row: 1, col: 6, trigger: "immediate", terminationCondition: { kind: "row_completed", row: 1 } }];
  const result = await executeScript({ formation, script: visualScript(visualNodes, 20), adapter, requireGoal: false });
  assert.equal(result.success, true);
  assert.deepEqual(adapter.spawns, [["n1_z1"], ["n1_loop_2"]]);
  assert.equal(result.sunRemaining, 0);
});

test("bundled nodes use the first condition and wait for total sun", async () => {
  const adapter = priorityAdapter(100, 25);
  const visualNodes = [
    { id: "n1", zombieType: "cone", row: 1, col: 6, trigger: "immediate" },
    { id: "n2", zombieType: "imp", row: 2, col: 6, trigger: "plant_alive", plantRow: 5, plantCol: 5, bundleWithPrevious: true }
  ];
  const currentFormation = structuredClone(formation);
  currentFormation.initialSun = 100;
  const result = await executeScript({ formation: currentFormation, script: visualScript(visualNodes), adapter, requireGoal: false });
  assert.equal(result.success, true);
  assert.equal(adapter.timeCs, 1);
  assert.deepEqual(adapter.spawns, [["n1_z1", "n2_z1"]]);
});

test("visual condition rows require every condition inside one row", async () => {
  const adapter = priorityAdapter(500);
  adapter.snapshot = async function snapshot() {
    const plants = [{ row: 1, col: 1, alive: true, hp: 100 }];
    if (this.timeCs >= 2) plants.push({ row: 1, col: 2, alive: true, hp: 100 });
    return { timeCs: this.timeCs, sun: this.sun, goalReached: false, plants, zombies: this.zombies };
  };
  const visualNodes = [{
    id: "n1",
    zombieType: "imp",
    row: 1,
    col: 6,
    conditionRows: [[
      { kind: "plant_alive", plantRow: 1, plantCol: 1 },
      { kind: "plant_alive", plantRow: 1, plantCol: 2 }
    ]],
    sunThreshold: null
  }];
  const result = await executeScript({ formation, script: visualScript(visualNodes, 20), adapter, requireGoal: false });
  assert.equal(result.success, true);
  assert.equal(adapter.timeCs, 2);
});

test("visual condition rows use OR while sun remains globally required", async () => {
  const adapter = priorityAdapter(100, 25);
  adapter.snapshot = async function snapshot() {
    return {
      timeCs: this.timeCs,
      sun: this.sun,
      goalReached: false,
      plants: [{ row: 2, col: 1, alive: true, hp: 100 }],
      zombies: this.zombies
    };
  };
  const visualNodes = [{
    id: "n1",
    zombieType: "imp",
    row: 1,
    col: 6,
    conditionRows: [
      [{ kind: "plant_alive", plantRow: 1, plantCol: 1 }],
      [{ kind: "plant_alive", plantRow: 2, plantCol: 1 }]
    ],
    sunThreshold: 150
  }];
  const result = await executeScript({ formation, script: visualScript(visualNodes, 20), adapter, requireGoal: false });
  assert.equal(result.success, true);
  assert.equal(adapter.timeCs, 2);
});

test("visual execution timeout applies to the whole run", async () => {
  const adapter = priorityAdapter(500);
  const visualNodes = [{ id: "n1", zombieType: "imp", row: 1, col: 6, trigger: "plant_alive", plantRow: 1, plantCol: 1 }];
  const result = await executeScript({ formation, script: visualScript(visualNodes, 3), adapter, requireGoal: false });
  assert.equal(result.success, false);
  assert.equal(result.failureReason, "Execution exceeded 3cs");
});

test("placement delay rechecks the condition and rearms after failure", async () => {
  const adapter = priorityAdapter(500);
  adapter.snapshot = async function snapshot() {
    const plantAlive = this.timeCs < 2 || this.timeCs >= 3;
    return {
      timeCs: this.timeCs,
      sun: this.sun,
      goalReached: false,
      plants: plantAlive ? [{ row: 1, col: 1, alive: true, hp: 100 }] : [],
      zombies: this.zombies
    };
  };
  const visualNodes = [{
    id: "n1",
    zombieType: "imp",
    row: 1,
    col: 6,
    trigger: "plant_alive",
    plantRow: 1,
    plantCol: 1,
    placementDelayCs: 2
  }];
  const result = await executeScript({ formation, script: visualScript(visualNodes, 20), adapter, requireGoal: false });
  assert.equal(result.success, true);
  assert.equal(adapter.timeCs, 5);
  assert.deepEqual(adapter.spawns, [["n1_z1"]]);
});

test("visual execution waits until every selected target row is completed", async () => {
  const adapter = priorityAdapter(500);
  adapter.snapshot = async function snapshot() {
    const targetRowsCompleted = this.timeCs >= 2 ? [1, 3, 5] : this.timeCs >= 1 ? [1, 3] : [];
    return {
      timeCs: this.timeCs,
      sun: this.sun,
      plants: [],
      zombies: this.zombies,
      targetRowsCompleted,
      goalReached: targetRowsCompleted.length === 3
    };
  };
  const selectedFormation = structuredClone(formation);
  selectedFormation.targetRows = [1, 3, 5];
  const visualNodes = [{ id: "n1", zombieType: "imp", row: 1, col: 6, trigger: "immediate" }];
  const result = await executeScript({ formation: selectedFormation, script: visualScript(visualNodes, 20), adapter });
  assert.equal(result.success, true);
  assert.equal(result.durationCs, 2);
  assert.deepEqual(result.targetRowsCompleted, [1, 3, 5]);
});

test("visual execution fails when all placed zombies die before selected targets complete", async () => {
  const adapter = priorityAdapter(500);
  adapter.snapshot = async function snapshot() {
    return {
      timeCs: this.timeCs,
      sun: this.sun,
      plants: [],
      zombies: this.zombies.map((zombie) => ({ ...zombie, alive: this.timeCs < 1 })),
      targetRowsCompleted: [1, 3],
      goalReached: false
    };
  };
  const selectedFormation = structuredClone(formation);
  selectedFormation.targetRows = [1, 3, 5];
  const visualNodes = [{ id: "n1", zombieType: "imp", row: 1, col: 6, trigger: "immediate" }];
  const result = await executeScript({ formation: selectedFormation, script: visualScript(visualNodes, 20), adapter });
  assert.equal(result.success, false);
  assert.match(result.failureReason, /selected target rows/);
});

test("plant-only placement preserves the current sun", async () => {
  const adapter = new SimulatorAdapter(1);
  await adapter.start(formation);
  adapter.sun = 321;
  const editedFormation = structuredClone(formation);
  editedFormation.initialSun = 9999;
  editedFormation.plants = Array.from({ length: 5 }, () => Array(5).fill("h"));
  const result = await adapter.placePlants(editedFormation);
  const snapshot = await adapter.snapshot();
  assert.equal(result.sun, 321);
  assert.equal(snapshot.sun, 321);
  assert.equal(snapshot.plants.length, 25);
});

test("simulator can replace current sun with the configured initial sun", async () => {
  const adapter = new SimulatorAdapter(1);
  await adapter.start(formation);
  adapter.sun = 25;
  const result = await adapter.setSun(150);
  const snapshot = await adapter.snapshot();
  assert.deepEqual(result, { ok: true, sun: 150 });
  assert.equal(snapshot.sun, 150);
});

test("execution applies runtime preferences after the board is initialized", async () => {
  const calls = [];
  const adapter = {
    async start() { calls.push("start"); },
    async snapshot() { return { timeCs: 0, sun: 100, plants: [], zombies: [], goalReached: true, targetRowsCompleted: [1] }; },
    async close() {}
  };
  const finishImmediately = { version: 1, entry: "success", nodes: { success: { actions: [], transition: { type: "finish", result: "success" } } } };
  await executeScript({ formation: parseFormation("1\n100\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0"), script: finishImmediately, adapter, requireGoal: false, advanceRoundOnSuccess: false, afterStart: async () => calls.push("preferences") });
  assert.deepEqual(calls, ["start", "preferences"]);
});

test("current-field execution attaches without resetting the game board", async () => {
  const calls = [];
  const adapter = {
    async start() { calls.push("start"); },
    async attach() { calls.push("attach"); },
    async snapshot() { return { timeCs: 10, sun: 100, plants: [], zombies: [], goalReached: true, targetRowsCompleted: [1] }; },
    async close() {}
  };
  const finishImmediately = { version: 1, entry: "success", nodes: { success: { actions: [], transition: { type: "finish", result: "success" } } } };
  await executeScript({ formation: parseFormation("1\n100\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0"), script: finishImmediately, adapter, requireGoal: false, advanceRoundOnSuccess: false, initializeField: false });
  assert.deepEqual(calls, ["attach"]);
});

test("simulator exposes game speed settings from 1x to 10x", async () => {
  const adapter = new SimulatorAdapter(1);
  const result = await adapter.setGameSpeed(7);
  assert.equal(result.multiplier, 7);
  assert.equal(result.frameDurationMs, 1);
  assert.equal(result.actualMultiplier, 10);
  await assert.rejects(() => adapter.setGameSpeed(11), /1-10/);
});
