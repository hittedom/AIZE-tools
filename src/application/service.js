import { canonicalPlantKey, parseFormation, serializeFormation } from "../domain/formation.js";
import { parseScript, scriptTemplate, validateScript } from "../domain/language.js";
import { executeScript, runTrials } from "../domain/executor.js";
import { SimulatorAdapter } from "../adapters/simulator.js";
import { JsonRpcAdapter } from "../adapters/rpc.js";
import { AppError } from "../domain/errors.js";
import { randomUUID } from "node:crypto";
import { loadTimingConfig } from "../infrastructure/timing-config.js";
import { findDeterministicSolutions } from "./deterministic-solutions.js";
import { buildCandidateScript, createSingleLaneFormation, generateSingleLaneCandidates } from "./single-lane-solver.js";

export class AizeService {
  constructor(database, config = {}) {
    this.database = database;
    this.config = config;
    this.currentAdapter = null;
    this.maintenanceAdapter = null;
    this.batchAdapter = null;
    this.batchQueue = Promise.resolve();
    this.resetQueue = Promise.resolve();
    this.activeExecution = null;
    this.desiredAutoCollect = config.defaultAutoCollect ?? true;
    this.desiredGameSpeed = config.defaultGameSpeed ?? 1;
  }
  parseFormation(text) {
    const formation = parseFormation(text);
    return { formation, canonical: serializeFormation(formation), plantKey: canonicalPlantKey(formation) };
  }
  validateLanguage(input) { const script = parseScript(input); return { ...validateScript(script), script }; }
  template() { return scriptTemplate(); }

  listPlacementTemplates() {
    return this.database.listTemplates();
  }

  savePlacementTemplate(input, id = null) {
    const name = String(input?.name ?? "").trim();
    if (!name || name.length > 100) throw new AppError("TEMPLATE_NAME", "Template name must contain 1-100 characters", 400);
    if (!Array.isArray(input?.nodes) || !input.nodes.length || input.nodes.length > 500) throw new AppError("TEMPLATE_NODES", "Template must contain 1-500 placement nodes", 400);
    const executionTimeoutCs = Number(input.executionTimeoutCs ?? 60000);
    if (!Number.isInteger(executionTimeoutCs) || executionTimeoutCs < 100) throw new AppError("TEMPLATE_TIMEOUT", "Template execution timeout must be at least 100cs", 400);
    if (input.variableRow !== undefined && typeof input.variableRow !== "boolean") throw new AppError("TEMPLATE_VARIABLE_ROW", "variableRow must be boolean", 400);
    try {
      return this.database.saveTemplate({ id: id || String(input.id || randomUUID()), name, nodes: input.nodes, executionTimeoutCs, variableRow: input.variableRow === true });
    } catch (error) {
      if (/UNIQUE constraint failed:\s*placement_templates\.name/i.test(error?.message ?? "")) throw new AppError("TEMPLATE_NAME_EXISTS", `Template name already exists: ${name}`, 409);
      throw error;
    }
  }

  deletePlacementTemplate(id) {
    if (!this.database.deleteTemplate(String(id))) throw new AppError("TEMPLATE_NOT_FOUND", "Placement template was not found", 404);
    return { deleted: true, id: String(id) };
  }

  adapterFactory(seed = 1, forceSimulator = false, purpose = "current") {
    if (!forceSimulator && ["toolkit", "rpze", "rpc"].includes(this.config.adapter)) {
      if (!this.config.rpcCommand) throw new AppError("RPC_CONFIG", "??? IZE_RPC_COMMAND", 500);
      if (purpose === "current") {
        this.currentAdapter ??= new JsonRpcAdapter(this.config.rpcCommand, this.config.rpcArgs ?? [], purpose);
        return this.currentAdapter;
      }
      return new JsonRpcAdapter(this.config.rpcCommand, this.config.rpcArgs ?? [], purpose);
    }
    return new SimulatorAdapter(seed);
  }

