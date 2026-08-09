import fs from "node:fs";
import path from "node:path";
import { createServer } from "./server.js";
import { SolutionDatabase } from "./infrastructure/database.js";
import { AizeService } from "./application/service.js";

const [command = "serve", ...args] = process.argv.slice(2);
const adapter = process.env.IZE_ADAPTER ?? "toolkit";
const toolkitCommand = process.env.IZE_TOOLKIT_COMMAND ?? "native\\bin\\aize_toolkit_bridge.exe";
const rpzeCommand = process.env.IZE_RPZE_COMMAND ?? process.env.IZE_RPC_COMMAND ?? "D:\\Code\\aize\\.python311\\python.exe";
const rpzeArgs = process.env.IZE_RPZE_ARGS ? JSON.parse(process.env.IZE_RPZE_ARGS) : process.env.IZE_RPC_ARGS ? JSON.parse(process.env.IZE_RPC_ARGS) : ["native/rpze_bridge.py"];
const batchRpcCommand = process.env.IZE_BATCH_COMMAND ?? (adapter === "toolkit" ? toolkitCommand : rpzeCommand);
const batchRpcArgs = process.env.IZE_BATCH_ARGS ? JSON.parse(process.env.IZE_BATCH_ARGS) : adapter === "toolkit" ? [] : rpzeArgs;
const maintenanceRpcCommand = process.env.IZE_MAINTENANCE_COMMAND ?? (adapter === "toolkit" ? toolkitCommand : rpzeCommand);
const maintenanceRpcArgs = process.env.IZE_MAINTENANCE_ARGS ? JSON.parse(process.env.IZE_MAINTENANCE_ARGS) : adapter === "toolkit" ? [] : rpzeArgs;
const config = {
  adapter,
  rpcCommand: adapter === "toolkit" ? toolkitCommand : rpzeCommand,
  rpcArgs: adapter === "toolkit" ? [] : rpzeArgs,
  batchRpcCommand,
  batchRpcArgs,
  maintenanceRpcCommand,
  maintenanceRpcArgs,
  databaseFile: process.env.AIZE_DATABASE_FILE,
  runtimeConfigFile: process.env.AIZE_CONFIG_FILE
};

if (command === "serve") {
  const port = Number(process.env.PORT ?? 1437);
  const pidFile = process.env.AIZE_PID_FILE;
  if (pidFile) {
    fs.mkdirSync(path.dirname(pidFile), { recursive: true });
    fs.writeFileSync(pidFile, String(process.pid));
    process.on("exit", () => { try { fs.rmSync(pidFile, { force: true }); } catch {} });
  }
  createServer(config).listen(port, "127.0.0.1", () => console.log(`AIZE ????http://127.0.0.1:${port}`));
} else if (command === "export-db") {
  if (!args[0]) throw new Error("Usage: node src/cli.js export-db <output.db> [--include-runs]");
  const database = new SolutionDatabase(process.env.AIZE_DATABASE_FILE ?? process.env.IZE_DB);
  try {
    const result = await database.exportTo(args[0], { includeExecutionRuns: args.includes("--include-runs") });
    console.log(JSON.stringify(result, null, 2));
  } finally {
    database.close();
  }
} else {
  const database = new SolutionDatabase(process.env.AIZE_DATABASE_FILE ?? process.env.IZE_DB);
  const service = new AizeService(database, config);
  try {
    if (command === "validate") console.log(JSON.stringify(service.validateLanguage(fs.readFileSync(args[0], "utf8")), null, 2));
    else if (command === "formation") console.log(JSON.stringify(service.parseFormation(fs.readFileSync(args[0], "utf8")), null, 2));
    else if (command === "execute") {
      const result = await service.execute({ formationText: fs.readFileSync(args[0], "utf8"), language: fs.readFileSync(args[1], "utf8"), simulator: !["toolkit", "rpze", "rpc"].includes(config.adapter) });
      console.log(JSON.stringify(result, null, 2)); process.exitCode = result.success ? 0 : 2;
    } else throw new Error("Usage: node src/cli.js serve|export-db <output.db>|validate <script>|formation <formation>|execute <formation> <script>");
  } finally { database.close(); }
}
