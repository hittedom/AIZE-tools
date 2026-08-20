import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "../src/server.js";
import { AizeService, isStaleGameProcessError } from "../src/application/service.js";

test("HTTP ???????????", async () => {
  const filename = path.resolve(".test-data", `api-${process.pid}-${Date.now()}.sqlite`);
  const server = createServer({ databaseFile: filename, adapter: "simulator" });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const health = await fetch(`http://127.0.0.1:${port}/health`).then((response) => response.json());
  const template = await fetch(`http://127.0.0.1:${port}/api/language/template`).then((response) => response.json());
  assert.equal(health.status, "ok"); assert.equal(template.version, 1);
  await new Promise((resolve) => server.close(resolve));
  for (const suffix of ["", "-shm", "-wal"]) fs.rmSync(`${filename}${suffix}`, { force: true });
});

test("database export endpoint returns a downloadable SQLite snapshot", async () => {
  let exportCalls = 0;
  const database = {
    async exportTo(filename) {
      exportCalls += 1;
      fs.writeFileSync(filename, "SQLite snapshot");
      return { solutions: 125 };
    },
    close() {}
  };
  const service = { async close() {} };
  const server = createServer({ database, service });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const response = await fetch(`http://127.0.0.1:${port}/api/database/export`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/vnd.sqlite3");
  assert.match(response.headers.get("content-disposition"), /aize-solutions-.*\.db/);
  assert.equal(response.headers.get("x-aize-solutions"), "125");
  assert.equal(await response.text(), "SQLite snapshot");
  assert.equal(exportCalls, 1);
  await new Promise((resolve) => server.close(resolve));
});

test("IZE calculator endpoint receives the current 5x5 formation", async () => {
  const filename = path.resolve(".test-data", `ize-api-${process.pid}-${Date.now()}.sqlite`);
  let receivedFormation;
  const server = createServer({
    databaseFile: filename,
    adapter: "simulator",
    calculateIze: async (formation) => {
      receivedFormation = formation;
      return { mode: "standard", columns: ["pole"], rows: [{ row: 1, values: [{ text: "3", rating: 1 }] }] };
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const response = await fetch(`http://127.0.0.1:${port}/api/ize/calculate`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ formationText: "1\n150\nh t w 3 s\nz 1 y l j\nd h 5 h o\nh h b z c\nh h h 0 0" })
  });
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(receivedFormation.plants[0].join(" "), "h t w 3 s");
  assert.equal(result.rows[0].values[0].text, "3");
  await new Promise((resolve) => server.close(resolve));
  for (const suffix of ["", "-shm", "-wal"]) fs.rmSync(`${filename}${suffix}`, { force: true });
});

test("placement template HTTP API persists, updates and deletes templates", async () => {
  const filename = path.resolve(".test-data", `template-api-${process.pid}-${Date.now()}.sqlite`);
  const server = createServer({ databaseFile: filename, adapter: "simulator" });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}/api/placement-templates`;
  const createdResponse = await fetch(base, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: "browser-template", name: "Browser Template", nodes: [{ id: "n1", zombieType: "imp", row: 1, col: 6 }], executionTimeoutCs: 60000, variableRow: true })
  });
  const created = await createdResponse.json();
  assert.equal(createdResponse.status, 201);
  assert.equal(created.template.id, "browser-template");
  let templates = await fetch(base).then((response) => response.json());
  assert.equal(templates.templates.length, 1);
  const updated = await fetch(`${base}/browser-template`, {
    method: "PUT", headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...created.template, name: "Renamed Template" })
  }).then((response) => response.json());
  assert.equal(updated.template.name, "Renamed Template");
  const deleted = await fetch(`${base}/browser-template`, { method: "DELETE" }).then((response) => response.json());
  assert.equal(deleted.deleted, true);
  templates = await fetch(base).then((response) => response.json());
  assert.deepEqual(templates.templates, []);
  await new Promise((resolve) => server.close(resolve));
  for (const suffix of ["", "-shm", "-wal"]) fs.rmSync(`${filename}${suffix}`, { force: true });
});

test("native batch verification selects the configured RPZE jump-frame bridge", () => {
  const service = new AizeService({}, { adapter: "toolkit", batchRpcCommand: "python311", batchRpcArgs: ["native/rpze_bridge.py"] });
  const adapter = service.batchAdapterFactory(1, false);
  assert.equal(adapter.command, "python311");
  assert.deepEqual(adapter.args, ["native/rpze_bridge.py"]);
  assert.equal(adapter.mode, "test");
});

test("native batch adapter is reused until service shutdown", async () => {
  let created = 0;
  let closed = 0;
  const autoCollectValues = [];
  const service = new AizeService({}, { adapter: "toolkit", batchRpcCommand: "unused" });
  service.batchAdapterFactory = () => {
    created += 1;
    return {
      async setAutoCollect(enabled) { autoCollectValues.push(enabled); },
      async close() { closed += 1; }
    };
  };
  assert.equal(service.getBatchAdapter(), service.getBatchAdapter());
  assert.equal(created, 1);
  assert.equal(await service.prepareBatchAdapter(), service.getBatchAdapter());
  assert.deepEqual(autoCollectValues, [true]);
  await service.close();
  assert.equal(closed, 1);
});

test("distributed admission stores only a 196 of 200 result", () => {
  let saved;
  let candidate;
  const service = new AizeService({
    saveVerified(record) { saved = record; return { updated: true }; },
    recordSolutionCandidate(record) { candidate = record; }
  });
  const formationText = "1\n2000\nh h h h h\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0";
  const language = { version: 1, entry: "success", nodes: { success: { actions: [], transition: { type: "finish", result: "success" } } } };
  const rejected = service.admitVerified({ formationText, language, summary: { trials: 200, successes: 195, avgSunSpent: 50, avgDurationCs: 100, minInitialSun: 50 } });
  assert.equal(rejected.accepted, false);
  assert.equal(candidate, undefined);
  const accepted = service.admitVerified({ formationText, language, summary: { trials: 200, successes: 196, avgSunSpent: 50, avgDurationCs: 100, minInitialSun: 50 } });
  assert.equal(accepted.accepted, true);
  assert.equal(accepted.stored, true);
  assert.equal(saved.successRate, 0.98);
  assert.equal(saved.trials, 200);
  assert.equal(candidate.testType, "distributed-batch");
  assert.equal(candidate.requiredSun, 50);
  assert.equal(candidate.minInitialSun, 50);
});

test("stale Toolkit process errors are recognized for automatic reconnect", () => {
  assert.equal(isStaleGameProcessError({ code: "NATIVE_RPC", message: "class std::runtime_error: The PVZ process has exited" }), true);
  assert.equal(isStaleGameProcessError({ code: "NATIVE_RPC", message: "The PVZ process identity changed" }), true);
  assert.equal(isStaleGameProcessError({ code: "NATIVE_EXIT", message: "Native bridge exited: 1" }), true);
  assert.equal(isStaleGameProcessError({ code: "NATIVE_RPC", message: "ControllerError: pid 28544 - waitMutex: abandoned" }), true);
  assert.equal(isStaleGameProcessError({ code: "NATIVE_RPC", message: "Placed zombie was not created" }), false);
});

test("plant placement reconnects after the previous PVZ process exits", async () => {
  let staleClosed = false;
  const staleAdapter = {
    async placePlants() {
      const error = new Error("class std::runtime_error: The PVZ process has exited");
      error.code = "NATIVE_RPC";
      throw error;
    },
    async close() { staleClosed = true; }
  };
  let freshClosed = false;
  const freshAdapter = {
    async placePlants() { return { ok: true, pid: 22, sun: 150 }; },
    async close() { freshClosed = true; }
  };
  const service = new AizeService({}, { adapter: "toolkit", rpcCommand: "unused" });
  const adapters = [staleAdapter, freshAdapter];
  service.currentAdapterFactory = () => adapters.shift();
  const result = await service.placeFormation("1\n150\nh h h h 1\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0");
  assert.equal(staleClosed, true);
  assert.equal(freshClosed, true);
  assert.equal(result.ok, true);
  assert.equal(result.pid, 22);
});

test("field reset uses a fresh current-game bridge for every operation", async () => {
  let receivedFormation;
  let created = 0;
  let closed = 0;
  const service = new AizeService({}, {
    adapter: "toolkit",
    rpcCommand: "native/bin/aize_toolkit_bridge.exe"
  });
  service.currentAdapterFactory = () => {
    created += 1;
    return {
      async resetField(formation) {
        receivedFormation = formation;
        return { ok: true, pid: 321, sun: 150, brainRows: [1, 3, 5] };
      },
      async close() { closed += 1; }
    };
  };
  const result = await service.resetField("1 3 5\n150\nh h h h h\n0 0 0 0 0\nh h h h h\n0 0 0 0 0\nh h h h h");
  await service.resetField("1 3 5\n150\nh h h h h\n0 0 0 0 0\nh h h h h\n0 0 0 0 0\nh h h h h");
  assert.deepEqual(receivedFormation.targetRows, [1, 3, 5]);
  assert.equal(result.pid, 321);
  assert.equal(created, 2);
  assert.equal(closed, 2);
  await service.close();
  assert.equal(closed, 2);
});

test("field reset requests are serialized", async () => {
  const events = [];
  let releaseFirst;
  const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
  let created = 0;
  const service = new AizeService({}, { adapter: "toolkit", rpcCommand: "unused" });
  service.currentAdapterFactory = () => {
    created += 1;
    const id = created;
    return {
      async resetField() {
        events.push(`start-${id}`);
        if (id === 1) await firstGate;
        events.push(`finish-${id}`);
        return { ok: true, pid: id, sun: 150, brainRows: [1] };
      },
      async close() { events.push(`close-${id}`); }
    };
  };
  const formationText = "1\n150\nh h h h h\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0";
  const first = service.resetField(formationText);
  while (!events.includes("start-1")) await new Promise((resolve) => setImmediate(resolve));
  const second = service.resetField(formationText);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(events, ["start-1"]);
  releaseFirst();
  await Promise.all([first, second]);
  assert.deepEqual(events, ["start-1", "finish-1", "close-1", "start-2", "finish-2", "close-2"]);
});

test("field reset retries with a fresh current-game bridge after a PVZ restart", async () => {
  let staleClosed = false;
  let freshClosed = false;
  const stale = {
    async resetField() {
      const error = new Error("RuntimeError: No running PlantsVsZombies.exe process was found");
      error.code = "NATIVE_RPC";
      throw error;
    },
    async close() { staleClosed = true; }
  };
  const fresh = {
    async resetField() { return { ok: true, pid: 654, sun: 150, brainRows: [1] }; },
    async close() { freshClosed = true; }
  };
  const service = new AizeService({}, { adapter: "toolkit", rpcCommand: "native/bin/aize_toolkit_bridge.exe" });
  const adapters = [stale, fresh];
  service.currentAdapterFactory = () => adapters.shift();
  const result = await service.resetField("1\n150\nh h h h h\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0");
  assert.equal(staleClosed, true);
  assert.equal(result.pid, 654);
  assert.equal(freshClosed, true);
});

test("current-game operations close the retained batch bridge first", async () => {
  let batchClosed = false;
  let currentCalled = false;
  const service = new AizeService({}, { adapter: "toolkit", rpcCommand: "unused" });
  service.batchAdapter = { async close() { batchClosed = true; } };
  service.currentAdapterFactory = () => ({
    async snapshot() { currentCalled = true; return { ok: true }; },
    async close() {}
  });
  await service.gameSnapshot();
  assert.equal(batchClosed, true);
  assert.equal(service.batchAdapter, null);
  assert.equal(currentCalled, true);
});

test("field reset immediately cancels an active execution before resetting", async () => {
  const events = [];
  let rejectStep;
  const executionAdapter = {
    async start() { events.push("execution-start"); },
    async setAutoCollect() {},
    async setGameSpeed() {},
    async snapshot() { return { timeCs: 0, sun: 150, plants: [], zombies: [], targetRowsCompleted: [], goalReached: false }; },
    async stepAndSnapshot() { return new Promise((resolve, reject) => { rejectStep = reject; }); },
    terminate() { events.push("execution-terminate"); rejectStep?.(Object.assign(new Error("cancelled"), { code: "NATIVE_CANCELLED" })); },
    async close() { events.push("execution-close"); }
  };
  const resetAdapter = {
    async resetField() { events.push("field-reset"); return { ok: true, pid: 77, sun: 150, brainRows: [1] }; },
    async close() { events.push("reset-close"); }
  };
  const service = new AizeService({ recordRun() {} }, { adapter: "toolkit", rpcCommand: "unused" });
  const adapters = [executionAdapter, resetAdapter];
  service.currentAdapterFactory = () => adapters.shift();
  const execution = service.execute({
    formationText: "1\n150\nh h h h h\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0",
    language: {
      version: 1,
      entry: "wait",
      nodes: {
        wait: { actions: [{ op: "wait", until: { kind: "time.gte", value: 1000 }, pollCs: 1 }], transition: { type: "goto", target: "success" } },
        success: { actions: [], transition: { type: "finish", result: "success" } }
      }
    }
  });
  while (!rejectStep) await new Promise((resolve) => setImmediate(resolve));
  await assert.rejects(service.execute({
    formationText: "1\n150\nh h h h h\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0",
    language: { version: 1, entry: "success", nodes: { success: { actions: [], transition: { type: "finish", result: "success" } } } }
  }), (error) => error.code === "EXECUTION_BUSY");
  const reset = await service.resetField("1\n150\nh h h h h\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0");
  await assert.rejects(execution, (error) => error.code === "EXECUTION_CANCELLED");
  assert.equal(reset.ok, true);
  assert.ok(events.indexOf("execution-terminate") < events.indexOf("field-reset"));
  assert.ok(events.indexOf("execution-close") < events.indexOf("field-reset"));
});

test("execution endpoint always targets the current game", async () => {
  let received;
  const database = { close() {} };
  const service = {
    async execute(input) {
      received = input;
      return { success: true };
    },
    async close() {}
  };
  const server = createServer({ database, service });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const response = await fetch(`http://127.0.0.1:${port}/api/executions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ simulator: true, resetField: false, formationText: "formation", language: "language" })
  }).then((item) => item.json());
  assert.equal(response.success, true);
  assert.equal(received.simulator, false);
  assert.equal(received.resetField, false);
  await new Promise((resolve) => server.close(resolve));
});

