import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { AppError } from "../domain/errors.js";

const execFileAsync = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export function createIzeCalculator(command = path.join(root, "native", "bin", "aize_ize_calculator.exe")) {
  return async function calculate(formation) {
    const plantCodes = formation.plants.flat().map(String);
    if (plantCodes.length !== 25) throw new AppError("IZE_CALCULATOR_FORMATION", "??????? 5?5 ??");
    try {
      const { stdout } = await execFileAsync(command, plantCodes, { cwd: root, windowsHide: true, timeout: 5000, maxBuffer: 1024 * 1024 });
      return JSON.parse(stdout);
    } catch (error) {
      throw new AppError("IZE_CALCULATOR_FAILED", `IZE ?????${error.stderr?.trim() || error.message}`, 500);
    }
  };
}
