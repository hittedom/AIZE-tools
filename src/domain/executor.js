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

export async function executeScript({ formation, script: input, adapter, maxTimeCs, maxWallTimeMs, closeAdapter = true, requireGoal = true, spawnSunTimeoutCs, timingConfig = {}, advanceRoundOnSuccess = true, goalPollCs = 1, visualPollCs = 1, afterStart, initializeField = true, signal }) {
  const script = parseScript(input);
  const configuredExecutionTimeoutCs = timingConfig.executionTimeoutCs ?? 60000;
  const executionTimeoutCs = script.meta?.executionTimeoutCs ?? maxTimeCs ?? configuredExecutionTimeoutCs;
  const wallTimeoutMs = maxWallTimeMs ?? executionTimeoutCs * 10 + 10000;
  const started = performance.now();
  const visits = new Map();
  const trace = [];
  const repairObservers = [];
  const repairObservations = [];
  const capturedExternalZombieKeys = new Set();
  const repairGroupingWindowCs = timingConfig.repairActionGroupingWindowCs ?? 5;
  const repairMaxGroupSize = timingConfig.repairActionMaxGroupSize ?? 3;
  let implicitRepairObserver = null;
  let visualRuntime = null;
  let previousSnapshot = null;
  let current = script.entry;
  let minSun = formation.initialSun;
  let failureReason = null;
  const trackPlantTiming = createPlantTimingTracker(timingConfig);
  const recordRepairZombie = ({ observer, zombie, key, tracked, implicit, insertionBeforeNodeId = null }) => {
    capturedExternalZombieKeys.add(key);
    const member = repairActionMember(zombie, tracked.timeCs);
    const activeGroup = repairObservations.at(-1);
    const canJoinGroup = activeGroup?.repairNodeId === observer.node.id
      && activeGroup.implicit === implicit
      && tracked.timeCs - activeGroup.observedAtCs <= repairGroupingWindowCs
      && activeGroup.action.zombies.length < repairMaxGroupSize;
    if (canJoinGroup) {
      activeGroup.lastObservedAtCs = tracked.timeCs;
      activeGroup.action.zombies.push(member);
      activeGroup.action.groupSize = activeGroup.action.zombies.length;
      activeGroup.action.totalSunCost = repairActionGroupCost(activeGroup.action.zombies);
      return;
    }
    repairObservations.push({
      repairNodeId: observer.node.id,
      implicit,
      row: Number(zombie.row),
      insertionBeforeNodeId,
      observedAtCs: tracked.timeCs,
      lastObservedAtCs: tracked.timeCs,
      snapshotBefore: repairSnapshot(previousSnapshot ?? tracked, observer.node),
      action: { op: "spawn_group", groupSize: 1, groupingWindowCs: repairGroupingWindowCs, totalSunCost: repairActionGroupCost([member]), zombies: [member] }
    });
  };
  const processSnapshot = (snapshot) => {
    const tracked = trackPlantTiming(snapshot);
    for (const observer of repairObservers) {
      for (const zombie of tracked.zombies ?? []) {
        if (zombie.source !== "external" || !zombie.alive) continue;
        const key = externalZombieKey(zombie);
        if (observer.knownZombieKeys.has(key)) continue;
        observer.knownZombieKeys.add(key);
        if (Number(zombie.row) !== Number(observer.node.row)) continue;
        if (observer.node.allowedZombieTypes?.length && !observer.node.allowedZombieTypes.includes(zombie.type)) continue;
        recordRepairZombie({ observer, zombie, key, tracked, implicit: false });
        trace.push({ timeCs: tracked.timeCs, repairNode: observer.node.id, externalZombie: key });
      }
    }
    if (implicitRepairObserver) {
      for (const zombie of tracked.zombies ?? []) {
        if (zombie.source !== "external" || !zombie.alive) continue;
        const key = externalZombieKey(zombie);
        if (implicitRepairObserver.knownZombieKeys.has(key)) continue;
        implicitRepairObserver.knownZombieKeys.add(key);
        if (capturedExternalZombieKeys.has(key)) continue;
        const insertionBeforeNodeId = firstViablePendingNodeId(visualRuntime, tracked);
        const observer = { node: { id: `implicit:${zombie.row}:${insertionBeforeNodeId ?? "end"}`, row: zombie.row } };
        recordRepairZombie({ observer, zombie, key, tracked, implicit: true, insertionBeforeNodeId });
        trace.push({ timeCs: tracked.timeCs, implicitRepair: true, insertionBeforeNodeId, externalZombie: key });
      }
    }
    previousSnapshot = structuredClone(tracked);
    tracked.repairObservations = repairObservations;
    return tracked;
  };
  const throwIfCancelled = () => {
    if (signal?.aborted) throw new AppError("EXECUTION_CANCELLED", "Execution was cancelled", 409);
  };
  const snapshotNow = async () => {
    throwIfCancelled();
    const snapshot = await adapter.snapshot();
    throwIfCancelled();
    return processSnapshot(snapshot);
  };
  const stepAndSnapshot = async (cs) => {
    throwIfCancelled();
    if (typeof adapter.stepAndSnapshot === "function") {
      const snapshot = await adapter.stepAndSnapshot(cs);
      throwIfCancelled();
      return processSnapshot(snapshot);
    }
    await adapter.step(cs);
    throwIfCancelled();
    return snapshotNow();
  };

  throwIfCancelled();
  if (initializeField) await adapter.start(formation);
  else {
    if (typeof adapter.attach !== "function") throw new AppError("ADAPTER_ATTACH", "The selected backend cannot execute on the current field", 500);
    await adapter.attach(formation);
  }
  if (afterStart) await afterStart(adapter);
  throwIfCancelled();
  const initialSnapshot = await snapshotNow();
  if (script.meta?.editor === "aize-visual-v1" && Array.isArray(script.meta.visualNodes)
    && !script.meta.visualNodes.some((node) => node.nodeMode === "repair_observe")) {
    implicitRepairObserver = {
      knownZombieKeys: new Set((initialSnapshot.zombies ?? []).filter((zombie) => zombie.source === "external").map(externalZombieKey))
    };
  }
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
      const placedAtCs = new Map();
      visualRuntime = { pending, placed, placedAtCs };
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
          const bundleTargetPlacedAtCs = group.bundleTargetId ? placedAtCs.get(group.bundleTargetId) : null;
          const ready = group.bundleTargetId
            ? bundleTargetPlacedAtCs !== undefined && snapshot.sun >= requiredSun
            : (repeatReady ? customSunReady : visualNodeReady(visualNode, snapshot, placed, timingConfig)) && snapshot.sun >= group.activationSun;
          if (!ready) {
            if (visualNode.nodeMode !== "precise_digger") group.readySinceCs = null;
            continue;
          }
          if (group.bundleTargetId) group.readySinceCs = bundleTargetPlacedAtCs;
          else if (visualNode.nodeMode === "precise_digger") group.readySinceCs = group.preciseMetalRemovedAtCs ?? snapshot.timeCs;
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
        const repairNode = visualGroup[0].nodeMode === "repair_observe" ? visualGroup[0] : null;
        if (repairNode) {
          repairObservers.push({
            node: repairNode,
            knownZombieKeys: new Set((snapshot.zombies ?? []).filter((zombie) => zombie.source === "external").map(externalZombieKey))
          });
          placed.add(repairNode.id);
          pending.splice(eligibleIndex, 1);
          trace.push({ timeCs: snapshot.timeCs, node: repairNode.id, repairObserverActivated: true });
          continue;
        }
        const loopNode = visualGroup[0].nodeMode === "loop" ? visualGroup[0] : null;
        const nextLoopCount = loopNode ? pendingGroup.loopSpawnCount + 1 : 0;
        const zombies = visualGroup.map((visualNode) => ({ id: loopNode ? (nextLoopCount === 1 ? `${visualNode.id}_z1` : `${visualNode.id}_loop_${nextLoopCount}`) : `${visualNode.id}_z1`, type: visualNode.zombieType, row: visualNode.row, col: visualNode.col }));
        trace.push({ timeCs: snapshot.timeCs, nodes: visualGroup.map((node) => node.id), priority: eligibleIndex, visual: true });
        const spawnResult = await adapter.spawn(zombies);
        if (!spawnResult.ok) {
          failureReason = spawnResult.reason ?? "Insufficient sun or invalid zombie placement";
          break;
        }
        visualGroup.forEach((visualNode) => {
          placed.add(visualNode.id);
          placedAtCs.set(visualNode.id, snapshot.timeCs);
        });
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
        if (!repairObservers.length && placed.size && zombies.length && zombies.every((zombie) => !zombie.alive)) {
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
      const giftPending = success && advanceRoundOnSuccess && snapshot.goalReached && isGiftRound(snapshot.endlessRound);
      if (success && advanceRoundOnSuccess && snapshot.goalReached && !giftPending && typeof adapter.advanceRound === "function") {
        advanceResult = await adapter.advanceRound();
        if (!advanceResult.ok || advanceResult.nextRound <= advanceResult.completedRound || advanceResult.nextBoardBrains !== 5 || (advanceResult.giftDue && !advanceResult.giftClaimed)) success = false;
      }
      let visualFailureReason = success ? null : "Script finished before reaching the goal";
      if (!success && advanceResult?.giftDue && !advanceResult.giftClaimed) visualFailureReason = `Round ${advanceResult.completedRound} gift was not claimed`;
      else if (!success && advanceResult && advanceResult.nextBoardBrains !== 5) visualFailureReason = `Round ${advanceResult.nextRound} was not initialized: expected 5 brains, found ${advanceResult.nextBoardBrains ?? 0}`;
      else if (!success && advanceResult && advanceResult.nextRound <= advanceResult.completedRound) visualFailureReason = `Round did not advance: ${advanceResult.completedRound} -> ${advanceResult.nextRound}`;
      return makeResult(success, visualFailureReason, snapshot, minSun, formation, started, trace, advanceResult, giftPending);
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
        const giftPending = success && advanceRoundOnSuccess && snapshot.goalReached && isGiftRound(snapshot.endlessRound);
        if (success && advanceRoundOnSuccess && snapshot.goalReached && !giftPending && typeof adapter.advanceRound === "function") {
          advanceResult = await adapter.advanceRound();
          if (!advanceResult.ok || advanceResult.nextRound <= advanceResult.completedRound || advanceResult.nextBoardBrains !== 5 || (advanceResult.giftDue && !advanceResult.giftClaimed)) {
            success = false;
          }
        }
        if (!success) failureReason = node.transition.reason ?? (timedOut ? "Wait condition timed out" : requireGoal && scriptSucceeded ? "Script finished before reaching the goal" : "Script reported failure");
        if (!success && advanceResult?.giftDue && !advanceResult.giftClaimed) failureReason = `Round ${advanceResult.completedRound} gift was not claimed`;
        else if (!success && advanceResult && advanceResult.nextBoardBrains !== 5) failureReason = `Round ${advanceResult.nextRound} was not initialized: expected 5 brains, found ${advanceResult.nextBoardBrains ?? 0}`;
        else if (!success && advanceResult && advanceResult.nextRound <= advanceResult.completedRound) failureReason = `Round did not advance: ${advanceResult.completedRound} -> ${advanceResult.nextRound}`;
        return makeResult(success, failureReason, snapshot, minSun, formation, started, trace, advanceResult, giftPending);
      }
      if (node.transition.type === "goto") current = node.transition.target;
      if (node.transition.type === "branch") current = evaluateCondition(node.transition.condition, snapshot) ? node.transition.then : node.transition.else;
    }
    return makeResult(false, failureReason ?? "Execution graph terminated unexpectedly", await snapshotNow(), minSun, formation, started, trace);
  } catch (error) {
    if (signal?.aborted || error?.code === "NATIVE_CANCELLED" || error?.code === "EXECUTION_CANCELLED") {
      throw new AppError("EXECUTION_CANCELLED", "Execution was cancelled", 409);
    }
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
  if (condition.kind === "node_x_lte") return evaluateCondition({ kind: "zombie.grid.lte", id: zombieId, value: condition.value }, snapshot);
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
  if (condition.kind === "row_not_completed") return evaluateCondition({ kind: "row.not_completed", row: condition.row }, snapshot);
  return false;
}