test("non-rush execution never advances after a successful run", async () => {
  let advanceCalls = 0;
  let candidate;
  const adapter = {
    async start() {},
    async snapshot() { return { timeCs: 1, sun: 150, plants: [], zombies: [], goalReached: true, targetRowsCompleted: [1] }; },
    async advanceRound() {
      advanceCalls += 1;
      return { ok: true, completedRound: 1, nextRound: 2, nextBoardBrains: 5, giftDue: false, giftClaimed: true };
    },
    async setAutoCollect() {},
    async setGameSpeed() {},
    async close() {}
  };
  const database = { recordRun() {}, recordSolutionCandidate(record) { candidate = record; } };
  const service = new AizeService(database, { adapter: "simulator" });
  service.adapterFactory = () => adapter;
  const result = await service.execute({
    formationText: "1\n150\nh h h h h\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0",
    language: JSON.stringify({ version: 1, entry: "success", nodes: { success: { actions: [], transition: { type: "finish", result: "success" } } } }),
    mode: "single-lane",
    resetField: true
  });
  assert.equal(result.success, true);
  assert.equal(result.advancedToRound, null);
  assert.equal(advanceCalls, 0);
  assert.equal(candidate.testType, "single");
  assert.equal(candidate.trials, 1);
  assert.equal(candidate.requiredSun, result.sunSpent);
  assert.equal(candidate.minInitialSun, result.minInitialSun);
});

