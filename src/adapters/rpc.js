import { spawn } from "node:child_process";
import readline from "node:readline";
import { AppError } from "../domain/errors.js";

export class JsonRpcAdapter {
  constructor(command, args = [], mode = "current") { this.command = command; this.args = args; this.mode = mode; this.sequence = 0; this.pending = new Map(); }
  async connect() {
    if (this.child) return;
    this.child = spawn(this.command, this.args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true, env: { ...process.env, AIZE_RPZE_MODE: this.mode } });
    this.child.stderr.on("data", (chunk) => process.stderr.write(`[native] ${chunk}`));
    readline.createInterface({ input: this.child.stdout }).on("line", (line) => {
      let message; try { message = JSON.parse(line); } catch { return; }
      const pending = this.pending.get(message.id); if (!pending) return;
      this.pending.delete(message.id);
      message.error ? pending.reject(new AppError("NATIVE_RPC", message.error.message ?? String(message.error), 500)) : pending.resolve(message.result);
    });
    this.child.on("exit", (code) => { for (const pending of this.pending.values()) pending.reject(new AppError("NATIVE_EXIT", `Native bridge exited: ${code}`, 500)); this.pending.clear(); this.child = null; });
    await this.call("ping", {});
  }
  call(method, params) {
    const id = ++this.sequence;
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.child.stdin.write(`${JSON.stringify({ id, method, params })}\n`); });
  }
  async start(formation) { await this.connect(); return this.call("start", { formation }); }
  async attach(formation) { await this.connect(); return this.call("attach", { formation }); }
  async placePlants(formation) { await this.connect(); return this.call("placePlants", { formation }); }
  async resetField(formation) { await this.connect(); return this.call("resetField", { formation }); }
  async spawn(zombies) { return this.call("spawn", { zombies }); }
  async step(cs) { return this.call("step", { cs }); }
  async stepAndSnapshot(cs) { return this.call("stepSnapshot", { cs }); }
  async snapshot() { await this.connect(); return this.call("snapshot", {}); }
  async setSun(sun) { await this.connect(); return this.call("setSun", { sun }); }
  async advanceRound() { await this.connect(); return this.call("advanceRound", {}); }
  async extractFormation() { await this.connect(); return this.call("extractFormation", {}); }
  async autoCollectStatus() { await this.connect(); return this.call("autoCollectStatus", {}); }
  async setAutoCollect(enabled) { await this.connect(); return this.call("setAutoCollect", { enabled }); }
  async gameSpeedStatus() { await this.connect(); return this.call("gameSpeedStatus", {}); }
  async setGameSpeed(multiplier) { await this.connect(); return this.call("setGameSpeed", { multiplier }); }
  async close() { if (!this.child) return; try { await this.call("close", {}); } catch {} this.child.kill(); this.child = null; }
}