  batchAdapterFactory(seed = 1, forceSimulator = false) {
    if (forceSimulator) return new SimulatorAdapter(seed);
    if (["toolkit", "rpze", "rpc"].includes(this.config.adapter) && this.config.batchRpcCommand) return new JsonRpcAdapter(this.config.batchRpcCommand, this.config.batchRpcArgs ?? ["native/rpze_bridge.py"], "test");
    return this.adapterFactory(seed, false, "test");
  }

  getBatchAdapter() {
    this.batchAdapter ??= this.batchAdapterFactory(1, false);
    return this.batchAdapter;
  }

  async prepareBatchAdapter() {
    const adapter = this.getBatchAdapter();
    await adapter.setAutoCollect(true);
    return adapter;
  }

  currentAdapterFactory() {
    return new JsonRpcAdapter(this.config.rpcCommand, this.config.rpcArgs ?? [], "current");
  }

  maintenanceAdapterFactory() {
    const command = this.config.maintenanceRpcCommand;
    if (!command) throw new AppError("MAINTENANCE_RPC_CONFIG", "Reset field backend is not configured", 500);
    return new JsonRpcAdapter(command, this.config.maintenanceRpcArgs ?? ["native/rpze_bridge.py"], "current");
  }

  getMaintenanceAdapter() {
    this.maintenanceAdapter ??= this.maintenanceAdapterFactory();
    return this.maintenanceAdapter;
  }

  async execute({ formationText, language, mode = "human", simulator = false, resetField = true, autoAdvance = true }) {
    if (this.activeExecution) throw new AppError("EXECUTION_BUSY", "An execution is already running", 409);
    if (typeof resetField !== "boolean") throw new AppError("EXECUTION_RESET_FIELD", "resetField must be boolean", 400);
    if (typeof autoAdvance !== "boolean") throw new AppError("EXECUTION_AUTO_ADVANCE", "autoAdvance must be boolean", 400);
    if (!resetField && simulator) throw new AppError("EXECUTION_CURRENT_FIELD", "Current-field execution requires a native game backend", 400);
    const formation = parseFormation(formationText);
    const rushMode = mode === "rush";
    const executionFormation = rushMode ? { ...formation, targetRows: [1, 2, 3, 4, 5] } : formation;
    const nativeCurrent = !simulator && ["toolkit", "rpze", "rpc"].includes(this.config.adapter);
    const parsedScript = parseScript(language);
    const activeExecution = { controller: new AbortController(), adapter: null, promise: null };
    const run = (adapter) => {
      activeExecution.adapter = adapter;
      return executeScript({
      formation: executionFormation,
      script: parsedScript,
      adapter,
      closeAdapter: false,
      requireGoal: true,
      advanceRoundOnSuccess: rushMode && autoAdvance,
      timingConfig: loadTimingConfig(),
      afterStart: (currentAdapter) => this.applyGamePreferences(currentAdapter),
      initializeField: resetField,
      signal: activeExecution.controller.signal
      });
    };
    const executionPromise = nativeCurrent
      ? this.withCurrentAdapterRetry(run, { signal: activeExecution.controller.signal })
      : run(this.adapterFactory(Date.now(), true, "current"));
    activeExecution.promise = executionPromise;
    this.activeExecution = activeExecution;
    let result;
    try {
      result = await executionPromise;
    } finally {
      if (this.activeExecution === activeExecution) this.activeExecution = null;
    }
    const runRecord = this.database.recordRun(result, mode);
    const repairActions = result.repairObservations ?? [];
    const repairPlan = materializeImplicitRepairNodes(parsedScript, repairActions);
    if (result.success) this.database.recordSolutionCandidate?.({
      formationText: serializeFormation(executionFormation), script: repairPlan.script,
      requiredSun: result.sunSpent, minInitialSun: result.minInitialSun,
      testType: "single", trials: 1
    });
    const repairNodes = repairPlan.repairNodes;
    let repairDatabase = null;
    if (repairNodes.length && (result.success || repairActions.length)) {
      repairDatabase = this.database.recordRepairAttempt?.({
        executionRunId: Number(runRecord?.lastInsertRowid ?? 0) || null,
        formationText: serializeFormation(executionFormation), script: repairPlan.script, repairNodes, actions: repairPlan.actions,
        success: result.success, failureReason: result.failureReason,
        requiredSun: result.sunSpent, minInitialSun: result.minInitialSun, mode
      }) ?? null;
    }
    return { ...result, resetField, autoAdvance, repairStored: Boolean(repairDatabase), repairDatabase };
  }

