import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { JsonRpcAdapter } from "../src/adapters/rpc.js";
import { binarySearchCostGroups, generateSingleLaneCandidates, buildCandidateScript, candidateCostGroups, serializeSingleLaneFormation, storedSolutionCost } from "../src/application/single-lane-solver.js";

class RowTimeoutError extends Error {}

const config = {
  baseUrl: process.env.AIZE_URL ?? "http://127.0.0.1:1437",
  rounds: integerEnv("AIZE_ROUNDS", 20000),
  trials: integerEnv("AIZE_TRIALS", 200),
  minimumSuccesses: integerEnv("AIZE_MIN_SUCCESSES", 196),
  pilotTrials: integerEnv("AIZE_PILOT_TRIALS", 1),
  initialSun: integerEnv("AIZE_INITIAL_SUN", 2000),
  maxCost: integerEnv("AIZE_MAX_SINGLE_LANE_COST", 250),
  executionTimeoutCs: integerEnv("AIZE_EXECUTION_TIMEOUT_CS", 12000),
  pollCs: integerEnv("AIZE_POLL_CS", 500),
  rowTimeoutMs: integerEnv("AIZE_ROW_TIMEOUT_MS", 120000),
  maxRowsThisRun: integerEnv("AIZE_MAX_ROWS_THIS_RUN", 0),
  progressFile: path.resolve(process.env.AIZE_PROGRESS_FILE ?? "data/single-lane-ingest-progress.json"),
  logFile: path.resolve(process.env.AIZE_INGEST_LOG ?? "data/single-lane-ingest.jsonl"),
  unresolvedFile: path.resolve(process.env.AIZE_UNRESOLVED_JSONL ?? "data/single-lane-unresolved.jsonl"),
  unresolvedXlsx: path.resolve(process.env.AIZE_UNRESOLVED_XLSX ?? "data/single-lane-unresolved.xlsx"),
  generatorCommand: process.env.AIZE_GENERATOR_COMMAND ?? "D:\\Code\\aize\\.python311\\python.exe",
  generatorArgs: jsonArrayEnv("AIZE_GENERATOR_ARGS", ["native/rpze_bridge.py"]),
  llmCommand: process.env.AIZE_LLM_COMMAND ?? ""
};

if (config.minimumSuccesses < 1 || config.minimumSuccesses > config.trials) throw new Error("AIZE_MIN_SUCCESSES must be between 1 and AIZE_TRIALS");
const minSuccessRate = config.minimumSuccesses / config.trials;
for (const filename of [config.progressFile, config.logFile, config.unresolvedFile, config.unresolvedXlsx]) fs.mkdirSync(path.dirname(filename), { recursive: true });

let progress = readJson(config.progressFile) ?? { version: 1, completedRounds: 0, currentSignature: null, nextRow: 0, rowsProcessed: 0, solutionsStored: 0, unresolved: 0 };
let rowsThisRun = 0;
let paused = false;
const generator = new JsonRpcAdapter(config.generatorCommand, config.generatorArgs, "test");

