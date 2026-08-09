import { performance } from "node:perf_hooks";
import { AppError } from "./errors.js";
import { evaluateCondition } from "./conditions.js";
import { parseScript } from "./language.js";
import { zombieBatchCost } from "./zombies.js";

const DEFAULT_PRECISE_DIGGER_TIMING_CS = {
  "6": { "1": 587, "2": 470, "3": 352, "4": 235, "5": 117 },
  "7": { "1": 704, "2": 587, "3": 470, "4": 352, "5": 235 },
  "8": { "1": 822, "2": 704, "3": 587, "4": 470, "5": 352 },
  "9": { "1": 939, "2": 822, "3": 704, "4": 587, "5": 470 }
};

export async function executeScript({ formation, script: input, adapter, maxTimeCs, maxWallTimeMs, closeAdapter = true, requireGoal = true, spawnSunTimeoutCs, timingConfig = {}, advanceRoundOnSuccess = true, goalPollCs = 1, visualPollCs = 1, afterStart, initializeField = true }) {
  const script = parseScript(input);
  const configuredExecutionTimeoutCs = timingConfig.executionTimeoutCs ?? 60000;
  const executionTimeoutCs = script.meta?.executionTimeoutCs ?? maxTimeCs ?? configuredExecutionTimeoutCs;
  const wallTimeoutMs = maxWallTimeMs ?? executionTimeoutCs * 10 + 10000;
  const started = performance.now();
  const visits = new Map();
  const trace = [];
  let current = script.entry;
  let minSun = formation.initialSun;
  let failureReason = null;
  const trackPlantTiming = createPlantTimingTracker(timingConfig);
  const snapshotNow = async () => trackPlantTiming(await adapter.snapshot());
  const stepAndSnapshot = async (cs) => {
    if (typeof adapter.stepAndSnapshot === "function") return trackPlantTiming(await adapter.stepAndSnapshot(cs));
    await adapter.step(cs);
    return snapshotNow();
  };

  if (initializeField) await adapter.start(formation);
  else {
    if (typeof adapter.attach !== "function") throw new AppError("ADAPTER_ATTACH", "The selected backend cannot execute on the current field", 500);
    await adapter.attach(formation);
  }
  if (afterStart) await afterStart(adapter);
  const initialSnapshot = await snapshotNow();
  if (!initializeField) formation.initialSun = initialSnapshot.sun;
  minSun = initialSnapshot.sun;
  const initialTimeCs = initialSnapshot.timeCs;
  const executionElapsedCs = (snapshot) => Math.max(0, snapshot.timeCs - initialTimeCs);
  const exceededGlobalLimit = (snapshot) => {
    if (executionElapsedCs(snapshot) > executionTimeoutCs) {
      failureReason = `Execution exceeded ${executionTimeoutCs}cs`;
      return true;
    }
    if (performance.now() - started > wallTimeoutMs) {
      failureReason = `Execution exceeded ${wallTimeoutMs}ms wall time`;
      return true;
    }
    return false;
  };
  try {
    if (script.meta?.editor === "aize-visual-v1" && Array.isArray(script.meta.visualNodes)) {
      const pending = groupVisualNodes(script.meta.visualNodes);
      const placed = new Set();
      let scheduledSnapshot = null;
      while (pending.length && !failureReason) {
        const snapshot = scheduledSnapshot ?? await snapshotNow();
        scheduledSnapshot = null;
        minSun = Math.min(minSun, snapshot.sun);
        if (exceededGlobalLimit(snapshot)) break;
        if (requireGoal && snapshot.goalReached) break;
        for (const group of pending) {
          const preciseNode = group.nodes[0];
          if (preciseNode.nodeMode !== "precise_digger" || group.preciseMetalRemovedAtCs !== null) continue;
          const previousZombie = snapshot.zombies.find((zombie) => zombie.id === `${preciseNode.precisePrevious}_z1`);
          if (previousZombie?.alive && previousZombie.hasMetal === false) group.preciseMetalRemovedAtCs = snapshot.timeCs;
        }
        let loopCompleted = false;
        for (let index = 0; index < pending.length; index += 1) {
          const group = pending[index];
          const loopNode = group.nodes[0];
          if (loopNode.nodeMode !== "loop" || !group.loopZombieId) continue;
          const currentZombie = snapshot.zombies.find((zombie) => zombie.id === group.loopZombieId);
          if (currentZombie?.alive) continue;
          const requiredSun = visualGroupRequiredSun(group.nodes);
          if (visualTerminationReady(loopNode.terminationCondition, snapshot, placed) || snapshot.sun < requiredSun) {
            placed.add(loopNode.id);
            trace.push({ timeCs: snapshot.timeCs, node: loopNode.id, loopStopped: true, reason: snapshot.sun < requiredSun ? "sun" : "condition" });
            pending.splice(index, 1);
            loopCompleted = true;
            break;
          }
          group.loopZombieId = null;
          group.readySinceCs = null;
        }
        if (loopCompleted) continue;
        let eligibleIndex = -1;
        let priorityDelayPending = false;
        for (let index = 0; index < pending.length; index += 1) {
          const group = pending[index];
          const requiredSun = visualGroupRequiredSun(group.nodes);
          const visualNode = group.nodes[0];
          if (visualNode.nodeMode === "loop" && group.loopZombieId) continue;
          const repeatReady = visualNode.nodeMode === "loop" && group.loopSpawnCount > 0;
          const customSunReady = visualNode.sunThreshold === null || visualNode.sunThreshold === undefined || snapshot.sun >= Number(visualNode.sunThreshold);
          const ready = (repeatReady ? customSunReady : visualNodeReady(visualNode, snapshot, placed, timingConfig)) && snapshot.sun >= requiredSun;
          if (!ready) {
            if (visualNode.nodeMode !== "precise_digger") group.readySinceCs = null;
            continue;
          }
          if (visualNode.nodeMode === "precise_digger") group.readySinceCs = group.preciseMetalRemovedAtCs ?? snapshot.timeCs;
          else group.readySinceCs ??= snapshot.timeCs;
          const placementDelayCs = group.nodes[0].placementDelayCs ?? timingConfig.defaultPlacementDelayCs ?? 0;
          if (snapshot.timeCs - group.readySinceCs < placementDelayCs) {
            priorityDelayPending = true;
            break;
          }
          eligibleIndex = index;
          break;
        }
        if (eligibleIndex < 0) {
          if (priorityDelayPending) trace.push({ timeCs: snapshot.timeCs, delayPending: true });
          scheduledSnapshot = await stepAndSnapshot(visualPollingStepCs(pending, visualPollCs));
          continue;
        }
        const visualGroup = pending[eligibleIndex].nodes;
        const pendingGroup = pending[eligibleIndex];
        const loopNode = visualGroup[0].nodeMode === "loop" ? visualGroup[0] : null;
        const nextLoopCount = loopNode ? pendingGroup.loopSpawnCount + 1 : 0;
        const zombies = visualGroup.map((visualNode) => ({ id: loopNode ? (nextLoopCount === 1 ? `${visualNode.id}_z1` : `${visualNode.id}_loop_${nextLoopCount}`) : `${visualNode.id}_z1`, type: visualNode.zombieType, row: visualNode.row, col: visualNode.col }));
        trace.push({ timeCs: snapshot.timeCs, nodes: visualGroup.map((node) => node.id), priority: eligibleIndex, visual: true });
        const spawnResult = await adapter.spawn(zombies);
        if (!spawnResult.ok) {
          failureReason = spawnResult.reason ?? "Insufficient sun or invalid zombie placement";
          break;
        }
        visualGroup.forEach((visualNode) => placed.add(visualNode.id));
        if (loopNode) {
          pendingGroup.loopSpawnCount = nextLoopCount;
          pendingGroup.loopZombieId = zombies[0].id;
          pendingGroup.readySinceCs = null;
        } else pending.splice(eligibleIndex, 1);
      }
      let snapshot = await snapshotNow();
      if (failureReason) return makeResult(false, failureReason, snapshot, minSun, formation, started, trace);
      while (requireGoal && !snapshot.goalReached && !failureReason) {
        const zombies = snapshot.zombies ?? [];
        if (placed.size && zombies.length && zombies.every((zombie) => !zombie.alive)) {
          failureReason = "All placed zombies died before the selected target rows were completed";
          break;
        }
        await adapter.step(goalPollCs);
        snapshot = await snapshotNow();
        minSun = Math.min(minSun, snapshot.sun);
        exceededGlobalLimit(snapshot);
      }
      if (failureReason) return makeResult(false, failureReason, snapshot, minSun, formation, started, trace);
      let success = !requireGoal || snapshot.goalReached;
      let advanceResult = null;
      if (success && snapshot.goalReached && typeof adapter.advanceRound === "function") {
        advanceResult = await adapter.advanceRound();
        if (!advanceResult.ok || advanceResult.nextRound <= advanceResult.completedRound || advanceResult.nextBoardBrains !== 5 || (advanceResult.giftDue && !advanceResult.giftClaimed)) success = false;
      }
      let visualFailureReason = success ? null : "Script finished before reaching the goal";
      if (!success && advanceResult?.giftDue && !advanceResult.giftClaimed) visualFailureReason = `Round ${advanceResult.completedRound} gift was not claimed`;
      else if (!success && advanceResult && advanceResult.nextBoardBrains !== 5) visualFailureReason = `Round ${advanceResult.nextRound} was not initialized: expected 5 brains, found ${advanceResult.nextBoardBrains ?? 0}`;
      else if (!success && advanceResult && advanceResult.nextRound <= advanceResult.completedRound) visualFailureReason = `Round did not advance: ${advanceResult.completedRound} -> ${advanceResult.nextRound}`;
      return makeResult(success, visualFailureReason, snapshot, minSun, formation, started, trace, advanceResult);
    }
    while (current) {
      const node = script.nodes[current];
      const count = (visits.get(current) ?? 0) + 1;
      visits.set(current, count);
      if (count > (node.maxVisits ?? 1)) {
        failureReason = `Node ${current} exceeded max visits`;
        break;
      }
      trace.push({ timeCs: (await snapshotNow()).timeCs, node: current });
      let timedOut = false;

      for (const action of node.actions) {
        if (action.op === "spawn") {
          if (action.delayCs) await adapter.step(action.delayCs);
          const requiredSun = zombieBatchCost(action.zombies);
          let sunWaited = 0;
          let snapshot = await snapshotNow();
          if (snapshot.sun < requiredSun) trace.push({ timeCs: snapshot.timeCs, node: current, waitForSun: requiredSun });
          const sunWaitLimitCs = spawnSunTimeoutCs ?? executionTimeoutCs;
          while (snapshot.sun < requiredSun && sunWaited < sunWaitLimitCs) {
            await adapter.step(1);
            sunWaited += 1;
            snapshot = await snapshotNow();
            minSun = Math.min(minSun, snapshot.sun);
            if (exceededGlobalLimit(snapshot)) break;
          }
          if (failureReason) break;
          if (snapshot.sun < requiredSun) {
            failureReason = `Timed out waiting for sun: need ${requiredSun}, current ${snapshot.sun}`;
            break;
          }
          const spawnResult = await adapter.spawn(action.zombies);
          if (!spawnResult.ok) {
            failureReason = spawnResult.reason ?? "Insufficient sun or invalid zombie placement";
            break;
          }
        } else if (action.op === "sleep") {
          await adapter.step(action.cs);
        } else if (action.op === "wait") {
          let waited = 0;
          const pollCs = action.pollCs ?? 1;
          const localTimeoutCs = action.timeoutCs ?? Number.POSITIVE_INFINITY;
          let waitSnapshot = await snapshotNow();
          while (!evaluateCondition(action.until, waitSnapshot)) {
            if (waited >= localTimeoutCs) { timedOut = true; break; }
            const delta = Math.min(pollCs, localTimeoutCs - waited);
            waitSnapshot = await stepAndSnapshot(delta);
            waited += delta;
            if (exceededGlobalLimit(waitSnapshot)) break;
          }
        } else if (action.op === "mark") {
          trace.push({ timeCs: (await snapshotNow()).timeCs, mark: action.name });
        }
        const snapshot = await snapshotNow();
        minSun = Math.min(minSun, snapshot.sun);
        if (exceededGlobalLimit(snapshot)) break;
      }
      if (failureReason) break;

      const snapshot = await snapshotNow();
      if (node.transition.type === "finish") {
        const scriptSucceeded = node.transition.result === "success";
        let success = scriptSucceeded && (!requireGoal || snapshot.goalReached);
        let advanceResult = null;
        if (success && advanceRoundOnSuccess && snapshot.goalReached && typeof adapter.advanceRound === "function") {
          advanceResult = await adapter.advanceRound();
          if (!advanceResult.ok || advanceResult.nextRound <= advanceResult.completedRound || advanceResult.nextBoardBrains !== 5 || (advanceResult.giftDue && !advanceResult.giftClaimed)) {
            success = false;
          }
        }
        if (!success) failureReason = node.transition.reason ?? (timedOut ? "Wait condition timed out" : requireGoal && scriptSucceeded ? "Script finished before reaching the goal" : "Script reported failure");
        if (!success && advanceResult?.giftDue && !advanceResult.giftClaimed) failureReason = `Round ${advanceResult.completedRound} gift was not claimed`;
        else if (!success && advanceResult && advanceResult.nextBoardBrains !== 5) failureReason = `Round ${advanceResult.nextRound} was not initialized: expected 5 brains, found ${advanceResult.nextBoardBrains ?? 0}`;
        else if (!success && advanceResult && advanceResult.nextRound <= advanceResult.completedRound) failureReason = `Round did not advance: ${advanceResult.completedRound} -> ${advanceResult.nextRound}`;
        return makeResult(success, failureReason, snapshot, minSun, formation, started, trace, advanceResult);
      }
      if (node.transition.type === "goto") current = node.transition.target;
      if (node.transition.type === "branch") current = evaluateCondition(node.transition.condition, snapshot) ? node.transition.then : node.transition.else;
    }
    return makeResult(false, failureReason ?? "Execution graph terminated unexpectedly", await snapshotNow(), minSun, formation, started, trace);
  } catch (error) {
    if (error instanceof AppError) throw error;
    const snapshot = await snapshotNow().catch(() => ({ timeCs: 0, sun: formation.initialSun, goalReached: false }));
    return makeResult(false, `Executor error: ${error.message}`, snapshot, minSun, formation, started, trace);
  } finally {
    if (closeAdapter) await adapter.close();
  }
}

