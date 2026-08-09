import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "../src/server.js";
import { loadRuntimeConfig, saveRuntimeConfig, validatePvzPath } from "../src/infrastructure/runtime-config.js";

test("runtime config persists a valid PlantsVsZombies executable path", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "aize-runtime-"));
  const executable = path.join(directory, "PlantsVsZombies.exe");
  const configFile = path.join(directory, "runtime.json");
  fs.writeFileSync(executable, "test");
  assert.equal(validatePvzPath(executable), executable);
  saveRuntimeConfig({ pvzPath: executable }, configFile);
  assert.deepEqual(loadRuntimeConfig(configFile), { pvzPath: executable });
  fs.rmSync(directory, { recursive: true, force: true });
});

test("runtime settings endpoint updates PVZ_PATH and resets the batch bridge", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "aize-runtime-api-"));
  const executable = path.join(directory, "PlantsVsZombies.exe");
  const configFile = path.join(directory, "runtime.json");
  fs.writeFileSync(executable, "test");
  let resetCalls = 0;
  const database = { close() {} };
  const service = { async resetBatchAdapter() { resetCalls += 1; }, async close() {} };
  const previous = process.env.PVZ_PATH;
  const server = createServer({ database, service, runtimeConfigFile: configFile });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const saved = await fetch(`http://127.0.0.1:${port}/api/settings/runtime`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pvzPath: executable })
  }).then((response) => response.json());
  assert.equal(saved.exists, true);
  assert.equal(process.env.PVZ_PATH, executable);
  assert.equal(resetCalls, 1);
  await new Promise((resolve) => server.close(resolve));
  if (previous === undefined) delete process.env.PVZ_PATH;
  else process.env.PVZ_PATH = previous;
  fs.rmSync(directory, { recursive: true, force: true });
});