function visualTerminationReady(condition, snapshot, placed) {
  if (!condition || condition.kind === "immediate") return true;
  return visualLeafReady(condition, snapshot, placed);
}

function groupVisualNodes(nodes) {
  const groups = [];
  const groupByNodeId = new Map();
  const normalizedTargets = nodes.map((node, index) => visualBundleTarget(nodes, index));
  nodes.forEach((node, index) => {
    const bundleTargetId = normalizedTargets[index];
    const immediateTargetGroup = bundleTargetId && Number(node.placementDelayCs ?? 0) === 0 ? groupByNodeId.get(bundleTargetId) : null;
    if (immediateTargetGroup) {
      immediateTargetGroup.nodes.push(node);
      groupByNodeId.set(node.id, immediateTargetGroup);
      return;
    }
    const group = {
      nodes: [node], bundleTargetId, activationSun: 0, readySinceCs: null,
      preciseMetalRemovedAtCs: null, loopSpawnCount: 0, loopZombieId: null
    };
    groups.push(group);
    groupByNodeId.set(node.id, group);
  });
  const rootCost = new Map();
  nodes.forEach((node, index) => {
    let rootId = node.id;
    let targetId = normalizedTargets[index];
    while (targetId) {
      rootId = targetId;
      const targetIndex = nodes.findIndex((item) => item.id === targetId);
      targetId = targetIndex >= 0 ? normalizedTargets[targetIndex] : null;
    }
    rootCost.set(rootId, (rootCost.get(rootId) ?? 0) + visualGroupRequiredSun([node]));
  });
  for (const group of groups) {
    group.activationSun = group.bundleTargetId ? visualGroupRequiredSun(group.nodes) : rootCost.get(group.nodes[0].id) ?? visualGroupRequiredSun(group.nodes);
  }
  return groups;
}