test("rush execution does not advance when only selected target brains are eaten", async () => {
  let attachedTargets;
  let advanceCalls = 0;
  const adapter = {
    async attach(formation) { attachedTargets = formation.targetRows; },
    async snapshot() { return { timeCs: 1, sun: 150, plants: [], zombies: [], goalReached: false, targetRowsCompleted: [1] }; },
    async advanceRound() { advanceCalls += 1; return { ok: true }; },
    async setAutoCollect() {},
    async setGameSpeed() {},
    async close() {}
  };
  const service = new AizeService({ recordRun() {} }, { adapter: "toolkit", rpcCommand: "unused" });
  service.currentAdapterFactory = () => adapter;
  const result = await service.execute({
    formationText: "1\n150\nh h h h h\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0",
    language: { version: 1, entry: "success", nodes: { success: { actions: [], transition: { type: "finish", result: "success" } } } },
    mode: "rush",
    resetField: false
  });
  assert.deepEqual(attachedTargets, [1, 2, 3, 4, 5]);
  assert.equal(result.success, false);
  assert.equal(advanceCalls, 0);
});

test("rush execution advances only after all five brains are eaten", async () => {
  let attachedTargets;
  let advanceCalls = 0;
  const adapter = {
    async attach(formation) { attachedTargets = formation.targetRows; },
    async snapshot() { return { timeCs: 1, sun: 150, plants: [], zombies: [], goalReached: true, targetRowsCompleted: [1, 2, 3, 4, 5] }; },
    async advanceRound() {
      advanceCalls += 1;
      return { ok: true, completedRound: 1, nextRound: 2, nextBoardBrains: 5, giftDue: false, giftClaimed: true };
    },
    async setAutoCollect() {},
    async setGameSpeed() {},
    async close() {}
  };
  const service = new AizeService({ recordRun() {}, recordSolutionCandidate() {} }, { adapter: "toolkit", rpcCommand: "unused" });
  service.currentAdapterFactory = () => adapter;
  const result = await service.execute({
    formationText: "1\n150\nh h h h h\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0",
    language: { version: 1, entry: "success", nodes: { success: { actions: [], transition: { type: "finish", result: "success" } } } },
    mode: "rush",
    resetField: false
  });
  assert.deepEqual(attachedTargets, [1, 2, 3, 4, 5]);
  assert.equal(result.success, true);
  assert.equal(result.advancedToRound, 2);
  assert.equal(advanceCalls, 1);
});

