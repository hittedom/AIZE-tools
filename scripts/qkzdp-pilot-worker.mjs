import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { JsonRpcAdapter } from "../src/adapters/rpc.js";
import { executeScript } from "../src/domain/executor.js";

const config = {
  worker: Number(process.env.AIZE_QKZDP_WORKER_INDEX ?? 0),
  python: process.env.AIZE_PYTHON ?? path.resolve(".python311", "python.exe"),
  rpzeArgs: process.env.AIZE_QKZDP_RPZE_ARGS ? JSON.parse(process.env.AIZE_QKZDP_RPZE_ARGS) : ["native/rpze_bridge.py"],
  toolkitCommand: path.resolve(process.env.IZE_TOOLKIT_COMMAND ?? "native/bin/aize_toolkit_bridge.exe"),
  pilotWallTimeMs: Number(process.env.AIZE_QKZDP_PILOT_TIMEOUT_MS ?? 30000),
  rotateAfter: Number(process.env.AIZE_QKZDP_PILOT_ROTATE_AFTER ?? 6)
};

const launchLockFile = path.resolve(process.env.AIZE_QKZDP_LAUNCH_LOCK ?? "data/qkzdp-pilot-launch.lock");

let pilot = null;
let closing = false;
const lines = readline.createInterface({ input: process.stdin });

lines.on("line", async (line) => {
  let request;
  try {
    request = JSON.parse(line);
    if (request.method === "close") {
      closing = true;
      await closePilot();
      send({ id: request.id, result: { ok: true } });
      process.exit(0);
    }
    const result = await evaluatePilot(request.formation, request.language);
    send({ id: request.id, result });
  } catch (error) {
    send({ id: request?.id, error: { message: error?.stack ?? String(error) } });
  }
});

lines.on("close", shutdown);
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

async function evaluatePilot(formation, language) {
  if (pilot?.runs >= config.rotateAfter) await closePilot();
  try {
    const result = await executePilot(formation, language, await getPilot(formation));
    pilot.runs += 1;
    return result;
  } catch (error) {
    if (!isPilotReconnectError(error)) throw error;
    await closePilot();
    const result = await executePilot(formation, language, await getPilot(formation));
    pilot.runs += 1;
    return result;
  }
}

function executePilot(formation, language, adapter) {
  return executeScript({
    formation,
    script: language,
    adapter,
    closeAdapter: false,
    requireGoal: true,
    advanceRoundOnSuccess: false,
    maxWallTimeMs: config.pilotWallTimeMs,
    goalPollCs: 20,
    visualPollCs: 20,
    afterStart: async (current) => current.setGameSpeed(10)
  });
}

async function getPilot(formation) {
  if (pilot) return pilot.adapter;
  const pid = await withLaunchLock(async () => {
    const launcher = new JsonRpcAdapter(config.python, config.rpzeArgs, "test");
    try {
      const started = await launcher.start(formation);
      const launchedPid = Number(started.pid);
      if (!Number.isInteger(launchedPid) || launchedPid <= 0) throw new Error("RPZE launcher did not return a PVZ PID");
      await launcher.detach();
      return launchedPid;
    } catch (error) {
      await launcher.close();
      throw error;
    }
  });
  const adapter = new JsonRpcAdapter(config.toolkitCommand, [], "current", { PVZ_PID: String(pid) });
  await adapter.connect();
  await adapter.setAutoCollect(true);
  await adapter.setGameSpeed(10);
  pilot = { adapter, pid, runs: 0 };
  send({ event: "pilot-process-started", worker: config.worker, pid, speed: 10 });
  return adapter;
}

async function closePilot() {
  if (!pilot) return;
  const current = pilot;
  pilot = null;
  try { await current.adapter.close(); } catch {}
  try { process.kill(current.pid); } catch {}
  send({ event: "pilot-process-stopped", worker: config.worker, pid: current.pid });
}

function isPilotReconnectError(error) {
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
  await closePilot();
  process.exit(0);
}
