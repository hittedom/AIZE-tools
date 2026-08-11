import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { binarySearchCostGroups, buildCandidateScript, candidateCostGroups, createSingleLaneFormation, generateSingleLaneCandidates, serializeSingleLaneFormation, storedSolutionCost } from "../src/application/single-lane-solver.js";
import { parseKnownSolution, parseQkzdpFormation } from "../src/application/qkzdp-solutions.js";
import { PilotWorkerPool } from "./qkzdp-pilot-pool.mjs";
import { FormalWorkerPool } from "./qkzdp-formal-pool.mjs";

const config = {
  baseUrl: process.env.AIZE_URL ?? "http://127.0.0.1:1437",
  workbooks: workbookPaths(),
  python: process.env.AIZE_PYTHON ?? path.resolve(".python311", "python.exe"),
  workbookHelper: path.resolve("scripts/qkzdp-workbook.py"),
  workers: integerEnv("AIZE_QKZDP_WORKERS", 4),
  formalWorkers: integerEnv("AIZE_QKZDP_FORMAL_WORKERS", 2),
  knownOnly: booleanEnv("AIZE_QKZDP_KNOWN_ONLY", true),
  flushRows: integerEnv("AIZE_QKZDP_FLUSH_ROWS", 100),
  readBatchRows: integerEnv("AIZE_QKZDP_READ_BATCH_ROWS", 5000),
  initialSun: integerEnv("AIZE_QKZDP_INITIAL_SUN", 2000),
  trials: integerEnv("AIZE_QKZDP_TRIALS", 200),
  minimumSuccesses: integerEnv("AIZE_QKZDP_MIN_SUCCESSES", 196),
  maxRows: integerEnv("AIZE_QKZDP_MAX_ROWS", 0),
  maxCost: integerEnv("AIZE_QKZDP_MAX_COST", 2000),
  executionTimeoutCs: integerEnv("AIZE_QKZDP_EXECUTION_TIMEOUT_CS", 12000),
  knownPollCs: integerEnv("AIZE_QKZDP_KNOWN_POLL_CS", 100),
  formalWallTimeMs: integerEnv("AIZE_QKZDP_FORMAL_TIMEOUT_MS", 120000),
  logFile: path.resolve(process.env.AIZE_QKZDP_LOG ?? "data/qkzdp-ingest.jsonl"),
  progressFile: path.resolve(process.env.AIZE_QKZDP_PROGRESS ?? "data/qkzdp-ingest-progress.json")
};

if (config.minimumSuccesses < 1 || config.minimumSuccesses > config.trials) throw new Error("AIZE_QKZDP_MIN_SUCCESSES must be between 1 and AIZE_QKZDP_TRIALS");
for (const filename of [config.logFile, config.progressFile]) fs.mkdirSync(path.dirname(filename), { recursive: true });

let processed = 0;
let stopping = false;
let workbookIndex = 0;
const workbookCursors = new Map();
const workbookQueues = new Map();
const pendingUpdates = new Map();
let admissionTail = Promise.resolve();
process.on("SIGINT", () => { stopping = true; });
process.on("SIGTERM", () => { stopping = true; });

await assertServer();
const pilotPool = config.knownOnly ? null : new PilotWorkerPool(config.workers, (event) => record(event));
const formalPool = config.knownOnly ? new FormalWorkerPool(config.formalWorkers, (event) => record(event), { strategy: "sample" }) : null;
record({ event: "started", workbooks: config.workbooks, mode: config.knownOnly ? "known-solutions" : "search", strategy: config.knownOnly ? "sample-parallel" : "candidate-search", workers: config.knownOnly ? config.formalWorkers : config.workers, trials: config.trials, minimumSuccesses: config.minimumSuccesses, initialSun: config.initialSun, flushRows: config.flushRows });

try {
  while (!stopping && (config.maxRows === 0 || processed < config.maxRows)) {
    const workbook = config.workbooks[workbookIndex];
    if (!workbook) break;
    const capacity = config.knownOnly ? config.formalWorkers : 1;
    const remaining = config.maxRows === 0 ? capacity : Math.min(capacity, config.maxRows - processed);
    const workbookRows = [];
    while (workbookRows.length < remaining) {
      const workbookRow = readNextWorkbookRow(workbook);
      if (!workbookRow) break;
      workbookRows.push(workbookRow);
    }
    if (!workbookRows.length) {
      flushWorkbook(workbook);
      record({ event: "workbook-finished", workbook });
      workbookIndex += 1;
      continue;
    }
    const outcomes = await Promise.all(workbookRows.map(async (workbookRow) => {
      const started = Date.now();
      try {
        return { workbookRow, result: await processRow(workbookRow), elapsedMs: Date.now() - started };
      } catch (error) {
        return { workbookRow, error, elapsedMs: Date.now() - started };
      }
    }));
    for (const outcome of outcomes) {
      const { workbookRow, result, error, elapsedMs } = outcome;
      if (error) {
        record({ event: "row-error", workbook, sourceRow: workbookRow.row, formation: workbookRow.A, message: error?.stack ?? String(error) });
        throw error;
      }
      queueWorkbookResult(workbook, workbookRow.row, result.stored ? 1 : 0, result.stored ? result.cost : null);
      processed += 1;
      saveProgress({ workbook, lastRow: workbookRow.row, processed, ...result, elapsedMs });
      record({ event: result.stored ? "stored" : "unresolved", workbook, sourceRow: workbookRow.row, formation: workbookRow.A, solution: workbookRow.B, note: workbookRow.C, ...result, elapsedMs });
    }
  }
  record({ event: "finished", processed, stopped: stopping });
} finally {
  for (const workbook of config.workbooks) flushWorkbook(workbook);
  await Promise.allSettled([pilotPool?.close(), formalPool?.close()].filter(Boolean));
}

