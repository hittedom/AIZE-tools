import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { performance } from "node:perf_hooks";
import { JsonRpcAdapter } from "../src/adapters/rpc.js";
import { runTrials } from "../src/domain/executor.js";
import { loadTimingConfig } from "../src/infrastructure/timing-config.js";

const config = {
  worker: Number(process.env.AIZE_QKZDP_WORKER_INDEX ?? 0),
  python: process.env.AIZE_PYTHON ?? path.resolve(".python311", "python.exe"),
  rpzeArgs: process.env.AIZE_QKZDP_RPZE_ARGS ? JSON.parse(process.env.AIZE_QKZDP_RPZE_ARGS) : ["native/rpze_bridge.py"],
  maxBatchWallTimeMs: Number(process.env.AIZE_QKZDP_FORMAL_TIMEOUT_MS ?? 120000),
  rotateAfterTrials: Number(process.env.AIZE_QKZDP_FORMAL_ROTATE_TRIALS ?? 2000)
};

const launchLockFile = path.resolve(process.env.AIZE_QKZDP_LAUNCH_LOCK ?? "data/qkzdp-pilot-launch.lock");
let adapter = null;
let adapterPid = null;
let completedTrials = 0;
let closing = false;
const lines = readline.createInterface({ input: process.stdin });

lines.on("line", async (line) => {
  let request;
  try {
    request = JSON.parse(line);
    if (request.method === "close") {
      closing = true;
      await closeAdapter();
      send({ id: request.id, result: { ok: true } });
      process.exit(0);
    }
    const result = await verifyPartition(request.formation, request.language, request.trials);
    send({ id: request.id, result });
  } catch (error) {
    send({ id: request?.id, error: { message: error?.stack ?? String(error) } });
  }
});

lines.on("close", shutdown);
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

async function verifyPartition(formation, language, trials) {
  if (completedTrials >= config.rotateAfterTrials) await closeAdapter();
  try {
    const summary = await executePartition(formation, language, trials, await getAdapter(formation));
    completedTrials += summary.trials;
    return summary;
  } catch (error) {
    if (!isReconnectError(error)) throw error;
    await closeAdapter();
    const summary = await executePartition(formation, language, trials, await getAdapter(formation));
    completedTrials += summary.trials;
    return summary;
  }
}

async function executePartition(formation, language, trials, sharedAdapter) {
  sharedAdapter.resetTimingMetrics?.();
  const started = performance.now();
  const summary = await runTrials({
    formation,
    script: language,
    trials,
    minSuccessRate: 0,
    maxBatchWallTimeMs: config.maxBatchWallTimeMs,
    sharedAdapter,
    closeSharedAdapter: false,
    reuseAdapter: true,
    requireGoal: true,
    timingConfig: loadTimingConfig(),
    adapterFactory: () => sharedAdapter
  });
  const wallTimeMs = performance.now() - started;
  const rpc = sharedAdapter.timingMetrics?.() ?? {};
  const resetWallTimeMs = rpc.start?.wallTimeMs ?? 0;
  const rpcWallTimeMs = Object.values(rpc).reduce((sum, metric) => sum + metric.wallTimeMs, 0);
  return {
    ...summary,
    timing: {
      wallTimeMs: Math.round(wallTimeMs * 100) / 100,
      resetWallTimeMs,
      validationRpcWallTimeMs: Math.max(0, Math.round((rpcWallTimeMs - resetWallTimeMs) * 100) / 100),
      coordinatorWallTimeMs: Math.max(0, Math.round((wallTimeMs - rpcWallTimeMs) * 100) / 100),
      rpc
    }
  };
}

async function getAdapter(formation) {
  if (adapter) return adapter;
  const next = new JsonRpcAdapter(config.python, config.rpzeArgs, "test");
  try {
    const started = await withLaunchLock(() => next.start(formation));
    adapterPid = Number(started.pid);
    if (!Number.isInteger(adapterPid) || adapterPid <= 0) throw new Error("RPZE formal worker did not return a PVZ PID");
    await next.setAutoCollect(true);
  } catch (error) {
    await next.close();
    throw error;
  }
  adapter = next;
  completedTrials = 0;
  send({ event: "formal-process-started", worker: config.worker, pid: adapterPid });
  return adapter;
}

async function closeAdapter() {
  if (!adapter) return;
  const current = adapter;
  const pid = adapterPid;
  adapter = null;
  adapterPid = null;
  completedTrials = 0;
  try { await current.close(); } catch {}
  send({ event: "formal-process-stopped", worker: config.worker, pid });
}

function isReconnectError(error) {
  return /process has exited|Native bridge exited|not running|No PlantsVsZombies|Remote game operation|remote game call timed out|ReadProcessMemory|Win32 error 299|0xC0000005|game clock did not advance|waitMutex: abandoned/i.test(error?.message ?? "");
}

async function withLaunchLock(operation) {
  fs.mkdirSync(path.dirname(launchLockFile), { recursive: true });
  let handle;
  while (!handle) {
    try {
      handle = fs.openSync(launchLockFile, "wx");
      fs.writeFileSync(handle, `${process.pid}\n`, "utf8");
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      try {
        if (Date.now() - fs.statSync(launchLockFile).mtimeMs > 60000) fs.rmSync(launchLockFile, { force: true });
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  try {
    return await operation();
  } finally {
    fs.closeSync(handle);
    fs.rmSync(launchLockFile, { force: true });
  }
}

function send(value) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

async function shutdown() {
  if (closing) return;
  closing = true;
  await closeAdapter();
  process.exit(0);
}