function visualNodeReady(node, snapshot, placed, timingConfig) {
  if (node.nodeMode === "precise_digger") {
    if (!placed.has(node.precisePrevious)) return false;
    const previousZombie = snapshot.zombies.find((zombie) => zombie.id === `${node.precisePrevious}_z1`);
    if (!previousZombie?.alive || previousZombie.hasMetal !== false) return false;
    const thresholdCs = preciseDiggerCountdownCs(node.col, node.emergeCol, timingConfig);
    const sunThreshold = node.sunThreshold === null || node.sunThreshold === undefined ? zombieBatchCost([{ type: node.zombieType }]) : Number(node.sunThreshold);
    return snapshot.sun >= sunThreshold && snapshot.plants.some((plant) => plant.code === "c" && plant.alive && Number.isFinite(plant.stateCountdownCs) && plant.stateCountdownCs > 0 && plant.stateCountdownCs <= thresholdCs);
  }
  const normalized = visualConditionModel(node);
  const conditionReady = normalized.conditionRows.length === 0 || normalized.conditionRows.some((row) => row.every((condition) => visualLeafReady(condition, snapshot, placed)));
  const sunReady = normalized.sunThreshold === null || snapshot.sun >= normalized.sunThreshold;
  return conditionReady && sunReady;
}