  async verify({ formationText, language, trials = 200, minSuccessRate = 0.98, store = true, simulator = false, maxBatchWallTimeMs, mode = "human" }) {
    const operation = () => this.verifyNow({ formationText, language, trials, minSuccessRate, store, simulator, maxBatchWallTimeMs, mode });
    const queued = this.batchQueue.then(operation, operation);
    this.batchQueue = queued.catch(() => {});
    return queued;
  }

  async verifyNow({ formationText, language, trials, minSuccessRate, store, simulator, maxBatchWallTimeMs, mode = "human" }) {
    const formation = parseFormation(formationText);
    const script = parseScript(language);
    if ((script.meta?.visualNodes ?? []).some((node) => node.nodeMode === "repair_observe")) {
      throw new AppError("REPAIR_SINGLE_EXECUTION_ONLY", "补僵尸观察节点仅支持单次真实时间执行，不能用于批量验证", 400);
    }
    const useNative = !simulator && ["toolkit", "rpze", "rpc"].includes(this.config.adapter);
    const singleLaneNoStore = mode === "single-lane" && store === false;
    const runAllTrials = singleLaneNoStore;
    const run = async () => {
      const batchAdapter = useNative ? await this.prepareBatchAdapter() : null;
      return runTrials({
        formation,
        script,
        trials,
        minSuccessRate,
        maxBatchWallTimeMs,
        sharedAdapter: batchAdapter,
        closeSharedAdapter: false,
        reuseAdapter: useNative,
        requireGoal: true,
        timingConfig: loadTimingConfig(),
        runAllTrials,
        adapterFactory: (seed) => this.batchAdapterFactory(seed + 1, simulator)
      });
    };
    let summary;
    try {
      summary = await run();
    } catch (error) {
      if (!useNative || !isStaleGameProcessError(error)) throw error;
      await this.resetBatchAdapter();
      summary = await run();
    }
    const admissionAccepted = summary.accepted && summary.trials >= 200 && summary.successRate >= 0.98;
    if (!singleLaneNoStore && summary.accepted) this.database.recordSolutionCandidate?.({
      formationText: serializeFormation(formation), script,
      requiredSun: summary.avgSunSpent, minInitialSun: summary.minInitialSun,
      testType: "batch", trials: summary.trials
    });
    if (!admissionAccepted || !store) return { ...summary, accepted: admissionAccepted, verificationMode: simulator ? "simulator" : "native", stored: false, storeRequested: store, runAllTrials };
    const saved = this.database.saveVerified({
      plantKey: canonicalPlantKey(formation), formationText: serializeFormation(formation), targetRows: formation.targetRows,
      script, avgSunSpent: summary.avgSunSpent, minInitialSun: summary.minInitialSun,
      successRate: summary.successRate, avgDurationCs: summary.avgDurationCs, trials
    });
    return { ...summary, accepted: admissionAccepted, verificationMode: simulator ? "simulator" : "native", stored: !saved.rejected, storeRequested: store, runAllTrials, database: saved };
  }

