import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AppError } from "./domain/errors.js";
import { SolutionDatabase } from "./infrastructure/database.js";
import { createIzeCalculator } from "./infrastructure/ize-calculator.js";
import { applyRuntimeConfig, loadRuntimeConfig, saveRuntimeConfig, selectPvzExecutable } from "./infrastructure/runtime-config.js";
import { AizeService } from "./application/service.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const publicDir = path.join(root, "public");
const mime = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8" };

async function body(req) {
  const chunks = []; let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 2_000_000) throw new AppError("BODY_TOO_LARGE", "????? 2MB", 413);
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw new AppError("BODY_JSON", "??????? JSON"); }
}

function json(res, status, data) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(data));
}

export function createServer(config = {}) {
  const runtimeConfigFile = config.runtimeConfigFile;
  applyRuntimeConfig(loadRuntimeConfig(runtimeConfigFile));
  const database = config.database ?? new SolutionDatabase(config.databaseFile);
  const service = config.service ?? new AizeService(database, config);
  const calculateIze = config.calculateIze ?? createIzeCalculator(config.izeCalculatorCommand);
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://localhost");
      if (req.method === "GET" && (url.pathname === "/health" || url.pathname === "/ready")) return json(res, 200, { status: "ok" });
      if (req.method === "GET" && url.pathname === "/api/database/export") {
        const downloadName = databaseExportName();
        const temporary = path.join(os.tmpdir(), downloadName + "." + process.pid + ".tmp");
        try {
          const info = await database.exportTo(temporary);
          const payload = fs.readFileSync(temporary);
          res.writeHead(200, {
            "content-type": "application/vnd.sqlite3",
            "content-disposition": 'attachment; filename="' + downloadName + '"',
            "content-length": payload.length,
            "cache-control": "no-store",
            "x-aize-solutions": String(info.solutions)
          });
          res.end(payload);
          return;
        } finally {
          fs.rmSync(temporary, { force: true });
        }
      }
      if (req.method === "GET" && url.pathname === "/api/settings/runtime") {
        const settings = loadRuntimeConfig(runtimeConfigFile);
        return json(res, 200, { ...settings, configured: Boolean(settings.pvzPath), exists: Boolean(settings.pvzPath && fs.existsSync(settings.pvzPath)) });
      }
      if (req.method === "PUT" && url.pathname === "/api/settings/runtime") {
        const settings = saveRuntimeConfig({ pvzPath: (await body(req)).pvzPath }, runtimeConfigFile);
        applyRuntimeConfig(settings);
        await service.resetBatchAdapter?.();
        return json(res, 200, { ...settings, configured: true, exists: true });
      }
      if (req.method === "POST" && url.pathname === "/api/settings/pvz-path/select") {
        const current = loadRuntimeConfig(runtimeConfigFile);
        const selected = await selectPvzExecutable(current.pvzPath);
        if (!selected) return json(res, 200, { ...current, cancelled: true, configured: Boolean(current.pvzPath), exists: Boolean(current.pvzPath && fs.existsSync(current.pvzPath)) });
        const settings = saveRuntimeConfig({ pvzPath: selected }, runtimeConfigFile);
        applyRuntimeConfig(settings);
        await service.resetBatchAdapter?.();
        return json(res, 200, { ...settings, configured: true, exists: true, cancelled: false });
      }
      if (req.method === "GET" && url.pathname === "/api/language/template") return json(res, 200, service.template());
      if (req.method === "GET" && url.pathname === "/api/placement-templates") return json(res, 200, { templates: service.listPlacementTemplates() });
      if (req.method === "POST" && url.pathname === "/api/placement-templates") return json(res, 201, { template: service.savePlacementTemplate(await body(req)) });
      const placementTemplateMatch = url.pathname.match(/^\/api\/placement-templates\/([^/]+)$/);
      if (placementTemplateMatch && req.method === "PUT") return json(res, 200, { template: service.savePlacementTemplate(await body(req), decodeURIComponent(placementTemplateMatch[1])) });
      if (placementTemplateMatch && req.method === "DELETE") return json(res, 200, service.deletePlacementTemplate(decodeURIComponent(placementTemplateMatch[1])));
      if (req.method === "POST" && url.pathname === "/api/formations/parse") return json(res, 200, service.parseFormation((await body(req)).formationText));
      if (req.method === "POST" && url.pathname === "/api/ize/calculate") return json(res, 200, await calculateIze(service.parseFormation((await body(req)).formationText).formation));
      if (req.method === "POST" && url.pathname === "/api/language/validate") return json(res, 200, service.validateLanguage((await body(req)).language));
      if (req.method === "POST" && url.pathname === "/api/solutions/query") return json(res, 200, { solution: service.query((await body(req)).formationText) });
      if (req.method === "POST" && url.pathname === "/api/solutions/single-lane/query") return json(res, 200, await service.querySingleLane(await body(req), calculateIze));
      if (req.method === "PUT" && url.pathname === "/api/solutions/verify") return json(res, 200, await service.verify(await body(req)));
      if (req.method === "PUT" && url.pathname === "/api/solutions/admit") return json(res, 200, service.admitVerified(await body(req)));
      if (req.method === "POST" && url.pathname === "/api/executions") return json(res, 200, await service.execute({ ...await body(req), simulator: false }));
      if (req.method === "GET" && url.pathname === "/api/game/formation") return json(res, 200, await service.extractFormation());
      if (req.method === "POST" && url.pathname === "/api/game/formation") return json(res, 200, await service.placeFormation((await body(req)).formationText));
      if (req.method === "POST" && url.pathname === "/api/game/reset") return json(res, 200, await service.resetField((await body(req)).formationText));
      if (req.method === "GET" && url.pathname === "/api/game/snapshot") return json(res, 200, await service.gameSnapshot());
      if (req.method === "PUT" && url.pathname === "/api/game/sun") return json(res, 200, await service.setGameSun((await body(req)).sun));
      if (req.method === "GET" && url.pathname === "/api/game/auto-collect") return json(res, 200, await service.autoCollectStatus());
      if (req.method === "PUT" && url.pathname === "/api/game/auto-collect") return json(res, 200, await service.setAutoCollect((await body(req)).enabled));
      if (req.method === "GET" && url.pathname === "/api/game/speed") return json(res, 200, await service.gameSpeedStatus());
      if (req.method === "PUT" && url.pathname === "/api/game/speed") return json(res, 200, await service.setGameSpeed((await body(req)).multiplier));
      if (req.method === "POST" && url.pathname === "/api/game/advance-round") return json(res, 200, await service.advanceRound());
      if (req.method === "POST" && url.pathname === "/api/auto-run") return json(res, 200, await service.autoRun());
      if (req.method === "GET") return serveStatic(url.pathname, res);
      return json(res, 404, { error: { code: "NOT_FOUND", message: "?????" } });
    } catch (error) {
      const known = error instanceof AppError;
      json(res, known ? error.status : 500, { error: { code: known ? error.code : "INTERNAL", message: known ? error.message : "???????", details: known ? error.details : undefined } });
      if (!known) console.error(error);
    }
  });
  server.on("close", () => { service.close?.(); database.close?.(); });
  return server;
}

