import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const configPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../public/config/timing.json");

export const DEFAULT_TIMING_CONFIG = Object.freeze({
  executionTimeoutCs: 60000,
  conditionPollCs: 1,
  defaultPlacementDelayCs: 0,
  repairActionGroupingWindowCs: 5,
  repairActionMaxGroupSize: 3,
  preciseDiggerTimingCs: {
    "6": { "1": 587, "2": 470, "3": 352, "4": 235, "5": 117 },
    "7": { "1": 704, "2": 587, "3": 470, "4": 352, "5": 235 },
    "8": { "1": 822, "2": 704, "3": 587, "4": 470, "5": 352 },
    "9": { "1": 939, "2": 822, "3": 704, "4": 587, "5": 470 }
  },
  magnetCountdownDefaultCs: 587,
  attackCooldownReadyCs: 1,
  attackCooldownRandomWindowCs: 14
});

export function loadTimingConfig() {
  const parsed = JSON.parse(fs.readFileSync(configPath, "utf8"));
  const config = { ...DEFAULT_TIMING_CONFIG, ...parsed };
  for (const [key, value] of Object.entries(config)) {
    if (key === "preciseDiggerTimingCs") continue;
    if (!Number.isInteger(value) || value < 0) throw new Error(`Invalid timing config ${key}: expected a non-negative integer`);
  }
  validatePreciseDiggerTiming(config.preciseDiggerTimingCs);
  if (config.executionTimeoutCs < 1 || config.conditionPollCs < 1) throw new Error("Timing config timeout and poll values must be positive");
  if (config.repairActionMaxGroupSize < 1 || config.repairActionMaxGroupSize > 3) throw new Error("Timing config repairActionMaxGroupSize must be between 1 and 3");
  return config;
}

function validatePreciseDiggerTiming(table) {
  if (!table || typeof table !== "object" || Array.isArray(table)) throw new Error("Invalid timing config preciseDiggerTimingCs: expected a table");
  for (let placementCol = 6; placementCol <= 9; placementCol += 1) {
    const row = table[String(placementCol)];
    if (!row || typeof row !== "object" || Array.isArray(row)) throw new Error(`Missing precise-digger timing row ${placementCol}`);
    for (let emergeCol = 1; emergeCol <= 5; emergeCol += 1) {
      const value = row[String(emergeCol)];
      if (!Number.isInteger(value) || value < 1) throw new Error(`Invalid precise-digger timing ${placementCol}-${emergeCol}: expected positive cs`);
    }
  }
}