test("rush execution can stop after success when automatic advance is disabled", async () => {
  let advanceCalls = 0;
  const adapter = {
    async attach() {},
    async snapshot() { return { timeCs: 1, sun: 150, plants: [], zombies: [], goalReached: true, targetRowsCompleted: [1, 2, 3, 4, 5] }; },
    async advanceRound() { advanceCalls += 1; return { ok: true }; },
    async setAutoCollect() {},
    async setGameSpeed() {},
    async close() {}
  };
  const service = new AizeService({ recordRun() {}, recordSolutionCandidate() {} }, { adapter: "toolkit", rpcCommand: "unused" });
  service.currentAdapterFactory = () => adapter;
  const result = await service.execute({
    formationText: "1\n150\nh h h h h\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0",
    language: { version: 1, entry: "success", nodes: { success: { actions: [], transition: { type: "finish", result: "success" } } } },
    mode: "rush", resetField: false, autoAdvance: false
  });
  assert.equal(result.success, true);
  assert.equal(result.advancedToRound, null);
  assert.equal(result.autoAdvance, false);
  assert.equal(advanceCalls, 0);
});

test("rush execution pauses automatic advance after every third round for the gift", async () => {
  let advanceCalls = 0;
  const adapter = {
    async attach() {},
    async snapshot() { return { timeCs: 1, endlessRound: 3, sun: 150, plants: [], zombies: [], goalReached: true, targetRowsCompleted: [1, 2, 3, 4, 5] }; },
    async advanceRound() { advanceCalls += 1; return { ok: true }; },
    async setAutoCollect() {},
    async setGameSpeed() {},
    async close() {}
  };
  const service = new AizeService({ recordRun() {}, recordSolutionCandidate() {} }, { adapter: "toolkit", rpcCommand: "unused" });
  service.currentAdapterFactory = () => adapter;
  const result = await service.execute({
    formationText: "1\n150\nh h h h h\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0",
    language: { version: 1, entry: "success", nodes: { success: { actions: [], transition: { type: "finish", result: "success" } } } },
    mode: "rush", resetField: false, autoAdvance: true
  });
  assert.equal(result.success, true);
  assert.equal(result.autoAdvancePausedForGift, true);
  assert.equal(result.giftDue, true);
  assert.equal(result.giftClaimed, false);
  assert.equal(result.advancedToRound, null);
  assert.equal(advanceCalls, 0);
});

