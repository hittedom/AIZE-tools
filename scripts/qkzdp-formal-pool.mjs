import path from "node:path";
import { spawn } from "node:child_process";
import readline from "node:readline";

export class FormalWorkerPool {
  constructor(size, onEvent, options = {}) {
    if (!Number.isInteger(size) || size < 1 || size > 32) throw new Error("AIZE_QKZDP_FORMAL_WORKERS must be between 1 and 32");
    this.sequence = 0;
    this.strategy = options.strategy ?? "sample";
    this.workers = Array.from({ length: size }, (_, index) => new FormalWorker(index + 1, onEvent));
  }

  async verify({ formation, language, trials }) {
    if (this.strategy === "sample") {
      const worker = this.workers.reduce((best, candidate) => candidate.load < best.load ? candidate : best);
      const part = await worker.run({ id: ++this.sequence, method: "verify", formation, language, trials });
      return aggregate([part], trials);
    }
    const active = this.workers.slice(0, Math.min(this.workers.length, trials));
    const base = Math.floor(trials / active.length);
    const remainder = trials % active.length;
    const parts = await Promise.all(active.map((worker, index) => worker.run({
      id: ++this.sequence,
      method: "verify",
      formation,
      language,
      trials: base + (index < remainder ? 1 : 0)
    })));
    return aggregate(parts, trials);
  }

  async close() {
    await Promise.allSettled(this.workers.map((worker) => worker.close(++this.sequence)));
  }
}

class FormalWorker {
  constructor(index, onEvent) {
    this.index = index;
    this.onEvent = onEvent;
    this.queue = [];
    this.current = null;
    this.start();
  }

  start() {
    this.child = spawn(process.execPath, [path.resolve("scripts/qkzdp-formal-worker.mjs")], {
      cwd: process.cwd(),
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, AIZE_QKZDP_WORKER_INDEX: String(this.index) }
    });
    this.child.stderr.on("data", (chunk) => process.stderr.write(`[formal-${this.index}] ${chunk}`));
    readline.createInterface({ input: this.child.stdout }).on("line", (line) => this.message(line));
    this.child.on("exit", (code) => this.exited(code));
  }

  get load() {
    return this.queue.length + (this.current ? 1 : 0);
  }

  run(request) {
    return new Promise((resolve, reject) => {
      this.queue.push({ request, resolve, reject });
      this.pump();
    });
  }

  pump() {
    if (this.current || !this.child || !this.queue.length) return;
    this.current = this.queue.shift();
    this.child.stdin.write(`${JSON.stringify(this.current.request)}\n`);
  }

  message(line) {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message.event) {
      this.onEvent(message);
      return;
    }
    if (!this.current || message.id !== this.current.request.id) return;
    const current = this.current;
    this.current = null;
    message.error ? current.reject(new Error(message.error.message)) : current.resolve(message.result);
    this.pump();
  }

  exited(code) {
    const error = new Error(`Formal worker ${this.index} exited: ${code}`);
    if (this.current) this.current.reject(error);
    for (const queued of this.queue.splice(0)) queued.reject(error);
    this.current = null;
    this.child = null;
  }

  async close(id) {
    if (!this.child) return;
    await this.run({ id, method: "close" }).catch(() => {});
  }
}

function aggregate(parts, requestedTrials) {
  const trials = parts.reduce((sum, part) => sum + part.trials, 0);
  const successes = parts.reduce((sum, part) => sum + part.successes, 0);
  const successWeight = (key) => {
    const weighted = parts.filter((part) => part.successes > 0 && Number.isFinite(part[key])).reduce((sum, part) => sum + part[key] * part.successes, 0);
    return successes ? weighted / successes : 0;
  };
  return {
    trials,
    requestedTrials,
    successes,
    successRate: trials ? successes / trials : 0,
    accepted: trials === requestedTrials && successes >= 196 && successes / trials >= 0.98,
    avgSunSpent: successWeight("avgSunSpent"),
    avgDurationCs: successWeight("avgDurationCs"),
    minInitialSun: parts.reduce((maximum, part) => Math.max(maximum, Number(part.minInitialSun) || 0), 0),
    failures: parts.flatMap((part) => part.failures ?? []).slice(0, 20),
    timing: aggregateTiming(parts)
  };
}

function aggregateTiming(parts) {
  const sum = (key) => parts.reduce((total, part) => total + Number(part.timing?.[key] ?? 0), 0);
  const rpc = {};
  for (const part of parts) {
    for (const [method, metric] of Object.entries(part.timing?.rpc ?? {})) {
      const current = rpc[method] ?? { calls: 0, wallTimeMs: 0 };
      current.calls += Number(metric.calls ?? 0);
      current.wallTimeMs += Number(metric.wallTimeMs ?? 0);
      rpc[method] = current;
    }
  }
  for (const metric of Object.values(rpc)) metric.wallTimeMs = Math.round(metric.wallTimeMs * 100) / 100;
  return {
    workerWallTimeMs: sum("wallTimeMs"),
    resetWallTimeMs: sum("resetWallTimeMs"),
    validationRpcWallTimeMs: sum("validationRpcWallTimeMs"),
    coordinatorWallTimeMs: sum("coordinatorWallTimeMs"),
    rpc
  };
}