function visualConditionModel(node) {
  if (Array.isArray(node.conditionRows)) return { conditionRows: node.conditionRows, sunThreshold: node.sunThreshold ?? null };
  if (node.trigger === "sun_gte") return { conditionRows: [], sunThreshold: Number(node.value ?? 0) };
  if (!node.trigger || node.trigger === "immediate") return { conditionRows: [], sunThreshold: null };
  return {
    conditionRows: [[{
      kind: node.trigger,
      reference: node.reference,
      plantRow: node.plantRow,
      plantCol: node.plantCol,
      value: node.value
    }]],
    sunThreshold: null
  };
}

function visualLeafReady(condition, snapshot, placed) {
  const referenceKinds = new Set(["node_placed", "node_finished", "node_delay", "node_hp_lte", "node_x_lte", "node_metal_present", "node_metal_removed", "node_pole_landed"]);
  if (referenceKinds.has(condition.kind) && !placed.has(condition.reference)) return false;
  const zombieId = `${condition.reference}_z1`;
  if (condition.kind === "node_placed") return true;
  if (condition.kind === "node_finished") return evaluateCondition({ kind: "zombie.dead", id: zombieId }, snapshot);
  if (condition.kind === "node_delay") return evaluateCondition({ kind: "zombie.spawn.elapsed.gte", id: zombieId, value: condition.value }, snapshot);
  if (condition.kind === "node_hp_lte") return evaluateCondition({ kind: "zombie.hp.lte", id: zombieId, value: condition.value }, snapshot);
  if (condition.kind === "node_x_lte") return evaluateCondition({ kind: "zombie.x.lte", id: zombieId, value: condition.value }, snapshot);
  if (condition.kind === "node_metal_present") return evaluateCondition({ kind: "zombie.metal.present", id: zombieId }, snapshot);
  if (condition.kind === "node_metal_removed") return evaluateCondition({ kind: "zombie.metal.removed", id: zombieId }, snapshot);
  if (condition.kind === "node_pole_landed") return evaluateCondition({ kind: "zombie.pole.landed", id: zombieId }, snapshot);
  if (condition.kind === "plant_dead") return evaluateCondition({ kind: "plant.dead", row: condition.plantRow, col: condition.plantCol }, snapshot);
  if (condition.kind === "plant_alive") return evaluateCondition({ kind: "plant.alive", row: condition.plantRow, col: condition.plantCol }, snapshot);
  if (condition.kind === "plant_hp_lte") return evaluateCondition({ kind: "plant.hp.lte", row: condition.plantRow, col: condition.plantCol, value: condition.value }, snapshot);
  if (condition.kind === "plant_ize_sun_remaining_lte") return evaluateCondition({ kind: "plant.ize.sun.remaining.lte", row: condition.plantRow, col: condition.plantCol, value: condition.value }, snapshot);
  if (condition.kind === "plant_ize_sun_remaining_gte") return evaluateCondition({ kind: "plant.ize.sun.remaining.gte", row: condition.plantRow, col: condition.plantCol, value: condition.value }, snapshot);
  if (condition.kind === "plant_magnet_sucking") return evaluateCondition({ kind: "plant.magnet.sucking", row: condition.plantRow, col: condition.plantCol }, snapshot);
  if (condition.kind === "plant_magnet_countdown_lte") return evaluateCondition({ kind: "plant.magnet.countdown.lte", row: condition.plantRow, col: condition.plantCol, value: condition.value }, snapshot);
  if (condition.kind === "plant_attack_slowest") return evaluateCondition({ kind: "plant.attack.slowest", row: condition.plantRow, col: condition.plantCol }, snapshot);
  if (condition.kind === "plant_stack") return evaluateCondition({ kind: "plant.memory.before", row: condition.plantRow, col: condition.plantCol, otherRow: condition.otherPlantRow, otherCol: condition.otherPlantCol }, snapshot);
  if (condition.kind === "plant_memory_before") return evaluateCondition({ kind: "plant.memory.before", row: condition.plantRow, col: condition.plantCol, otherRow: condition.otherPlantRow, otherCol: condition.otherPlantCol }, snapshot);
  if (condition.kind === "plant_memory_after") return evaluateCondition({ kind: "plant.memory.after", row: condition.plantRow, col: condition.plantCol, otherRow: condition.otherPlantRow, otherCol: condition.otherPlantCol }, snapshot);
  if (condition.kind === "zombie_stack") return evaluateCondition({ kind: "zombie.memory.before", id: `${condition.leftReference}_z1`, otherId: `${condition.rightReference}_z1` }, snapshot);
  if (condition.kind === "row_completed") return evaluateCondition({ kind: "row.completed", row: condition.row }, snapshot);
  return false;
}