test("repair attempts are stored on success and on failures with manual actions", async () => {
  const stored = [];
  let resultIndex = 0;
  const results = [
    { success: true, failureReason: null, sunSpent: 50, minInitialSun: 50, repairObservations: [] },
    { success: false, failureReason: "goal not reached", sunSpent: 50, minInitialSun: 50, repairObservations: [{ repairNodeId: "repair-1", observedAtCs: 20, snapshotBefore: {}, action: { op: "spawn_group", groupSize: 2, totalSunCost: 100, zombies: [{ zombieType: "imp", row: 1 }, { zombieType: "imp", row: 1 }] } }] },
    { success: false, failureReason: "goal not reached", sunSpent: 50, minInitialSun: 50, repairObservations: [] }
  ];
  const database = {
    recordRun() { return { lastInsertRowid: resultIndex + 1 }; },
    recordSolutionCandidate() {},
    recordRepairAttempt(record) { stored.push(record); return { attempt: { id: stored.length } }; }
  };
  const service = new AizeService(database, { adapter: "toolkit", rpcCommand: "unused" });
  service.withCurrentAdapterRetry = async () => results[resultIndex++];
  const language = { version: 1, entry: "success", meta: { editor: "aize-visual-v1", visualNodes: [{ id: "repair-1", nodeMode: "repair_observe", row: 1 }] }, nodes: { success: { actions: [], transition: { type: "finish", result: "success" } } } };
  const input = { formationText: "1\n150\nh h h h h\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0", language, mode: "human" };
  const success = await service.execute(input);
  const failedWithRepair = await service.execute(input);
  const failedWithoutRepair = await service.execute(input);
  assert.equal(success.repairStored, true);
  assert.equal(failedWithRepair.repairStored, true);
  assert.equal(failedWithoutRepair.repairStored, false);
  assert.equal(stored.length, 2);
  assert.equal(stored[0].success, true);
  assert.equal(stored[1].success, false);
  assert.equal(stored[1].actions.length, 1);
});