function visualBundleTarget(nodes, index) {
  const node = nodes[index];
  if (!node || ["precise_digger", "loop", "repair_observe"].includes(node.nodeMode)) return null;
  const previous = nodes.slice(0, index).filter((item) => !["loop", "repair_observe"].includes(item.nodeMode));
  if (node.bundleTarget && previous.some((item) => item.id === node.bundleTarget)) return node.bundleTarget;
  if (node.bundleWithPrevious) return previous.at(-1)?.id ?? null;
  return null;
}

function isGiftRound(endlessRound) {
  return Number.isInteger(endlessRound) && endlessRound > 0 && endlessRound % 3 === 0;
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
  return nodes.reduce((total, visualNode) => total + (visualNode.nodeMode === "repair_observe" ? 0 : zombieBatchCost([{ type: visualNode.zombieType }])), 0);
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

function makeResult(success, failureReason, snapshot, minSun, formation, started, trace, advanceResult = null, giftPending = false) {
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
    giftDue: giftPending || advanceResult?.giftDue === true,
    giftClaimed: giftPending ? false : advanceResult?.giftClaimed ?? true,
    autoAdvancePausedForGift: giftPending,
    repairObservations: snapshot.repairObservations ?? [],
    trace
  };
}

function externalZombieKey(zombie) {
  if (Number.isFinite(zombie.memoryAddress) && zombie.memoryAddress > 0) return `memory:${zombie.memoryAddress}`;
  return `id:${zombie.id ?? `${zombie.type}:${zombie.row}:${zombie.spawnedAtCs ?? zombie.x}`}`;
}

