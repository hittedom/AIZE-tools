import { zombieCost } from "../domain/zombies.js";
import { generateSingleLaneCandidates } from "./single-lane-solver.js";

const ZOMBIE_TOKENS = new Map([
  ["\u9b3c", "imp"], ["\u969c", "cone"], ["\u6746", "pole"], ["\u6876", "bucket"],
  ["\u68af", "ladder"], ["\u6a44", "football"], ["\u77ff", "digger"], ["\u5077", "bungee"]
]);

const IZE_PLANT_CODES = new Set(["1", "2", "3", "5", "_", "b", "c", "d", "h", "j", "l", "o", "p", "s", "t", "w", "x", "y", "z"]);

export function parseQkzdpFormation(shape) {
  const text = String(shape ?? "").trim();
  const compact = text.replace(/\s/g, "");
  if (compact.length !== 5) throw new Error(`Invalid qkzdp formation width: ${shape}`);
  if ([...compact].some((code) => !IZE_PLANT_CODES.has(code.toLowerCase()))) throw new Error(`Invalid qkzdp formation: ${shape}`);
  return [...compact].map((code) => code === "_" ? "0" : code.toLowerCase());
}

export function buildQkzdpCandidates({ solution, note, row, calculation, maxCost = 2000, upperCostExclusive = Number.POSITIVE_INFINITY }) {
  const known = parseKnownSolution(solution, note, row);
  const generated = generateSingleLaneCandidates(calculation, { row, maxCost, upperCostExclusive });
  return deduplicateCandidates([...known, ...generated])
    .filter((candidate) => candidate.cost < upperCostExclusive && candidate.cost <= maxCost)
    .sort((left, right) => sourceRank(left.source) - sourceRank(right.source) || left.cost - right.cost || left.order - right.order || left.id.localeCompare(right.id));
}

export function parseKnownSolution(solution, note = "", row = []) {
  if (!String(solution ?? "").trim()) return [];
  const expressions = expandSolutionExpression(solution);
  const delayCs = extractDelayCs(note);
  const supplemental = supplementalTypes(note);
  const occupied = occupiedColumns(row);
  const candidates = [];
  let order = 0;
  for (const expression of expressions) {
    const types = tokenizeSolution(expression);
    if (!types.length) continue;
    const sequences = [types, ...supplemental.map((type) => [...types, type])];
    for (const sequence of sequences) {
      for (const zombies of expandBungeeColumns(sequence, occupied)) {
        const baseId = `workbook-${zombies.map((zombie) => `${zombie.type}${zombie.col}`).join("-")}`;
        const cost = zombies.reduce((sum, zombie) => sum + zombieCost(zombie.type), 0);
        if (delayCs !== null && zombies.length > 1) {
          candidates.push({ id: `${baseId}-delay${delayCs}`, zombies, mode: "timed-sequential", delaysCs: [delayCs, ...Array(zombies.length - 2).fill(0)], hint: expression, source: "workbook", order: order += 1, cost, note: String(note) });
        }
        if (zombies[0].type === "digger" && zombies.length === 2 && zombies[1].type === "imp") {
          candidates.push({ id: `${baseId}-clear`, zombies, mode: "digger-clear", hint: expression, source: "workbook", order: order += 1, cost, note: String(note) });
        } else if (zombies.length === 1) {
          candidates.push({ id: baseId, zombies, mode: "batch", hint: expression, source: "workbook", order: order += 1, cost, note: String(note) });
        } else {
          candidates.push({ id: `${baseId}-sequential`, zombies, mode: "sequential", hint: expression, source: "workbook", order: order += 1, cost, note: String(note) });
          candidates.push({ id: `${baseId}-batch`, zombies, mode: "batch", hint: expression, source: "workbook", order: order += 1, cost, note: String(note) });
        }
      }
    }
  }
  return deduplicateCandidates(candidates);
}

export function expandSolutionExpression(value) {
  const normalized = String(value ?? "")
    .replaceAll("\uff08", "(").replaceAll("\uff09", ")")
    .replaceAll("\u3010", "[").replaceAll("\u3011", "]")
    .replace(/\s+(?:vs|VS)\s+/g, "/")
    .replace(/[\uff1b;]/g, "/");
  return [...new Set(expandGroups(normalized).flatMap((item) => splitTopLevel(item)).map((item) => item.replace(/[^\u9b3c\u969c\u6746\u6876\u68af\u5b50\u6a44\u6984\u77ff\u5077\u53cc\u4e09]/g, "")).filter(Boolean))];
}

function expandGroups(value) {
  const match = value.match(/([([])([^()[\]]*)([)\]])/);
  if (!match) return [value];
  const [whole, opening, body] = match;
  const before = value.slice(0, match.index);
  const after = value.slice(match.index + whole.length);
  const choices = splitTopLevel(body);
  if (opening === "(") choices.unshift("");
  return choices.flatMap((choice) => expandGroups(`${before}${choice}${after}`));
}

function splitTopLevel(value) {
  const result = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    if ("([".includes(char)) depth += 1;
    else if (")]".includes(char)) depth = Math.max(0, depth - 1);
    else if (depth === 0 && ["/", "\u3001", "\u6216"].includes(char)) {
      result.push(value.slice(start, index));
      start = index + 1;
    }
  }
  result.push(value.slice(start));
  return result.map((item) => item.trim()).filter(Boolean);
}

function tokenizeSolution(value) {
  const normalized = value.replaceAll("\u68af\u5b50", "\u68af").replaceAll("\u6a44\u6984", "\u6a44");
  const types = [];
  let repeat = 1;
  for (const char of normalized) {
    if (char === "\u53cc") { repeat = 2; continue; }
    if (char === "\u4e09") { repeat = 3; continue; }
    const type = ZOMBIE_TOKENS.get(char);
    if (!type) continue;
    for (let count = 0; count < repeat; count += 1) types.push(type);
    repeat = 1;
  }
  return types;
}

function expandBungeeColumns(types, occupied) {
  let results = [[]];
  for (const type of types) {
    const columns = type === "bungee" ? occupied : [6];
    results = results.flatMap((prefix) => columns.map((col) => [...prefix, { type, row: 1, col }]));
  }
  return results.slice(0, 25);
}

function occupiedColumns(row) {
  const columns = row.map((code, index) => ({ code: String(code), col: index + 1 })).filter(({ code }) => !["", "0", ".", "-"].includes(code)).map(({ col }) => col);
  return columns.length ? columns : [1, 2, 3, 4, 5];
}

function extractDelayCs(note) {
  const match = String(note ?? "").match(/delay\s*(\d+)/i);
  return match ? Number(match[1]) : null;
}

function supplementalTypes(note) {
  const text = String(note ?? "");
  const values = [];
  if (/\u8865(?:\u5c0f)?\u9b3c/.test(text)) values.push("imp");
  if (/\u8865(?:\u8def)?\u969c/.test(text)) values.push("cone");
  if (/\u8865(?:\u6491)?\u6746/.test(text)) values.push("pole");
  if (/\u8865(?:\u94c1)?\u6876/.test(text)) values.push("bucket");
  return [...new Set(values)];
}

function deduplicateCandidates(candidates) {
  const found = new Map();
  for (const candidate of candidates) {
    const key = JSON.stringify({ zombies: candidate.zombies, mode: candidate.mode, delaysCs: candidate.delaysCs ?? [] });
    const current = found.get(key);
    if (!current || sourceRank(candidate.source) < sourceRank(current.source)) found.set(key, candidate);
  }
  return [...found.values()];
}

function sourceRank(source) {
  return { workbook: 0, calculator: 1, template: 2 }[source] ?? 3;
}