test("repair observer nodes are rejected by batch verification", async () => {
  const service = new AizeService({}, { adapter: "simulator" });
  await assert.rejects(() => service.verifyNow({
    formationText: "1\n150\nh h h h h\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0",
    language: { version: 1, entry: "success", meta: { editor: "aize-visual-v1", visualNodes: [{ id: "repair-1", nodeMode: "repair_observe", row: 1 }] }, nodes: { success: { actions: [], transition: { type: "finish", result: "success" } } } },
    trials: 200, minSuccessRate: 0.98, store: false, simulator: true
  }), (error) => error.code === "REPAIR_SINGLE_EXECUTION_ONLY");
});

test("implicit human repair inserts a repair node before the current execution frontier and stores it", async () => {
  let candidate;
  let repairRecord;
  const database = {
    recordRun() { return { lastInsertRowid: 9 }; },
    recordSolutionCandidate(record) { candidate = record; },
    recordRepairAttempt(record) { repairRecord = record; return { attempt: { id: 1 } }; }
  };
  const service = new AizeService(database, { adapter: "toolkit", rpcCommand: "unused" });
  service.withCurrentAdapterRetry = async () => ({
    success: true, failureReason: null, sunSpent: 75, minInitialSun: 75,
    repairObservations: [{
      repairNodeId: "implicit:4:n3", implicit: true, row: 4, insertionBeforeNodeId: "n3", observedAtCs: 30,
      snapshotBefore: { timeCs: 29, sun: 150 },
      action: { op: "spawn_group", groupSize: 2, totalSunCost: 100, zombies: [{ zombieType: "imp", row: 4 }, { zombieType: "imp", row: 4 }] }
    }]
  });
  const language = {
    version: 1, entry: "success",
    meta: { editor: "aize-visual-v1", visualNodes: [
      { id: "n1", zombieType: "imp", row: 1, col: 6 },
      { id: "n2", zombieType: "cone", row: 2, col: 6 },
      { id: "n3", zombieType: "bucket", row: 3, col: 6 }
    ] },
    nodes: { success: { actions: [], transition: { type: "finish", result: "success" } } }
  };
  const result = await service.execute({
    formationText: "1\n150\nh h h h h\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0",
    language, mode: "human"
  });
  assert.equal(result.repairStored, true);
  const nodes = candidate.script.meta.visualNodes;
  assert.deepEqual(nodes.map((node) => node.id), ["n1", "n2", "repair_auto_4", "n3"]);
  assert.equal(nodes[2].row, 4);
  assert.equal(nodes[2].implicit, true);
  assert.deepEqual(nodes[2].allowedZombieTypes, ["imp"]);
  assert.equal(repairRecord.repairNodes[0].id, "repair_auto_4");
  assert.equal(repairRecord.actions[0].repairNodeId, "repair_auto_4");
  assert.deepEqual(repairRecord.script.meta.visualNodes.map((node) => node.id), ["n1", "n2", "repair_auto_4", "n3"]);
});