  admitVerified({ formationText, language, summary }) {
    const formation = parseFormation(formationText);
    const script = parseScript(language);
    const trials = Number(summary?.trials);
    const successes = Number(summary?.successes);
    if (!Number.isInteger(trials) || trials < 200) throw new AppError("ADMISSION_TRIALS", "Distributed admission requires at least 200 completed trials", 400);
    if (!Number.isInteger(successes) || successes < 0 || successes > trials) throw new AppError("ADMISSION_SUCCESSES", "Distributed admission successes are invalid", 400);
    const successRate = successes / trials;
    const accepted = successes >= 196 && successRate >= 0.98;
    if (!accepted) return { ...summary, trials, successes, successRate, accepted: false, stored: false };
    const avgSunSpent = finiteMetric(summary.avgSunSpent, "avgSunSpent");
    const avgDurationCs = finiteMetric(summary.avgDurationCs, "avgDurationCs");
    const minInitialSun = finiteMetric(summary.minInitialSun, "minInitialSun");
    this.database.recordSolutionCandidate?.({
      formationText: serializeFormation(formation), script,
      requiredSun: avgSunSpent, minInitialSun,
      testType: "distributed-batch", trials
    });
    const saved = this.database.saveVerified({
      plantKey: canonicalPlantKey(formation), formationText: serializeFormation(formation), targetRows: formation.targetRows,
      script, avgSunSpent, minInitialSun, successRate, avgDurationCs, trials
    });
    return { ...summary, trials, successes, successRate, accepted: true, verificationMode: "distributed-native", stored: !saved.rejected, database: saved };
  }

  query(formationText) {
    const formation = parseFormation(formationText);
    const deterministic = findDeterministicSolutions(formation);
    const row = this.database.findBest(canonicalPlantKey(formation), formation.targetRows, formation.initialSun);
    const stored = row ? {
      id: row.id, language: JSON.parse(row.script_json), avgSunSpent: row.avg_sun_spent,
      minInitialSun: row.min_initial_sun, successRate: row.success_rate,
      avgDurationCs: row.avg_duration_cs, trials: row.trials, source: "database"
    } : null;
    const candidates = deterministic.map((candidate) => ({
      language: candidate.language,
      avgSunSpent: candidate.cost,
      minInitialSun: candidate.cost,
      successRate: 1,
      avgDurationCs: null,
      trials: 0,
      source: candidate.source,
      ruleId: candidate.ruleId,
      name: candidate.name,
      guarantee: candidate.guarantee,
      optimality: candidate.optimality
    }));
    if (stored) candidates.push(stored);
    candidates.sort((left, right) => left.avgSunSpent - right.avgSunSpent || Number(left.source !== "database") - Number(right.source !== "database"));
    if (!candidates.length) return null;
    return { ...candidates[0], alternatives: candidates.slice(1) };
  }

  async querySingleLane({ formationText, row }, calculateIze) {
    const formation = parseFormation(formationText);
    const targetRow = Number(row);
    if (!Number.isInteger(targetRow) || targetRow < 1 || targetRow > 5) throw new AppError("SINGLE_LANE_ROW", "Single-lane query row must be between 1 and 5", 400);
    if (typeof calculateIze !== "function") throw new AppError("IZE_CALCULATOR_CONFIG", "IZE calculator is not configured", 500);
    const plantRow = formation.plants[targetRow - 1].map(String);
    const singleLane = createSingleLaneFormation(plantRow, formation.initialSun);
    const singleLaneText = serializeFormation(singleLane);
    const storedRow = this.database.findBest(canonicalPlantKey(singleLane), singleLane.targetRows, singleLane.initialSun);
    if (storedRow) {
      return {
        row: targetRow,
        plantRow,
        formationText: singleLaneText,
        source: "database",
        solutions: [{
          id: `database-${storedRow.id}`,
          name: "??????",
          source: "database",
          language: JSON.parse(storedRow.script_json),
          avgSunSpent: storedRow.avg_sun_spent,
          minInitialSun: storedRow.min_initial_sun,
          successRate: storedRow.success_rate,
          avgDurationCs: storedRow.avg_duration_cs,
          trials: storedRow.trials
        }]
      };
    }
    const calculation = await calculateIze(singleLane);
    const candidates = generateSingleLaneCandidates(calculation, { row: plantRow, maxCost: singleLane.initialSun })
      .filter((candidate) => candidate.source === "calculator")
      .slice(0, 8);
    return {
      row: targetRow,
      plantRow,
      formationText: singleLaneText,
      source: "calculator",
      calculation,
      solutions: candidates.map((candidate) => ({
        id: candidate.id,
        name: candidate.hint || candidate.id,
        source: "calculator",
        avgSunSpent: candidate.cost,
        minInitialSun: candidate.cost,
        successRate: null,
        avgDurationCs: null,
        trials: 0,
        language: buildCandidateScript(candidate, plantRow, { executionTimeoutCs: loadTimingConfig().executionTimeoutCs, pollCs: 20 })
      }))
    };
  }