try {
  await generator.connect();
  const firstFormation = await generator.extractFormation();
  const skipped = await generator.advanceRound();
  let generatorRound = skipped.nextRound;
  progress.currentSignature = null;
  progress.nextRow = 0;
  saveProgress();
  record({ event: "generator-started", command: config.generatorCommand, args: config.generatorArgs, skippedRound: skipped.completedRound, generatorRound, firstFormationPlants: firstFormation.plants });

  ingestLoop: while (progress.completedRounds < config.rounds) {
    const source = await generator.extractFormation();
    const signature = JSON.stringify({ generatorRound, plants: source.plants });
    const firstRow = progress.currentSignature === signature ? progress.nextRow : 0;
    if (firstRow === 0) {
      progress.currentSignature = signature;
      progress.nextRow = 0;
      saveProgress();
    }

    for (let rowIndex = firstRow; rowIndex < 5; rowIndex += 1) {
      const row = source.plants[rowIndex].map(String);
      const formationText = serializeSingleLaneFormation(row, config.initialSun);
      const queried = await request("/api/solutions/query", { method: "POST", body: { formationText } });
      const existingSolution = queried.solution;
      const existingCost = storedSolutionCost(existingSolution, row);

      const rowDeadline = Date.now() + config.rowTimeoutMs;
      let calculation = null;
      const attempts = [];
      let winner = null;
      let unresolvedReason = null;

      try {
        calculation = await request("/api/ize/calculate", { method: "POST", body: { formationText }, timeoutMs: remainingRowMs(rowDeadline) });
        const candidates = await withLlmCandidates(generateSingleLaneCandidates(calculation, { maxCost: config.maxCost, upperCostExclusive: existingCost, row }), { row, calculation, endlessRound: generatorRound, sourceRow: rowIndex + 1 });
        record({ event: "pilot-stage-started", endlessRound: generatorRound, sourceRow: rowIndex + 1, row, candidateCount: candidates.length, existingCost: Number.isFinite(existingCost) ? existingCost : null });
        const pilotPassed = [];
        for (const candidate of candidates) {
          const passed = await evaluatePilot({ candidate, formationText, row, rowDeadline, attempts, endlessRound: generatorRound, sourceRow: rowIndex + 1 });
          if (passed) pilotPassed.push(passed);
        }
        record({ event: "pilot-stage-complete", endlessRound: generatorRound, sourceRow: rowIndex + 1, row, candidateCount: candidates.length, passedCount: pilotPassed.length, passedCandidates: pilotPassed.map((candidate) => candidate.id) });
        const groups = candidateCostGroups(pilotPassed);
        winner = await binarySearchCostGroups(groups, async (group, bounds) => {
          record({ event: "cost-probe", endlessRound: generatorRound, sourceRow: rowIndex + 1, row, cost: group.cost, lowCost: bounds.low.cost, highCost: bounds.high.cost, candidates: group.candidates.map((candidate) => candidate.id) });
          return evaluateFormalCostGroup({ group, formationText, row, rowDeadline, attempts, endlessRound: generatorRound, sourceRow: rowIndex + 1 });
        });
      } catch (error) {
        if (!isRowTimeout(error)) throw error;
        unresolvedReason = `Single-row search exceeded ${config.rowTimeoutMs}ms`;
        record({ event: "row-timeout", endlessRound: generatorRound, sourceRow: rowIndex + 1, row, attempts: attempts.length, timeoutMs: config.rowTimeoutMs });
      }

      if (winner) {
        progress.solutionsStored += 1;
        record({ event: "stored", endlessRound: generatorRound, sourceRow: rowIndex + 1, row, candidateId: winner.candidate.id, cost: winner.candidate.cost, summary: winner.verified });
      } else if (existingSolution) {
        record({ event: "reused", endlessRound: generatorRound, sourceRow: rowIndex + 1, row, existingCost, reason: unresolvedReason ?? "no-cheaper-verified-candidate", solution: existingSolution });
      } else {
        progress.unresolved += 1;
        const unresolved = { createdAt: new Date().toISOString(), endlessRound: generatorRound, sourceRow: rowIndex + 1, row, formationText, calculation, attempts, reason: unresolvedReason, llmStatus: config.llmCommand ? "llm-returned-no-solution" : "llm-not-configured" };
        fs.appendFileSync(config.unresolvedFile, `${JSON.stringify(unresolved)}\n`, "utf8");
        record({ event: "unresolved", ...unresolved });
        exportUnresolved();
      }
      completeRow(rowIndex);
      rowsThisRun += 1;
      if (config.maxRowsThisRun && rowsThisRun >= config.maxRowsThisRun) {
        exportUnresolved();
        paused = true;
        break ingestLoop;
      }
    }

    const advanced = await generator.advanceRound();
    generatorRound = advanced.nextRound;
    progress.completedRounds += 1;
    progress.currentSignature = null;
    progress.nextRow = 0;
    progress.lastAdvance = advanced;
    saveProgress();
    record({ event: "round-complete", completedRounds: progress.completedRounds, advanced });
  }
} finally {
  await generator.close();
  record({ event: "generator-stopped", paused, completedRounds: progress.completedRounds, rowsThisRun });
}

exportUnresolved();
console.log(JSON.stringify({ success: true, paused, rowsThisRun, ...progress, progressFile: config.progressFile, unresolvedXlsx: config.unresolvedXlsx }, null, 2));

function completeRow(rowIndex) {
  progress.rowsProcessed += 1;
  progress.nextRow = rowIndex + 1;
  saveProgress();
}