test("failed execution without explicit repair nodes stores implicit human intervention as a negative", async () => {
  let candidateCalls = 0;
  let repairRecord;
  const database = {
    recordRun() { return { lastInsertRowid: 10 }; },
    recordSolutionCandidate() { candidateCalls += 1; },
    recordRepairAttempt(record) { repairRecord = record; return { attempt: { id: 2 } }; }
  };
  const service = new AizeService(database, { adapter: "toolkit", rpcCommand: "unused" });
  service.withCurrentAdapterRetry = async () => ({
    success: false, failureReason: "goal not reached", sunSpent: 50, minInitialSun: 50,
    repairObservations: [{ repairNodeId: "implicit:2:end", implicit: true, row: 2, insertionBeforeNodeId: null, observedAtCs: 40, snapshotBefore: {}, action: { op: "spawn_group", groupSize: 1, totalSunCost: 50, zombies: [{ zombieType: "imp", row: 2 }] } }]
  });
  const result = await service.execute({
    formationText: "1\n150\nh h h h h\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0",
    language: { version: 1, entry: "success", meta: { editor: "aize-visual-v1", visualNodes: [{ id: "n1", zombieType: "imp", row: 1, col: 6 }] }, nodes: { success: { actions: [], transition: { type: "finish", result: "success" } } } },
    mode: "human"
  });
  assert.equal(result.repairStored, true);
  assert.equal(candidateCalls, 0);
  assert.equal(repairRecord.success, false);
  assert.equal(repairRecord.repairNodes[0].id, "repair_auto_2");
});