  async extractFormation() {
    return this.withCurrentAdapterRetry(async (adapter) => {
      const formation = await adapter.extractFormation();
      return { formation, canonical: serializeFormation(formation) };
    });
  }

  async placeFormation(formationText) {
    const formation = parseFormation(formationText);
    return this.withCurrentAdapterRetry(async (adapter) => {
      const result = await adapter.placePlants(formation);
      return { ...result, formation, canonical: serializeFormation(formation) };
    });
  }

  async resetField(formationText) {
    await this.cancelActiveExecution("Execution stopped because the field is being reset");
    const formation = parseFormation(formationText);
    const operation = () => this.withCurrentAdapterRetry(async (adapter) => {
      const result = await adapter.resetField(formation);
      return { ...result, formation, canonical: serializeFormation(formation) };
    });
    const queued = this.resetQueue.then(operation, operation);
    this.resetQueue = queued.catch(() => {});
    return queued;
  }

  async autoRun() {
    if (!this.config.aiSolver) throw new AppError("AI_NOT_CONFIGURED", "???? AI ?????????????", 501);
    const { canonical } = await this.extractFormation();
    const language = await this.config.aiSolver(canonical);
    return this.execute({ formationText: canonical, language, mode: "ai", simulator: false });
  }

  async gameSnapshot() {
    return this.withCurrentAdapterRetry((adapter) => adapter.snapshot());
  }

  async setGameSun(sun) {
    if (!Number.isInteger(sun) || sun < 0) throw new AppError("GAME_SUN_VALUE", "sun must be a non-negative integer");
    return this.withCurrentAdapterRetry((adapter) => adapter.setSun(sun));
  }

  async autoCollectStatus() {
    return this.withCurrentAdapterRetry((adapter) => adapter.autoCollectStatus());
  }

  async setAutoCollect(enabled) {
    if (typeof enabled !== "boolean") throw new AppError("AUTO_COLLECT_VALUE", "enabled must be boolean");
    const result = await this.withCurrentAdapterRetry((adapter) => adapter.setAutoCollect(enabled));
    this.desiredAutoCollect = enabled;
    return result;
  }

  async gameSpeedStatus() {
    return this.withCurrentAdapterRetry((adapter) => adapter.gameSpeedStatus());
  }

  async setGameSpeed(multiplier) {
    if (!Number.isInteger(multiplier) || multiplier < 1 || multiplier > 10) throw new AppError("GAME_SPEED_VALUE", "multiplier must be an integer between 1 and 10");
    const result = await this.withCurrentAdapterRetry((adapter) => adapter.setGameSpeed(multiplier));
    this.desiredGameSpeed = multiplier;
    return result;
  }

  async advanceRound() {
    return this.withCurrentAdapterRetry((adapter) => adapter.advanceRound());
  }

  async applyGamePreferences(adapter) {
    await adapter.setAutoCollect(this.desiredAutoCollect);
    await adapter.setGameSpeed(this.desiredGameSpeed);
  }

  async close() {
    await this.cancelActiveExecution("AIZE service is shutting down");
    await this.resetQueue.catch(() => {});
    await this.batchQueue.catch(() => {});
    await this.resetCurrentAdapter();
    await this.resetMaintenanceAdapter();
    await this.resetBatchAdapter();
  }

  async resetCurrentAdapter() {
    if (this.currentAdapter) await this.currentAdapter.close().catch(() => {});
    this.currentAdapter = null;
  }