function visualTerminationReady(condition, snapshot, placed) {
  if (!condition || condition.kind === "immediate") return true;
  return visualLeafReady(condition, snapshot, placed);
}

function groupVisualNodes(nodes) {
  const groups = [];
  nodes.forEach((node, index) => {
    if (index > 0 && node.bundleWithPrevious && !["precise_digger", "loop"].includes(node.nodeMode) && !["precise_digger", "loop"].includes(groups.at(-1)?.nodes[0]?.nodeMode)) groups.at(-1).nodes.push(node);
    else groups.push({ nodes: [node], readySinceCs: null, preciseMetalRemovedAtCs: null, loopSpawnCount: 0, loopZombieId: null });
  });
  return groups;
}

export function createPlantTimingTracker(timingConfig = {}) {
  const previousByPlant = new Map();
  let lastTimeCs = null;
  let lastSlowestKeys = new Set();
  const readyCs = timingConfig.attackCooldownReadyCs ?? 1;
  const randomWindowCs = timingConfig.attackCooldownRandomWindowCs ?? 14;

  return (snapshot) => {
    if (snapshot.timeCs === lastTimeCs) {
      for (const plant of snapshot.plants ?? []) plant.attackSlowest = lastSlowestKeys.has(plantTimingKey(plant));
      return snapshot;
    }
    const slowestKeys = new Set();
    for (const plant of snapshot.plants ?? []) {
      const key = plantTimingKey(plant);
      const previous = previousByPlant.get(key);
      const resetIntoFullInterval = previous
        && previous.alive
        && previous.generateCountdownCs <= readyCs
        && plant.generateCountdownCs > previous.generateCountdownCs
        && plant.generateCountdownCs >= Math.max(readyCs, plant.maxGenerateCountdownCs - randomWindowCs);
      plant.attackSlowest = Boolean(plant.alive && plant.canAttack && plant.maxGenerateCountdownCs > 0 && plant.launchCountdownCs === 0 && resetIntoFullInterval);
      if (plant.attackSlowest) slowestKeys.add(key);
      previousByPlant.set(key, { alive: plant.alive, generateCountdownCs: plant.generateCountdownCs });
    }
    lastTimeCs = snapshot.timeCs;
    lastSlowestKeys = slowestKeys;
    return snapshot;
  };
}