test("accepted multi-trial verification records a solution candidate without formal admission", async () => {
  const candidates = [];
  const service = new AizeService({ recordSolutionCandidate(record) { candidates.push(record); } }, { adapter: "simulator" });
  service.batchAdapterFactory = () => ({
    async start(formation) { this.formation = formation; },
    async snapshot() { return { timeCs: 1, sun: 150, plants: [], zombies: [], goalReached: true, targetRowsCompleted: [1] }; },
    async close() {}
  });
  const result = await service.verify({
    formationText: "1\n150\nh h h h h\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0",
    language: { version: 1, entry: "success", nodes: { success: { actions: [], transition: { type: "finish", result: "success" } } } },
    trials: 2, minSuccessRate: 1, store: false, simulator: true
  });
  assert.equal(result.successes, 2);
  assert.equal(result.accepted, false);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].testType, "batch");
  assert.equal(candidates[0].trials, 2);
  assert.equal(candidates[0].requiredSun, result.avgSunSpent);
  assert.equal(candidates[0].minInitialSun, result.minInitialSun);
});

test("formation placement endpoint writes the edited board to the current game", async () => {
  let receivedFormationText;
  const database = { close() {} };
  const service = {
    async placeFormation(formationText) {
      receivedFormationText = formationText;
      return { ok: true, formation: { initialSun: 150 } };
    },
    async close() {}
  };
  const server = createServer({ database, service });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const response = await fetch(`http://127.0.0.1:${port}/api/game/formation`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ formationText: "1 2 3 4 5\n150\nh h h h h\nh h h h h\nh h h h h\nh h h h h\nh h h h h" })
  }).then((item) => item.json());
  assert.equal(response.ok, true);
  assert.equal(receivedFormationText.includes("150"), true);
  await new Promise((resolve) => server.close(resolve));
});

test("field reset endpoint forwards the edited formation", async () => {
  let receivedFormationText;
  const database = { close() {} };
  const service = {
    async resetField(formationText) {
      receivedFormationText = formationText;
      return { ok: true, pid: 321, sun: 150, brainRows: [1, 3, 5] };
    },
    async close() {}
  };
  const server = createServer({ database, service });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const formationText = "1 3 5\n150\nh h h h h\n0 0 0 0 0\nh h h h h\n0 0 0 0 0\nh h h h h";
  const response = await fetch(`http://127.0.0.1:${port}/api/game/reset`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ formationText })
  }).then((item) => item.json());
  assert.equal(receivedFormationText, formationText);
  assert.equal(response.pid, 321);
  assert.deepEqual(response.brainRows, [1, 3, 5]);
  await new Promise((resolve) => server.close(resolve));
});

test("game speed endpoint accepts integer multipliers from 1 to 10", async () => {
  let receivedMultiplier;
  const database = { close() {} };
  const service = {
    async setGameSpeed(multiplier) {
      receivedMultiplier = multiplier;
      return { multiplier, frameDurationMs: 2, actualMultiplier: 5 };
    },
    async close() {}
  };
  const server = createServer({ database, service });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const response = await fetch(`http://127.0.0.1:${port}/api/game/speed`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ multiplier: 5 })
  }).then((item) => item.json());
  assert.equal(receivedMultiplier, 5);
  assert.equal(response.actualMultiplier, 5);
  await new Promise((resolve) => server.close(resolve));
});

test("game sun endpoint writes the requested initial sun to the current game", async () => {
  let receivedSun;
  const database = { close() {} };
  const service = {
    async setGameSun(sun) {
      receivedSun = sun;
      return { ok: true, sun };
    },
    async close() {}
  };
  const server = createServer({ database, service });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const response = await fetch(`http://127.0.0.1:${port}/api/game/sun`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sun: 150 })
  }).then((item) => item.json());
  assert.equal(receivedSun, 150);
  assert.equal(response.sun, 150);
  await new Promise((resolve) => server.close(resolve));
});
