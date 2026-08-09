import { AppError, assert } from "./errors.js";

const EMPTY = new Set(["", "0", ".", "-"]);

function normalizeLines(text) {
  assert(typeof text === "string", "FORMATION_TYPE", "Formation code must be text");
  return text.replace(/\r/g, "").split("\n").map((line) => line.trim());
}

function isTargets(line) {
  if (!/^\d(?:\s+\d){0,4}$/.test(line)) return false;
  const rows = line.split(/\s+/).map(Number);
  return rows.every((row) => row >= 1 && row <= 5) && new Set(rows).size === rows.length;
}

function parsePlantRow(line, row) {
  if (!line) return ["0", "0", "0", "0", "0"];
  const cells = line.split(/\s+/);
  assert(cells.length === 5, "FORMATION_ROW_WIDTH", `Plant row ${row} must contain exactly 5 codes`, { row, cells });
  return cells;
}

export function parseFormation(text, options = {}) {
  const warnings = [];
  const lines = normalizeLines(text);
  while (lines.length && !lines.at(-1)) lines.pop();
  let targetRows = [1, 2, 3, 4, 5];
  let initialSun = options.defaultInitialSun ?? 5000;
  let plantLines;

  if (lines.length === 7) {
    assert(isTargets(lines[0]), "FORMATION_TARGETS", "Target rows must be unique numbers from 1 to 5");
    targetRows = lines[0].split(/\s+/).map(Number).sort((a, b) => a - b);
    assert(/^\d+$/.test(lines[1]), "FORMATION_SUN", "Initial sun must be a non-negative integer");
    initialSun = Number(lines[1]);
    plantLines = lines.slice(2);
  } else if (lines.length === 6 && isTargets(lines[0])) {
    targetRows = lines[0].split(/\s+/).map(Number).sort((a, b) => a - b);
    assert(/^\d+$/.test(lines[1]), "FORMATION_SUN", "Initial sun must be a non-negative integer");
    initialSun = Number(lines[1]);
    plantLines = [...lines.slice(2), ""];
    warnings.push("The omitted fifth plant row was treated as empty");
  } else if (lines.length === 6) {
    assert(/^\d+$/.test(lines[0]), "FORMATION_SUN", "When target rows are omitted, line 1 must be initial sun");
    initialSun = Number(lines[0]);
    plantLines = lines.slice(1);
  } else if (lines.length === 5) {
    warnings.push(`Legacy 5-line formation uses default initial sun ${initialSun}`);
    plantLines = lines;
  } else {
    throw new AppError("FORMATION_LINES", "Formation code must contain 5, 6, or 7 lines", 400, { actual: lines.length });
  }
  assert(Number.isSafeInteger(initialSun) && initialSun >= 0, "FORMATION_SUN", "Initial sun must be a safe non-negative integer");
  const plants = plantLines.map((line, index) => parsePlantRow(line, index + 1));
  return { version: 1, targetRows, initialSun, plants, warnings };
}

export function serializeFormation(formation) {
  validateFormationObject(formation);
  return [formation.targetRows.join(" "), String(formation.initialSun), ...formation.plants.map((row) => row.join(" "))].join("\n");
}

export function validateFormationObject(formation) {
  assert(formation && typeof formation === "object", "FORMATION_OBJECT", "Invalid formation object");
  assert(Array.isArray(formation.targetRows) && formation.targetRows.length > 0, "FORMATION_TARGETS", "At least one target row is required");
  assert(formation.targetRows.every((row) => Number.isInteger(row) && row >= 1 && row <= 5), "FORMATION_TARGETS", "Target rows must be between 1 and 5");
  assert(new Set(formation.targetRows).size === formation.targetRows.length, "FORMATION_TARGETS", "Target rows must be unique");
  assert(Number.isSafeInteger(formation.initialSun) && formation.initialSun >= 0, "FORMATION_SUN", "Invalid initial sun");
  assert(Array.isArray(formation.plants) && formation.plants.length === 5, "FORMATION_ROWS", "Formation must contain 5 plant rows");
  formation.plants.forEach((row, index) => assert(Array.isArray(row) && row.length === 5, "FORMATION_ROW_WIDTH", `Plant row ${index + 1} must contain 5 cells`));
}

export function canonicalPlantKey(formation) {
  validateFormationObject(formation);
  const rows = formation.plants.map((row) => row.map((cell) => String(cell).trim() || "0"));
  let first = 0;
  let last = rows.length - 1;
  const emptyRow = (row) => row.every((cell) => EMPTY.has(cell.toLowerCase()));
  while (first <= last && emptyRow(rows[first])) first += 1;
  while (last >= first && emptyRow(rows[last])) last -= 1;
  if (first > last) return "empty";
  return rows.slice(first, last + 1).map((row, offset) => `${first + offset + 1}:${row.join(" ")}`).join("\n");
}