  async resetMaintenanceAdapter() {
    if (this.maintenanceAdapter) await this.maintenanceAdapter.close().catch(() => {});
    this.maintenanceAdapter = null;
  }

  async resetBatchAdapter() {
    if (this.batchAdapter) await this.batchAdapter.close().catch(() => {});
    this.batchAdapter = null;
  }

  async cancelActiveExecution(reason = "Execution cancelled") {
    const active = this.activeExecution;
    if (!active) return false;
    active.controller.abort(reason);
    active.adapter?.terminate?.(reason);
    await active.promise?.catch(() => {});
    if (this.activeExecution === active) this.activeExecution = null;
    return true;
  }

  async withCurrentAdapterRetry(operation, { signal } = {}) {
    await this.resetBatchAdapter();
    const run = async () => {
      if (signal?.aborted) throw new AppError("EXECUTION_CANCELLED", "Execution was cancelled", 409);
      const adapter = this.currentAdapterFactory();
      try { return await operation(adapter); }
      finally { await adapter.close().catch(() => {}); }
    };
    try { return await run(); }
    catch (error) {
      if (signal?.aborted || error?.code === "NATIVE_CANCELLED" || error?.code === "EXECUTION_CANCELLED") throw new AppError("EXECUTION_CANCELLED", "Execution was cancelled", 409);
      if (!isStaleGameProcessError(error)) throw error;
      return run();
    }
  }
}

function materializeImplicitRepairNodes(script, actions) {
  const cloned = structuredClone(script);
  const visualNodes = cloned.meta?.visualNodes;
  if (!Array.isArray(visualNodes)) {
    return { script: cloned, repairNodes: [], actions };
  }
  const repairNodes = visualNodes.filter((node) => node.nodeMode === "repair_observe");
  const mappedActions = actions.map((action) => ({ ...action }));
  const implicitGroups = new Map();
  for (const action of mappedActions) {
    if (!action.implicit) continue;
    const key = `${action.row}:${action.insertionBeforeNodeId ?? "end"}`;
    let node = implicitGroups.get(key);
    if (!node) {
      const id = uniqueVisualNodeId(visualNodes, `repair_auto_${action.row}`);
      const zombieTypes = new Set();
      node = {
        id,
        nodeMode: "repair_observe",
        row: Number(action.row),
        conditionRows: [],
        purpose: { kind: "row_completed", row: Number(action.row) },
        allowedZombieTypes: [],
        implicit: true,
        capturedAtCs: action.observedAtCs
      };
      const insertionIndex = action.insertionBeforeNodeId
        ? visualNodes.findIndex((item) => item.id === action.insertionBeforeNodeId)
        : visualNodes.length;
      visualNodes.splice(insertionIndex < 0 ? visualNodes.length : insertionIndex, 0, node);
      implicitGroups.set(key, { node, zombieTypes });
      repairNodes.push(node);
    }
    const group = implicitGroups.get(key);
    for (const zombie of action.action?.zombies ?? []) group.zombieTypes.add(zombie.zombieType);
    group.node.allowedZombieTypes = [...group.zombieTypes];
    action.repairNodeId = group.node.id;
  }
  return { script: cloned, repairNodes, actions: mappedActions };
}

function uniqueVisualNodeId(nodes, base) {
  const ids = new Set(nodes.map((node) => node.id));
  if (!ids.has(base)) return base;
  let suffix = 2;
  while (ids.has(`${base}_${suffix}`)) suffix += 1;
  return `${base}_${suffix}`;
}

function finiteMetric(value, name) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) throw new AppError("ADMISSION_METRIC", `${name} must be a non-negative finite number`, 400);
  return number;
}

export function isStaleGameProcessError(error) {
  return ["NATIVE_RPC", "NATIVE_EXIT"].includes(error?.code)
    && /PVZ process has exited|process identity changed|No running PlantsVsZombies|Native bridge exited|waitMutex:\s*abandoned|failed to find shared memory/i.test(error.message ?? "");
}
