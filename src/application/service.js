import { canonicalPlantKey, parseFormation, serializeFormation } from "../domain/formation.js";
import { parseScript, scriptTemplate, validateScript } from "../domain/language.js";
import { executeScript, runTrials } from "../domain/executor.js";
import { SimulatorAdapter } from "../adapters/simulator.js";
import { JsonRpcAdapter } from "../adapters/rpc.js";
import { AppError } from "../domain/errors.js";
import { loadTimingConfig } from "../infrastructure/timing-config.js";

export class AizeService {
  constructor(database, config = {}) {
    this.database = database;
    this.config = config;
    this.currentAdapter = null;
    this.maintenanceAdapter = null;
    this.batchAdapter = null;
    this.batchQueue = Promise.resolve();
    this.desiredAutoCollect = config.defaultAutoCollect ?? true;
    this.desiredGameSpeed = config.defaultGameSpeed ?? 1;
  }
  parseFormation(text) {
    const formation = parseFormation(text);
    return { formation, canonical: serializeFormation(formation), plantKey: canonicalPlantKey(formation) };
  }
  validateLanguage(input) { const script = parseScript(input); return { ...validateScript(script), script }; }
  template() { return scriptTemplate(); }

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

  async execute({ formationText, language, mode = "human", simulator = false, resetField = true }) {
    if (typeof resetField !== "boolean") throw new AppError("EXECUTION_RESET_FIELD", "resetField must be boolean", 400);
    if (!resetField && simulator) throw new AppError("EXECUTION_CURRENT_FIELD", "Current-field execution requires a native game backend", 400);
    const formation = parseFormation(formationText);
    const nativeCurrent = !simulator && ["toolkit", "rpze", "rpc"].includes(this.config.adapter);
    const parsedScript = parseScript(language);
    const run = (adapter) => executeScript({
      formation,
      script: parsedScript,
      adapter,
      closeAdapter: false,
      requireGoal: true,
      advanceRoundOnSuccess: !resetField || mode === "single-lane",
      timingConfig: loadTimingConfig(),
      afterStart: (currentAdapter) => this.applyGamePreferences(currentAdapter),
      initializeField: resetField
    });
    const result = nativeCurrent
      ? await this.withCurrentAdapterRetry(run)
      : await run(this.adapterFactory(Date.now(), true, "current"));
    this.database.recordRun(result, mode);
    return { ...result, resetField };
  }

  async verify({ formationText, language, trials = 200, minSuccessRate = 0.98, store = true, simulator = false, maxBatchWallTimeMs }) {
    const operation = () => this.verifyNow({ formationText, language, trials, minSuccessRate, store, simulator, maxBatchWallTimeMs });
    const queued = this.batchQueue.then(operation, operation);
    this.batchQueue = queued.catch(() => {});
    return queued;
  }

  async verifyNow({ formationText, language, trials, minSuccessRate, store, simulator, maxBatchWallTimeMs }) {
    const formation = parseFormation(formationText);
    const script = parseScript(language);
    const useNative = !simulator && ["toolkit", "rpze", "rpc"].includes(this.config.adapter);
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
    if (!admissionAccepted || !store) return { ...summary, accepted: admissionAccepted, verificationMode: simulator ? "simulator" : "native", stored: false };
    const saved = this.database.saveVerified({
      plantKey: canonicalPlantKey(formation), formationText: serializeFormation(formation), targetRows: formation.targetRows,
      script, avgSunSpent: summary.avgSunSpent, minInitialSun: summary.minInitialSun,
      successRate: summary.successRate, avgDurationCs: summary.avgDurationCs, trials
    });
    return { ...summary, accepted: admissionAccepted, verificationMode: simulator ? "simulator" : "native", stored: !saved.rejected, database: saved };
  }

  query(formationText) {
    const formation = parseFormation(formationText);
    const row = this.database.findBest(canonicalPlantKey(formation), formation.targetRows, formation.initialSun);
    if (!row) return null;
    return {
      id: row.id, language: JSON.parse(row.script_json), avgSunSpent: row.avg_sun_spent,
      minInitialSun: row.min_initial_sun, successRate: row.success_rate,
      avgDurationCs: row.avg_duration_cs, trials: row.trials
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
    const formation = parseFormation(formationText);
    const run = async () => {
      const result = await this.getMaintenanceAdapter().resetField(formation);
      return { ...result, formation, canonical: serializeFormation(formation) };
    };
    try { return await run(); }
    catch (error) {
      if (!isStaleGameProcessError(error)) throw error;
      await this.resetMaintenanceAdapter();
      return run();
    }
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

  async withCurrentAdapterRetry(operation) {
    const run = async () => {
      const adapter = this.currentAdapterFactory();
      try { return await operation(adapter); }
      finally { await adapter.close().catch(() => {}); }
    };
    try { return await run(); }
    catch (error) {
      if (!isStaleGameProcessError(error)) throw error;
      return run();
    }
  }
}

export function isStaleGameProcessError(error) {
  return ["NATIVE_RPC", "NATIVE_EXIT"].includes(error?.code)
    && /PVZ process has exited|process identity changed|No running PlantsVsZombies|Native bridge exited|waitMutex:\s*abandoned|failed to find shared memory/i.test(error.message ?? "");
}