async function processRow(workbookRow) {
  const row = parseQkzdpFormation(workbookRow.A);
  const formationText = serializeSingleLaneFormation(row, config.initialSun);
  if (config.knownOnly) return verifyKnownSolution({ workbookRow, row, formationText });

  const queried = await request("/api/solutions/query", { method: "POST", body: { formationText } });
  const existingCost = storedSolutionCost(queried.solution, row);
  if (Number.isFinite(existingCost)) return { stored: true, cost: existingCost, reason: "existing-database-solution", candidateId: queried.solution.language?.meta?.candidateId ?? null };

  const calculation = await request("/api/ize/calculate", { method: "POST", body: { formationText }, timeoutMs: config.formalWallTimeMs });
  const known = parseKnownSolution(workbookRow.B, workbookRow.C, row);
  const knownCost = known.reduce((minimum, candidate) => Math.min(minimum, candidate.cost), Number.POSITIVE_INFINITY);
  const generated = generateSingleLaneCandidates(calculation, { row, maxCost: config.maxCost, upperCostExclusive: knownCost });
  const candidates = deduplicate([...known, ...generated]).filter((candidate) => candidate.cost <= config.maxCost);
  if (!candidates.length) return { stored: false, cost: null, reason: "no-candidates", candidateId: null };

  const formation = createSingleLaneFormation(row, config.initialSun);
  const pilotResults = await Promise.all(candidates.map(async (candidate) => {
    const language = buildCandidateScript(candidate, row, { executionTimeoutCs: config.executionTimeoutCs, pollCs: 20 });
    const result = await pilotPool.run({ formation, language });
    return { candidate, language, result };
  }));
  const pilotPassed = [];
  for (const { candidate, language, result } of pilotResults) {
    record({ event: "pilot", sourceRow: workbookRow.row, candidateId: candidate.id, source: candidate.source, cost: candidate.cost, success: result.success, durationCs: result.durationCs, failureReason: result.failureReason });
    if (result.success) pilotPassed.push({ ...candidate, language });
  }
  if (!pilotPassed.length) return { stored: false, cost: null, reason: "pilot-rejected-all", candidateId: null };

  const groups = candidateCostGroups(pilotPassed);
  const winner = await binarySearchCostGroups(groups, async (group) => {
    for (const candidate of group.candidates) {
      const verified = await request("/api/solutions/verify", {
        method: "PUT",
        timeoutMs: config.formalWallTimeMs + 5000,
        body: {
          formationText,
          language: candidate.language,
          trials: config.trials,
          minSuccessRate: config.minimumSuccesses / config.trials,
          store: true,
          simulator: false,
          maxBatchWallTimeMs: config.formalWallTimeMs
        }
      });
      record({ event: "formal", sourceRow: workbookRow.row, candidateId: candidate.id, cost: candidate.cost, successes: verified.successes, trials: verified.trials, accepted: verified.accepted, stored: verified.stored, avgSunSpent: verified.avgSunSpent });
      if (verified.accepted) return { candidate, verified };
    }
    return null;
  });
  if (!winner) return { stored: false, cost: null, reason: "formal-rejected-all", candidateId: null };
  return { stored: true, cost: winner.candidate.cost, reason: "formally-verified", candidateId: winner.candidate.id, successes: winner.verified.successes, trials: winner.verified.trials };
}