function repairActionMember(zombie, observedAtCs) {
  return {
    zombieType: zombie.type ?? "unknown",
    row: zombie.row,
    col: zombie.col ?? null,
    x: zombie.x,
    memoryAddress: zombie.memoryAddress ?? null,
    observedAtCs
  };
}

function firstViablePendingNodeId(runtime, snapshot) {
  if (!runtime) return null;
  const pendingNodes = runtime.pending.flatMap((group) => group.nodes);
  const pendingIds = new Set(pendingNodes.map((node) => node.id));
  return pendingNodes.find((node) => node.nodeMode !== "repair_observe" && visualNodeCanStillExecute(node, snapshot, runtime.placed, pendingIds))?.id ?? null;
}

function visualNodeCanStillExecute(node, snapshot, placed, pendingIds) {
  if (node.nodeMode === "precise_digger") {
    if (pendingIds.has(node.precisePrevious)) return true;
    if (!placed.has(node.precisePrevious)) return false;
    return snapshot.zombies.some((zombie) => zombie.id === `${node.precisePrevious}_z1` && zombie.alive);
  }
  const rows = visualConditionModel(node).conditionRows;
  if (!rows.length) return true;
  return rows.some((row) => row.every((condition) => visualLeafCanStillBecomeTrue(condition, snapshot, placed, pendingIds)));
}