async function withLlmCandidates(candidates, context) {
  if (!config.llmCommand) return candidates;
  const result = spawnSync(config.llmCommand, { input: JSON.stringify({ ...context, candidates }), encoding: "utf8", shell: true, windowsHide: true, timeout: 120000 });
  if (result.status !== 0 || !result.stdout.trim()) return candidates;
  try {
    const ids = new Set(JSON.parse(result.stdout).candidateIds ?? []);
    return [...candidates.filter((candidate) => ids.has(candidate.id)), ...candidates.filter((candidate) => !ids.has(candidate.id))];
  } catch {
    return candidates;
  }
}

async function evaluatePilot({ candidate, formationText, row, rowDeadline, attempts, endlessRound, sourceRow }) {
  const language = buildCandidateScript(candidate, row, { executionTimeoutCs: config.executionTimeoutCs, pollCs: config.pollCs });
  const pilotBudgetMs = remainingRowMs(rowDeadline);
  const pilot = await request("/api/solutions/verify", {
    method: "PUT",
    timeoutMs: pilotBudgetMs + 2000,
    body: { formationText, language, trials: config.pilotTrials, minSuccessRate: 1 / config.pilotTrials, store: false, simulator: false, maxBatchWallTimeMs: pilotBudgetMs }
  });
  const attempt = { candidateId: candidate.id, cost: candidate.cost, pilotSuccesses: pilot.successes, pilotTrials: pilot.trials };
  attempts.push(attempt);
  record({ event: "pilot", endlessRound, sourceRow, row, ...attempt });
  return pilot.successes > 0 ? { ...candidate, language } : null;
}

async function evaluateFormalCostGroup({ group, formationText, row, rowDeadline, attempts, endlessRound, sourceRow }) {
  for (const candidate of group.candidates) {
    const attempt = attempts.find((item) => item.candidateId === candidate.id);
    const formalBudgetMs = remainingRowMs(rowDeadline);
    const verified = await request("/api/solutions/verify", {
      method: "PUT",
      timeoutMs: formalBudgetMs + 2000,
      body: { formationText, language: candidate.language, trials: config.trials, minSuccessRate, store: true, simulator: false, maxBatchWallTimeMs: formalBudgetMs }
    });
    Object.assign(attempt, { successes: verified.successes, trials: verified.trials, accepted: verified.accepted, avgSunSpent: verified.avgSunSpent, avgDurationCs: verified.avgDurationCs, failures: verified.failures });
    record({ event: "verified", endlessRound, sourceRow, row, ...attempt });
    if (verified.accepted) return { candidate, language: candidate.language, verified };
  }
  return null;
}

async function request(pathname, options = {}) {
  const response = await fetch(`${config.baseUrl}${pathname}`, {
    method: options.method ?? "GET",
    headers: { "content-type": "application/json" },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: options.timeoutMs ? AbortSignal.timeout(Math.max(1, Math.ceil(options.timeoutMs))) : undefined
  });
  const data = await response.json();
  if (!response.ok) throw new Error(`${pathname}: ${data.error?.message ?? `HTTP ${response.status}`}`);
  return data;
}

function remainingRowMs(deadline) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new RowTimeoutError();
  return remaining;
}

function isRowTimeout(error) {
  return error instanceof RowTimeoutError || error?.name === "TimeoutError" || /TRIAL_BATCH_TIMEOUT|Trial batch exceeded|Single-row search exceeded/i.test(error?.message ?? "");
}

function record(value) {
  const line = JSON.stringify({ timestamp: new Date().toISOString(), ...value });
  fs.appendFileSync(config.logFile, `${line}\n`, "utf8");
  console.log(line);
}

function saveProgress() {
  fs.writeFileSync(config.progressFile, `${JSON.stringify(progress, null, 2)}\n`, "utf8");
}

function exportUnresolved() {
  const exporter = path.resolve("scripts/export-single-lane-unresolved.py");
  const python = process.env.AIZE_PYTHON ?? "C:\\Users\\hit\\anaconda3\\envs\\actquan\\python.exe";
  const result = spawnSync(python, [exporter, config.unresolvedFile, config.unresolvedXlsx], { stdio: "inherit", windowsHide: true });
  if (result.status !== 0) throw new Error(`Failed to export unresolved workbook: exit ${result.status}`);
}

function readJson(filename) {
  if (!fs.existsSync(filename)) return null;
  return JSON.parse(fs.readFileSync(filename, "utf8"));
}

function integerEnv(name, fallback) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < 0) throw new Error(`${name} must be a non-negative integer`);
  return value;
}

function jsonArrayEnv(name, fallback) {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = JSON.parse(raw);
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) throw new Error(`${name} must be a JSON string array`);
  return value;
}