function plantTimingKey(plant) {
  return Number.isFinite(plant.memoryAddress) ? `memory:${plant.memoryAddress}` : `grid:${plant.row}-${plant.col}`;
}

function preciseDiggerCountdownCs(placementCol, emergeCol, timingConfig = {}) {
  const table = timingConfig.preciseDiggerTimingCs ?? DEFAULT_PRECISE_DIGGER_TIMING_CS;
  const value = table[String(placementCol)]?.[String(emergeCol)];
  return Number.isInteger(value) && value > 0 ? value : 0;
}

function visualGroupRequiredSun(nodes) {
  return nodes.reduce((total, visualNode) => total + zombieBatchCost([{ type: visualNode.zombieType }]), 0);
}

function visualPollingStepCs(pending, configuredPollCs) {
  const pollCs = Number.isInteger(configuredPollCs) && configuredPollCs > 0 ? configuredPollCs : 1;
  if (pollCs === 1) return 1;
  const exactConditionKinds = new Set(["plant_attack_slowest", "plant_magnet_sucking", "plant_magnet_countdown_lte"]);
  for (const group of pending) {
    for (const node of group.nodes) {
      if (node.nodeMode === "precise_digger" || Number(node.placementDelayCs ?? 0) > 0) return 1;
      for (const row of node.conditionRows ?? []) {
        if (row.some((condition) => exactConditionKinds.has(condition.kind))) return 1;
      }
    }
  }
  return pollCs;
}