function visualLeafCanStillBecomeTrue(condition, snapshot, placed, pendingIds) {
  if (visualLeafReady(condition, snapshot, placed)) return true;
  const referenceKinds = new Set(["node_placed", "node_finished", "node_delay", "node_hp_lte", "node_x_lte", "node_metal_present", "node_metal_removed", "node_pole_landed"]);
  if (referenceKinds.has(condition.kind)) {
    if (pendingIds.has(condition.reference)) return true;
    if (!placed.has(condition.reference)) return false;
    const zombie = snapshot.zombies.find((item) => item.id === `${condition.reference}_z1`);
    if (condition.kind === "node_finished") return true;
    return Boolean(zombie?.alive);
  }
  if (["plant_alive", "plant_hp_lte", "plant_ize_sun_remaining_lte", "plant_ize_sun_remaining_gte", "plant_magnet_sucking", "plant_magnet_countdown_lte", "plant_attack_slowest", "plant_stack", "plant_memory_before", "plant_memory_after"].includes(condition.kind)) {
    return snapshot.plants.some((plant) => plant.alive && Number(plant.row) === Number(condition.plantRow) && Number(plant.col) === Number(condition.plantCol));
  }
  return true;
}

function repairActionGroupCost(zombies) {
  try {
    return zombieBatchCost(zombies.map((zombie) => ({ type: zombie.zombieType })));
  } catch {
    return null;
  }
}

function repairSnapshot(snapshot, node) {
  const targetRow = Number(node.row);
  return {
    timeCs: snapshot.timeCs,
    sun: snapshot.sun,
    targetRowsCompleted: snapshot.targetRowsCompleted ?? [],
    plants: (snapshot.plants ?? []).filter((plant) => Number(plant.row) === targetRow),
    zombies: (snapshot.zombies ?? []).filter((zombie) => Number(zombie.row) === targetRow || (zombie.type === "dancer" && Math.abs(Number(zombie.row) - targetRow) <= 1))
  };
}

export async function runTrials({ formation, script, adapterFactory, sharedAdapter = null, closeSharedAdapter = true, trials = 1000, minSuccessRate = 0.99, maxTimeCs, maxBatchWallTimeMs, reuseAdapter = false, requireGoal = true, timingConfig, runAllTrials = false }) {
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
      if (!runAllTrials && results.filter((item) => !item.success).length > maxFailures) break;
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
    ranAllTrials: completedTrials === trials,
    minSuccessRate,
    avgSunSpent: mean(successes, "sunSpent"),
    avgDurationCs: mean(successes, "durationCs"),
    minInitialSun: results.reduce((max, item) => Math.max(max, item.minInitialSun), 0),
    failures: results.filter((item) => !item.success).slice(0, 20).map((item) => item.failureReason)
  };
}