async function verifyKnownSolution({ workbookRow, row, formationText }) {
  const candidates = parseKnownSolution(workbookRow.B, workbookRow.C, row);
  if (!candidates.length) return { stored: false, cost: null, reason: "known-solution-unparsed", candidateId: null };
  const formation = createSingleLaneFormation(row, config.initialSun);
  for (const candidate of candidates) {
    const pollCs = candidate.mode === "timed-sequential" ? 20 : config.knownPollCs;
    const language = buildCandidateScript(candidate, row, { executionTimeoutCs: config.executionTimeoutCs, pollCs });
    const summary = await formalPool.verify({ formation, language, trials: config.trials });
    record({ event: "distributed-formal", sourceRow: workbookRow.row, candidateId: candidate.id, cost: candidate.cost, successes: summary.successes, trials: summary.trials, accepted: summary.accepted, avgSunSpent: summary.avgSunSpent, avgDurationCs: summary.avgDurationCs, timing: summary.timing });
    if (!summary.accepted) continue;
    const admitted = await serializeAdmission(() => request("/api/solutions/admit", { method: "PUT", body: { formationText, language, summary }, timeoutMs: 10000 }));
    if (admitted.accepted) return { stored: true, cost: candidate.cost, reason: "distributed-formally-verified", candidateId: candidate.id, successes: summary.successes, trials: summary.trials };
  }
  return { stored: false, cost: null, reason: "known-solution-formal-rejected", candidateId: null };
}

function serializeAdmission(operation) {
  const result = admissionTail.then(operation, operation);
  admissionTail = result.catch(() => {});
  return result;
}

function readNextWorkbookRow(workbook) {
  const queue = workbookQueues.get(workbook) ?? [];
  if (!queue.length) {
    const cursor = workbookCursors.get(workbook) ?? 1;
    const args = ["read", workbook, "--after-row", String(cursor), "--limit", String(config.readBatchRows)];
    if (config.knownOnly) args.push("--require-solution");
    const result = runWorkbook(args);
    queue.push(...result.rows);
    workbookQueues.set(workbook, queue);
  }
  const next = queue.shift() ?? null;
  if (next) workbookCursors.set(workbook, next.row);
  return next;
}

function queueWorkbookResult(workbook, row, stored, sun) {
  const updates = pendingUpdates.get(workbook) ?? [];
  updates.push({ row, stored, sun });
  pendingUpdates.set(workbook, updates);
  if (updates.length >= config.flushRows) flushWorkbook(workbook);
}

function flushWorkbook(workbook) {
  const current = pendingUpdates.get(workbook) ?? [];
  if (!current.length) return;
  const updates = path.resolve("data", `qkzdp-updates-${path.basename(workbook).replace(/\W+/g, "-")}.json`);
  fs.writeFileSync(updates, `${JSON.stringify(current, null, 2)}\n`, "utf8");
  runWorkbook(["update", workbook, updates]);
  runWorkbook(["validate", workbook]);
  pendingUpdates.set(workbook, []);
  record({ event: "workbook-flushed", workbook, updates: current.length });
}

function runWorkbook(args) {
  const result = spawnSync(config.python, [config.workbookHelper, ...args], { encoding: "utf8", windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`Workbook helper failed: ${result.stderr || result.stdout}`);
  return JSON.parse(result.stdout);
}

async function assertServer() {
  const health = await request("/health", { timeoutMs: 5000 });
  if (health.status !== "ok") throw new Error("AIZE server is not healthy");
}

async function request(pathname, options = {}) {
  const response = await fetch(`${config.baseUrl}${pathname}`, {
    method: options.method ?? "GET",
    headers: { "content-type": "application/json" },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: options.timeoutMs ? AbortSignal.timeout(options.timeoutMs) : undefined
  });
  const data = await response.json();
  if (!response.ok) throw new Error(`${pathname}: ${data.error?.message ?? `HTTP ${response.status}`}`);
  return data;
}

function deduplicate(candidates) {
  const seen = new Set();
  return candidates.filter((candidate) => {
    const key = JSON.stringify({ zombies: candidate.zombies, mode: candidate.mode, delaysCs: candidate.delaysCs ?? [] });
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function record(value) {
  const line = JSON.stringify({ timestamp: new Date().toISOString(), ...value });
  fs.appendFileSync(config.logFile, `${line}\n`, "utf8");
  console.log(line);
}

function saveProgress(value) {
  fs.writeFileSync(config.progressFile, `${JSON.stringify({ updatedAt: new Date().toISOString(), ...value }, null, 2)}\n`, "utf8");
}

function integerEnv(name, fallback) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < 0) throw new Error(`${name} must be a non-negative integer`);
  return value;
}

function booleanEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  if (["1", "true", "yes", "on"].includes(raw.toLowerCase())) return true;
  if (["0", "false", "no", "off"].includes(raw.toLowerCase())) return false;
  throw new Error(`${name} must be a boolean`);
}

function workbookPaths() {
  const explicit = process.env.AIZE_QKZDP_WORKBOOKS;
  if (explicit) return JSON.parse(explicit).map((filename) => path.resolve(filename));
  if (process.env.AIZE_QKZDP_WORKBOOK) return [path.resolve(process.env.AIZE_QKZDP_WORKBOOK)];
  return ["qkzdp.xlsx", "zhdp.xlsx"].map((filename) => path.resolve(filename)).filter((filename) => fs.existsSync(filename));
}