function databaseExportName() {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  return "aize-solutions-" + stamp + ".db";
}

function serveStatic(pathname, res) {
  const relative = pathname === "/" ? "index.html" : decodeURIComponent(pathname.slice(1));
  const filename = path.resolve(publicDir, relative);
  if (!filename.startsWith(publicDir) || !fs.existsSync(filename) || fs.statSync(filename).isDirectory()) return json(res, 404, { error: { code: "NOT_FOUND", message: "?????" } });
  res.writeHead(200, { "content-type": mime[path.extname(filename)] ?? "application/octet-stream" });
  fs.createReadStream(filename).pipe(res);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 1437);
  const adapter = process.env.IZE_ADAPTER ?? "toolkit";
  createServer({
    adapter,
    databaseFile: process.env.AIZE_DATABASE_FILE,
    runtimeConfigFile: process.env.AIZE_CONFIG_FILE,
    rpcCommand: adapter === "toolkit" ? process.env.IZE_TOOLKIT_COMMAND ?? "native\\bin\\aize_toolkit_bridge.exe" : process.env.IZE_RPZE_COMMAND ?? process.env.IZE_RPC_COMMAND,
    rpcArgs: adapter === "toolkit" ? [] : process.env.IZE_RPZE_ARGS ? JSON.parse(process.env.IZE_RPZE_ARGS) : process.env.IZE_RPC_ARGS ? JSON.parse(process.env.IZE_RPC_ARGS) : ["native/rpze_bridge.py"],
    batchRpcCommand: process.env.IZE_BATCH_COMMAND ?? process.env.IZE_RPZE_COMMAND ?? process.env.AIZE_PYTHON ?? path.join(root, ".python311", "python.exe"),
    batchRpcArgs: process.env.IZE_BATCH_ARGS ? JSON.parse(process.env.IZE_BATCH_ARGS) : process.env.IZE_RPZE_ARGS ? JSON.parse(process.env.IZE_RPZE_ARGS) : ["native/rpze_bridge.py"],
    maintenanceRpcCommand: process.env.IZE_MAINTENANCE_COMMAND ?? (adapter === "toolkit" ? process.env.IZE_TOOLKIT_COMMAND ?? "native\\bin\\aize_toolkit_bridge.exe" : process.env.IZE_RPZE_COMMAND ?? "D:\\Code\\aize\\.python311\\python.exe"),
    maintenanceRpcArgs: process.env.IZE_MAINTENANCE_ARGS ? JSON.parse(process.env.IZE_MAINTENANCE_ARGS) : adapter === "toolkit" ? [] : process.env.IZE_RPZE_ARGS ? JSON.parse(process.env.IZE_RPZE_ARGS) : ["native/rpze_bridge.py"]
  })
    .listen(port, "127.0.0.1", () => console.log(`AIZE: http://127.0.0.1:${port}`));
}
