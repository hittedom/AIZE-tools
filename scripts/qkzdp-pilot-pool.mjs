import path from "node:path";
import { spawn } from "node:child_process";
import readline from "node:readline";

export class PilotWorkerPool {
  constructor(size, onEvent) {
    if (!Number.isInteger(size) || size < 1 || size > 16) throw new Error("AIZE_QKZDP_WORKERS must be between 1 and 16");
    this.sequence = 0;
    this.workers = Array.from({ length: size }, (_, index) => new PilotWorker(index + 1, onEvent));
  }

  run(task) {
    const worker = this.workers.reduce((selected, current) => current.load < selected.load ? current : selected, this.workers[0]);
    return worker.run({ id: ++this.sequence, method: "pilot", ...task });
  }

  async close() {
    await Promise.allSettled(this.workers.map((worker) => worker.close(++this.sequence)));
  }
}

class PilotWorker {
  constructor(index, onEvent) {
    this.index = index;
    this.onEvent = onEvent;
    this.queue = [];
    this.current = null;
    this.start();
  }

  get load() { return this.queue.length + (this.current ? 1 : 0); }

  start() {
    this.child = spawn(process.execPath, [path.resolve("scripts/qkzdp-pilot-worker.mjs")], {
      cwd: process.cwd(),
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, AIZE_QKZDP_WORKER_INDEX: String(this.index) }
    });
    this.child.stderr.on("data", (chunk) => process.stderr.write(`[pilot-${this.index}] ${chunk}`));
    readline.createInterface({ input: this.child.stdout }).on("line", (line) => this.message(line));
    this.child.on("exit", (code) => this.exited(code));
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
    const error = new Error(`Pilot worker ${this.index} exited: ${code}`);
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
