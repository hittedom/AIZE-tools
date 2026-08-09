import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { AppError } from "../domain/errors.js";

const execFileAsync = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export function runtimeConfigPath(filename = process.env.AIZE_CONFIG_FILE) {
  return path.resolve(filename ?? path.join(root, "config", "runtime.json"));
}

export function loadRuntimeConfig(filename) {
  const configFile = runtimeConfigPath(filename);
  if (!fs.existsSync(configFile)) return { pvzPath: "" };
  try {
    const parsed = JSON.parse(fs.readFileSync(configFile, "utf8"));
    return { pvzPath: typeof parsed.pvzPath === "string" ? parsed.pvzPath : "" };
  } catch (error) {
    throw new AppError("RUNTIME_CONFIG_READ", `Cannot read runtime config: ${error.message}`, 500);
  }
}

export function saveRuntimeConfig(settings, filename) {
  const configFile = runtimeConfigPath(filename);
  const pvzPath = validatePvzPath(settings.pvzPath);
  fs.mkdirSync(path.dirname(configFile), { recursive: true });
  fs.writeFileSync(configFile, `${JSON.stringify({ pvzPath }, null, 2)}\n`, "utf8");
  return { pvzPath };
}

export function validatePvzPath(value) {
  if (typeof value !== "string" || !value.trim()) throw new AppError("PVZ_PATH_REQUIRED", "请选择 PlantsVsZombies.exe", 400);
  const filename = path.resolve(value.trim().replace(/^"|"$/g, ""));
  if (path.basename(filename).toLowerCase() !== "plantsvszombies.exe") throw new AppError("PVZ_PATH_NAME", "请选择名为 PlantsVsZombies.exe 的游戏程序", 400);
  if (!fs.existsSync(filename) || !fs.statSync(filename).isFile()) throw new AppError("PVZ_PATH_MISSING", "所选 PlantsVsZombies.exe 不存在", 400);
  return filename;
}

export async function selectPvzExecutable(initialPath = "") {
  if (process.platform !== "win32") throw new AppError("PVZ_PATH_DIALOG_PLATFORM", "程序选择窗口仅支持 Windows", 400);
  const script = [
    "Add-Type -AssemblyName System.Windows.Forms",
    "$dialog = New-Object System.Windows.Forms.OpenFileDialog",
    "$dialog.Title = '选择 PlantsVsZombies.exe'",
    "$dialog.Filter = 'PlantsVsZombies.exe|PlantsVsZombies.exe|Executable (*.exe)|*.exe'",
    "$dialog.CheckFileExists = $true",
    "$initial = $env:AIZE_INITIAL_PVZ_PATH",
    "if ($initial -and (Test-Path -LiteralPath $initial)) { $dialog.InitialDirectory = Split-Path -Parent $initial; $dialog.FileName = Split-Path -Leaf $initial }",
    "if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::OutputEncoding = [Text.Encoding]::UTF8; Write-Output $dialog.FileName }"
  ].join("; ");
  const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-Command", script], {
    windowsHide: false,
    timeout: 300000,
    env: { ...process.env, AIZE_INITIAL_PVZ_PATH: initialPath }
  });
  const selected = stdout.trim();
  if (!selected) return null;
  return validatePvzPath(selected);
}

export function applyRuntimeConfig(settings) {
  if (settings.pvzPath) process.env.PVZ_PATH = settings.pvzPath;
  else delete process.env.PVZ_PATH;
}