function makeResult(success, failureReason, snapshot, minSun, formation, started, trace, advanceResult = null) {
  const sunflowerCount = formation.plants.flat().filter((code) => String(code).toLowerCase() === "h").length;
  const effectiveMinSun = Math.min(minSun, snapshot.sun);
  return {
    success,
    failureReason: success ? null : failureReason,
    durationCs: snapshot.timeCs,
    wallTimeMs: Math.round((performance.now() - started) * 100) / 100,
    sunRemaining: snapshot.sun,
    sunSpent: formation.initialSun + sunflowerCount * 200 - snapshot.sun,
    minInitialSun: formation.initialSun - effectiveMinSun,
    targetRowsCompleted: snapshot.targetRowsCompleted ?? [],
    endlessRound: snapshot.endlessRound ?? null,
    advancedToRound: advanceResult?.nextRound ?? null,
    advancedBoardBrains: advanceResult?.nextBoardBrains ?? null,
    giftDue: advanceResult?.giftDue ?? false,
    giftClaimed: advanceResult?.giftClaimed ?? true,
    trace
  };
}

export async function runTrials({ formation, script, adapterFactory, sharedAdapter = null, closeSharedAdapter = true, trials = 1000, minSuccessRate = 0.99, maxTimeCs, maxBatchWallTimeMs, reuseAdapter = false, requireGoal = true, timingConfig }) {
  if (!Number.isInteger(trials) || trials < 1 || trials > 1000) throw new AppError("TRIALS", "Trials must be between 1 and 1000");
  if (!Number.isFinite(minSuccessRate) || minSuccessRate < 0 || minSuccessRate > 1) throw new AppError("SUCCESS_RATE", "minSuccessRate must be between 0 and 1");
  const results = [];
  const activeSharedAdapter = sharedAdapter ?? (reuseAdapter ? adapterFactory(0) : null);
  const ownsSharedAdapter = Boolean(activeSharedAdapter && !sharedAdapter);
  const batchStarted = performance.now();
  const maxFailures = Math.floor((1 - minSuccessRate) * trials + 1e-9);
  try {
    for (let index = 0; index < trials; index += 1) {
      const elapsedMs = performance.now() - batchStarted;
      if (Number.isFinite(maxBatchWallTimeMs) && elapsedMs >= maxBatchWallTimeMs) throw new AppError("TRIAL_BATCH_TIMEOUT", `Trial batch exceeded ${maxBatchWallTimeMs}ms`, 408);
      const remainingMs = Number.isFinite(maxBatchWallTimeMs) ? Math.max(1, maxBatchWallTimeMs - elapsedMs) : undefined;
      results.push(await executeScript({ formation, script, adapter: activeSharedAdapter ?? adapterFactory(index), maxTimeCs, maxWallTimeMs: remainingMs, closeAdapter: !activeSharedAdapter, requireGoal, timingConfig, advanceRoundOnSuccess: false, goalPollCs: 20, visualPollCs: 20 }));
      if (results.filter((item) => !item.success).length > maxFailures) break;
    }
  } finally {
    if (activeSharedAdapter && (ownsSharedAdapter || closeSharedAdapter)) await activeSharedAdapter.close();
  }
  const successes = results.filter((item) => item.success);
  const completedTrials = results.length;
  const successRate = completedTrials ? successes.length / completedTrials : 0;
  const mean = (items, key) => items.length ? items.reduce((sum, item) => sum + item[key], 0) / items.length : null;
  return {
    trials: completedTrials,
    requestedTrials: trials,
    successes: successes.length,
    successRate,
    accepted: completedTrials === trials && successRate >= minSuccessRate,
    minSuccessRate,
    avgSunSpent: mean(successes, "sunSpent"),
    avgDurationCs: mean(successes, "durationCs"),
    minInitialSun: results.reduce((max, item) => Math.max(max, item.minInitialSun), 0),
    failures: results.filter((item) => !item.success).slice(0, 20).map((item) => item.failureReason)
  };
}
