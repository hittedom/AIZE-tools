import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { SolutionDatabase } from "../src/infrastructure/database.js";

test("????????????", () => {
  const dir = path.resolve(".test-data"); fs.mkdirSync(dir, { recursive: true });
  const filename = path.join(dir, `db-${process.pid}-${Date.now()}.sqlite`);
  const database = new SolutionDatabase(filename);
  const base = { plantKey: "2:1 0 0 0 0", formationText: "x", targetRows: [1], script: { version: 1 }, minInitialSun: 100, successRate: 1, avgDurationCs: 500, trials: 1000 };
  database.saveVerified({ ...base, avgSunSpent: 200, minInitialSun: 100 });
  database.saveVerified({ ...base, avgSunSpent: 150, minInitialSun: 75 });
  assert.equal(database.findBest(base.plantKey, [1], 100).avg_sun_spent, 150);
  assert.equal(database.findBest(base.plantKey, [1], 100).min_initial_sun, 75);
  database.saveVerified({ ...base, avgSunSpent: 175, minInitialSun: 50, trials: 1000, successRate: 1 });
  assert.equal(database.db.prepare("SELECT COUNT(*) AS count FROM solutions WHERE plant_key=? AND target_rows=?").get(base.plantKey, JSON.stringify([1])).count, 1);
  assert.equal(database.findBest(base.plantKey, [1], 100).avg_sun_spent, 150);
  assert.equal(database.findBest(base.plantKey, [2], 100), undefined);
  database.close();
  fs.rmSync(filename, { force: true });
  fs.rmSync(`${filename}-shm`, { force: true });
  fs.rmSync(`${filename}-wal`, { force: true });
});

test("formal verification replaces a lower-trial record", () => {
  const dir = path.resolve(".test-data"); fs.mkdirSync(dir, { recursive: true });
  const filename = path.join(dir, `db-trials-${process.pid}-${Date.now()}.sqlite`);
  const database = new SolutionDatabase(filename);
  const base = { plantKey: "1:h y j _ l", formationText: "x", targetRows: [1], script: { version: 1 }, minInitialSun: 125, avgSunSpent: 325, successRate: 1, avgDurationCs: 500 };
  const rejected = database.saveVerified({ ...base, trials: 3 });
  assert.equal(rejected.rejected, true);
  assert.equal(database.findBest(base.plantKey, [1], 2000), undefined);
  database.saveVerified({ ...base, trials: 200, successRate: 0.99 });
  assert.equal(database.findBest(base.plantKey, [1], 2000).trials, 200);
  database.close();
  fs.rmSync(filename, { force: true });
  fs.rmSync(`${filename}-shm`, { force: true });
  fs.rmSync(`${filename}-wal`, { force: true });
});

test("database export includes WAL data and omits execution history by default", async () => {
  const dir = path.resolve(".test-data"); fs.mkdirSync(dir, { recursive: true });
  const filename = path.join(dir, `db-export-source-${process.pid}-${Date.now()}.sqlite`);
  const exportedFilename = path.join(dir, `db-export-copy-${process.pid}-${Date.now()}.sqlite`);
  const database = new SolutionDatabase(filename);
  database.saveVerified({
    plantKey: "1:h h h h h", formationText: "1\n5000\nh h h h h\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0\n0 0 0 0 0",
    targetRows: [1], script: { version: 1 }, avgSunSpent: 50, minInitialSun: 50,
    successRate: 1, avgDurationCs: 100, trials: 200
  });
  database.recordRun({ success: true });
  const summary = await database.exportTo(exportedFilename);
  assert.equal(summary.solutions, 1);
  assert.equal(summary.executionRuns, 0);
  assert.equal(summary.integrity, "ok");
  const exported = new DatabaseSync(exportedFilename, { readOnly: true });
  assert.equal(exported.prepare("SELECT COUNT(*) AS count FROM solutions").get().count, 1);
  assert.equal(exported.prepare("SELECT COUNT(*) AS count FROM execution_runs").get().count, 0);
  exported.close();
  database.close();
  for (const target of [filename, exportedFilename]) for (const suffix of ["", "-shm", "-wal"]) fs.rmSync(`${target}${suffix}`, { force: true });
});
