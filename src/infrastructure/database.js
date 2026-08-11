import fs from "node:fs";
import path from "node:path";
import { backup, DatabaseSync } from "node:sqlite";

export class SolutionDatabase {
  constructor(filename = path.resolve("data/aize.db")) {
    this.filename = path.resolve(filename);
    fs.mkdirSync(path.dirname(this.filename), { recursive: true });
    this.db = new DatabaseSync(this.filename);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS solutions (
        id INTEGER PRIMARY KEY,
        plant_key TEXT NOT NULL,
        formation_text TEXT NOT NULL,
        target_rows TEXT NOT NULL,
        script_json TEXT NOT NULL,
        avg_sun_spent REAL NOT NULL,
        min_initial_sun INTEGER NOT NULL,
        success_rate REAL NOT NULL,
        avg_duration_cs REAL,
        trials INTEGER NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_solutions_lookup ON solutions(plant_key, min_initial_sun, avg_sun_spent);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_solutions_formation_unique ON solutions(plant_key, target_rows);
      CREATE TABLE IF NOT EXISTS execution_runs (
        id INTEGER PRIMARY KEY,
        solution_id INTEGER,
        success INTEGER NOT NULL,
        mode TEXT NOT NULL,
        result_json TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY(solution_id) REFERENCES solutions(id)
      );
      CREATE TABLE IF NOT EXISTS placement_templates (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL COLLATE NOCASE UNIQUE,
        nodes_json TEXT NOT NULL,
        execution_timeout_cs INTEGER NOT NULL,
        variable_row INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS solution_candidates (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        formation_text TEXT NOT NULL,
        script_json TEXT NOT NULL,
        required_sun REAL NOT NULL,
        min_initial_sun REAL NOT NULL,
        test_type TEXT NOT NULL,
        trials INTEGER NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(formation_text, script_json, required_sun, min_initial_sun)
      );
    `);
  }

  findBest(plantKey, targetRows, initialSun) {
    return this.db.prepare(`
      SELECT * FROM solutions WHERE plant_key = ? AND target_rows = ? AND min_initial_sun <= ? AND success_rate >= 0.98 AND trials >= 200
      ORDER BY avg_sun_spent ASC, avg_duration_cs ASC, updated_at DESC LIMIT 1
    `).get(plantKey, JSON.stringify(targetRows), initialSun);
  }

  saveVerified(record) {
    if (record.trials < 200 || record.successRate < 0.98) {
      return { updated: false, rejected: true, reason: "A solution must pass at least 196 of 200 formal trials before storage" };
    }
    const existing = this.db.prepare(`SELECT * FROM solutions WHERE plant_key = ? AND target_rows = ? ORDER BY avg_sun_spent ASC LIMIT 1`)
      .get(record.plantKey, JSON.stringify(record.targetRows));
    if (existing && existing.avg_sun_spent <= record.avgSunSpent) {
      return { updated: false, solution: existing };
    }
    if (existing) {
      this.db.prepare(`
        UPDATE solutions SET formation_text=?, target_rows=?, script_json=?, avg_sun_spent=?, min_initial_sun=?, success_rate=?, avg_duration_cs=?, trials=?, updated_at=CURRENT_TIMESTAMP WHERE id=?
      `).run(record.formationText, JSON.stringify(record.targetRows), JSON.stringify(record.script), record.avgSunSpent, record.minInitialSun, record.successRate, record.avgDurationCs, record.trials, existing.id);
      return { updated: true, solution: this.db.prepare("SELECT * FROM solutions WHERE id=?").get(existing.id) };
    }
    const result = this.db.prepare(`
      INSERT INTO solutions(plant_key, formation_text, target_rows, script_json, avg_sun_spent, min_initial_sun, success_rate, avg_duration_cs, trials)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(record.plantKey, record.formationText, JSON.stringify(record.targetRows), JSON.stringify(record.script), record.avgSunSpent, record.minInitialSun, record.successRate, record.avgDurationCs, record.trials);
    return { updated: true, solution: this.db.prepare("SELECT * FROM solutions WHERE id=?").get(result.lastInsertRowid) };
  }

  recordRun(result, mode = "human", solutionId = null) {
    return this.db.prepare("INSERT INTO execution_runs(solution_id, success, mode, result_json) VALUES (?, ?, ?, ?)")
      .run(solutionId, result.success ? 1 : 0, mode, JSON.stringify(result));
  }

  recordSolutionCandidate(record) {
    const scriptJson = JSON.stringify(record.script);
    const result = this.db.prepare(`
      INSERT OR IGNORE INTO solution_candidates(formation_text, script_json, required_sun, min_initial_sun, test_type, trials)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(record.formationText, scriptJson, record.requiredSun, record.minInitialSun, record.testType, record.trials);
    const candidate = this.db.prepare(`
      SELECT * FROM solution_candidates
      WHERE formation_text=? AND script_json=? AND required_sun=? AND min_initial_sun=?
    `).get(record.formationText, scriptJson, record.requiredSun, record.minInitialSun);
    return { inserted: result.changes > 0, candidate };
  }

  listTemplates() {
    return this.db.prepare("SELECT * FROM placement_templates ORDER BY name COLLATE NOCASE, created_at").all().map(templateRecord);
  }

  saveTemplate(record) {
    this.db.prepare(`
      INSERT INTO placement_templates(id, name, nodes_json, execution_timeout_cs, variable_row)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name, nodes_json=excluded.nodes_json,
        execution_timeout_cs=excluded.execution_timeout_cs, variable_row=excluded.variable_row,
        updated_at=CURRENT_TIMESTAMP
    `).run(record.id, record.name, JSON.stringify(record.nodes), record.executionTimeoutCs, record.variableRow ? 1 : 0);
    return templateRecord(this.db.prepare("SELECT * FROM placement_templates WHERE id=?").get(record.id));
  }

  deleteTemplate(id) {
    return this.db.prepare("DELETE FROM placement_templates WHERE id=?").run(id).changes > 0;
  }

  async exportTo(filename, { includeExecutionRuns = false } = {}) {
    const destination = path.resolve(filename);
    if (destination === this.filename) throw new Error("Export destination must differ from the active database");
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    const temporary = `${destination}.${process.pid}.${Date.now()}.tmp`;
    removeDatabaseFiles(temporary);
    try {
      await backup(this.db, temporary);
      const exported = new DatabaseSync(temporary);
      try {
        if (!includeExecutionRuns) exported.exec("DELETE FROM execution_runs;");
        exported.exec("PRAGMA journal_mode = DELETE; VACUUM;");
      } finally {
        exported.close();
      }
      removeDatabaseFiles(destination);
      fs.renameSync(temporary, destination);
      const verification = new DatabaseSync(destination, { readOnly: true });
      try {
        return {
          filename: destination,
          solutions: verification.prepare("SELECT COUNT(*) AS count FROM solutions").get().count,
          executionRuns: verification.prepare("SELECT COUNT(*) AS count FROM execution_runs").get().count,
          integrity: verification.prepare("PRAGMA integrity_check").get().integrity_check,
          bytes: fs.statSync(destination).size
        };
      } finally {
        verification.close();
      }
    } finally {
      removeDatabaseFiles(temporary);
    }
  }

  close() { this.db.close(); }
}

function removeDatabaseFiles(filename) {
  for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(`${filename}${suffix}`, { force: true });
}

function templateRecord(row) {
  return {
    id: row.id,
    name: row.name,
    nodes: JSON.parse(row.nodes_json),
    executionTimeoutCs: row.execution_timeout_cs,
    variableRow: Boolean(row.variable_row),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}
