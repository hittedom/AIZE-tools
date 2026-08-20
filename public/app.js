import { createFormationUi } from "./formation-ui.js?v=20260808-7";
import { createVisualEditor } from "./visual-editor.js?v=20260820-2";
import { createIzeCalculatorUi } from "./ize-calculator-ui.js?v=20260808-7";
import { createSingleLaneQueryUi } from "./single-lane-query-ui.js?v=20260810-1";
import { rushRoundChanged, shouldResetPlanOnRushSync } from "./rush-mode.js?v=20260813-1";

const $ = (selector) => document.querySelector(selector);
$("#simulator").checked = false;

const runtimePanel = document.createElement("section");
runtimePanel.className = "panel runtime-panel";
runtimePanel.innerHTML = `
  <div class="panel-title"><div><span class="step">00</span><h2>PVZ 程序位置</h2></div><span id="pvz-path-status" class="badge muted">未检查</span></div>
  <p class="runtime-note">单次执行会连接已打开的游戏；批量验证需要此路径启动独立的隐藏测试游戏。</p>
  <div class="runtime-path-row"><input id="pvz-path" type="text" spellcheck="false" placeholder="例如 C:\\Games\\PlantsVsZombies\\PlantsVsZombies.exe"><button id="select-pvz-path">选择程序</button><button id="save-pvz-path" class="secondary">保存路径</button></div>`;
document.querySelector("main").prepend(runtimePanel);

async function api(url, options = {}) {
  const response = await fetch(url, { headers: { "content-type": "application/json" }, ...options });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message ?? "请求失败");
  return data;
}

function toast(message) {
  const node = $("#toast");
  node.textContent = message;
  node.classList.add("show");
  setTimeout(() => node.classList.remove("show"), 2600);
}

function renderPvzPath(settings) {
  $("#pvz-path").value = settings.pvzPath ?? "";
  const status = $("#pvz-path-status");
  status.textContent = settings.exists ? "路径有效" : settings.configured ? "路径失效" : "尚未设置";
  status.className = `badge ${settings.exists ? "" : "error"}`;
}

api("/api/settings/runtime").then(renderPvzPath).catch((error) => { $("#pvz-path-status").textContent = error.message; });
$("#select-pvz-path").addEventListener("click", async () => {
  $("#select-pvz-path").disabled = true;
  try {
    const settings = await api("/api/settings/pvz-path/select", { method: "POST", body: "{}" });
    renderPvzPath(settings);
    if (!settings.cancelled) toast("PVZ 程序路径已保存");
  } catch (error) { toast(`选择 PVZ 程序失败：${error.message}`); }
  finally { $("#select-pvz-path").disabled = false; }
});
$("#save-pvz-path").addEventListener("click", async () => {
  $("#save-pvz-path").disabled = true;
  try {
    const settings = await api("/api/settings/runtime", { method: "PUT", body: JSON.stringify({ pvzPath: $("#pvz-path").value }) });
    renderPvzPath(settings);
    toast("PVZ 程序路径已保存");
  } catch (error) { toast(`保存 PVZ 路径失败：${error.message}`); }
  finally { $("#save-pvz-path").disabled = false; }
});

const formationUi = createFormationUi({ api, toast });
createIzeCalculatorUi({ api, toast, formationUi });
async function loadTimingConfig() {
  return api(`/config/timing.json?time=${Date.now()}`, { cache: "no-store" });
}
const timingConfig = await loadTimingConfig();
let singleLaneQueryUi;
const visualEditor = createVisualEditor({ api, toast, timingConfig, reloadTimingConfig: loadTimingConfig, onQuerySingleLane: (row) => singleLaneQueryUi.open(row) });
singleLaneQueryUi = createSingleLaneQueryUi({ api, toast, formationUi, visualEditor });
const verifyNoStoreButton = document.createElement("button");
verifyNoStoreButton.id = "verify-no-store";
verifyNoStoreButton.className = "secondary";
verifyNoStoreButton.hidden = true;
verifyNoStoreButton.textContent = "\u5355\u7834\u9a8c\u8bc1\u4e0d\u5165\u5e93";
document.querySelector("#verify").before(verifyNoStoreButton);
const workspaceModeKey = "aize:workspace-mode";
const workspaceModeSelect = $("#workspace-mode");
const storedWorkspaceMode = localStorage.getItem(workspaceModeKey);
workspaceModeSelect.value = ["test", "single-lane", "rush"].includes(storedWorkspaceMode) ? storedWorkspaceMode : "test";
formationUi.setMode(workspaceModeSelect.value, { resetSun: workspaceModeSelect.value === "single-lane" });
let gameOperationBusy = false;
let rushSyncPromise = null;
let lastRushSnapshot = null;
let autoCollectEnabled = false;
const autoCollectPreferenceKey = "aize:auto-collect";
const autoAdvancePreferenceKey = "aize:auto-advance";
let autoAdvanceEnabled = localStorage.getItem(autoAdvancePreferenceKey) !== "false";
const resetPlanOnRoundPreferenceKey = "aize:reset-plan-on-round";
const resetPlanOnRoundCheckbox = $("#reset-plan-on-round");
resetPlanOnRoundCheckbox.checked = localStorage.getItem(resetPlanOnRoundPreferenceKey) !== "false";
const speedControl = document.createElement("label");
speedControl.className = "speed-control";
speedControl.innerHTML = '<span>&#27979;&#35797;&#20493;&#36895;</span><span id="game-speed" class="speed-buttons" role="group" aria-label="Game speed"></span><small id="game-speed-actual"></small>';
$("#auto-collect").before(speedControl);
const speedButtons = [1, 2, 5, 10].map((multiplier) => {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "secondary";
  button.dataset.multiplier = multiplier;
  button.textContent = `${multiplier}×`;
  button.addEventListener("click", () => setGameSpeed(multiplier));
  $("#game-speed").append(button);
  return button;
});

async function setGameSpeed(multiplier) {
  speedButtons.forEach((button) => { button.disabled = true; });
  try {
    const result = await api("/api/game/speed", { method: "PUT", body: JSON.stringify({ multiplier }) });
    renderGameSpeed(result);
    toast(`\u6d4b\u8bd5\u500d\u901f\u5df2\u8bbe\u7f6e\u4e3a ${result.multiplier}\u00d7`);
  } catch (error) {
    toast(`\u500d\u901f\u8bbe\u7f6e\u5931\u8d25\uff1a${error.message}`);
  } finally {
    speedButtons.forEach((button) => { button.disabled = false; });
  }
}

function renderGameSpeed(result) {
  speedButtons.forEach((button) => button.classList.toggle("active-speed", Number(button.dataset.multiplier) === Number(result.multiplier)));
  $("#game-speed-actual").textContent = `${result.frameDurationMs}ms / \u5b9e\u9645 ${Number(result.actualMultiplier).toFixed(2)}\u00d7`;
}

api("/api/game/speed").then(renderGameSpeed).catch(() => { $("#game-speed-actual").textContent = "\u7b49\u5f85\u6e38\u620f"; });

$("#auto-collect").addEventListener("click", async () => {
  try {
    const result = await api("/api/game/auto-collect", { method: "PUT", body: JSON.stringify({ enabled: !autoCollectEnabled }) });
    setAutoCollectButton(result.enabled);
    localStorage.setItem(autoCollectPreferenceKey, String(result.enabled));
    toast(result.enabled ? "自动收集已开启" : "自动收集已关闭");
  } catch (error) { toast(`自动收集设置失败：${error.message}`); }
});

function setAutoCollectButton(enabled) {
  autoCollectEnabled = enabled;
  const button = $("#auto-collect");
  button.textContent = `自动收集：${enabled ? "开启" : "关闭"}`;
  button.classList.toggle("active-feature", enabled);
}

$("#auto-advance").addEventListener("click", () => {
  autoAdvanceEnabled = !autoAdvanceEnabled;
  localStorage.setItem(autoAdvancePreferenceKey, String(autoAdvanceEnabled));
  renderAutoAdvance();
  toast(autoAdvanceEnabled ? "自动过关已开启" : "自动过关已关闭，吃完五个脑子后停留当前关卡");
});

function renderAutoAdvance() {
  const button = $("#auto-advance");
  button.hidden = workspaceModeSelect.value !== "rush";
  button.textContent = `自动过关：${autoAdvanceEnabled ? "开启" : "关闭"}`;
  button.classList.toggle("active-feature", autoAdvanceEnabled);
}

resetPlanOnRoundCheckbox.addEventListener("change", () => {
  localStorage.setItem(resetPlanOnRoundPreferenceKey, String(resetPlanOnRoundCheckbox.checked));
  toast(resetPlanOnRoundCheckbox.checked ? "跳关后将重置阵解" : "跳关后将保留当前阵解");
});

$("#query").addEventListener("click", async () => {
  try {
    const data = await api("/api/solutions/query", { method: "POST", body: JSON.stringify({ formationText: formationUi.getFormationText() }) });
    if (!data.solution) return toast("数据库中暂无阵解");
    visualEditor.loadScript(data.solution.language);
    toast(`找到阵解，平均消耗 ${data.solution.avgSunSpent} 阳光`);
  } catch (error) { toast(error.message); }
});

$("#export-database").addEventListener("click", async () => {
  const button = $("#export-database");
  button.disabled = true;
  try {
    if (typeof window.showDirectoryPicker !== "function") throw new Error("\u5f53\u524d\u6d4f\u89c8\u5668\u4e0d\u652f\u6301\u76ee\u5f55\u9009\u62e9\uff0c\u8bf7\u4f7f\u7528\u65b0\u7248 Edge \u6216 Chrome");
    const directory = await window.showDirectoryPicker({ mode: "readwrite" });
    const response = await fetch("/api/database/export", { cache: "no-store" });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error?.message ?? "\u6570\u636e\u5e93\u5bfc\u51fa\u5931\u8d25");
    }
    const disposition = response.headers.get("content-disposition") ?? "";
    const filename = disposition.match(/filename="([^"]+)"/)?.[1] ?? "aize-solutions.db";
    const file = await directory.getFileHandle(filename, { create: true });
    const writable = await file.createWritable();
    await writable.write(await response.blob());
    await writable.close();
    const count = response.headers.get("x-aize-solutions");
    toast("\u6570\u636e\u5e93\u5df2\u5bfc\u51fa\uff1a" + filename + (count ? "\uff08" + count + " \u6761\u9635\u89e3\uff09" : ""));
  } catch (error) {
    if (error?.name !== "AbortError") toast("\u5bfc\u51fa\u6570\u636e\u5e93\u5931\u8d25\uff1a" + error.message);
  } finally {
    button.disabled = false;
  }
});

async function readCurrentFormation({ silent = false, message = "已读取当前游戏阵型" } = {}) {
  const data = await api("/api/game/formation");
  formationUi.loadFormation(data.formation);
  if (!silent) toast(message);
  return data;
}

$("#read-game").addEventListener("click", async () => {
  try {
    await readCurrentFormation();
  } catch (error) { toast(error.message); }
});

workspaceModeSelect.addEventListener("change", async () => {
  localStorage.setItem(workspaceModeKey, workspaceModeSelect.value);
  lastRushSnapshot = null;
  formationUi.setMode(workspaceModeSelect.value, { resetSun: workspaceModeSelect.value === "single-lane" });
  renderWorkspaceMode();
  if (workspaceModeSelect.value === "single-lane") return toast("已切换到单破测试入库模式：目标固定第一路，默认阳光5000");
  if (workspaceModeSelect.value !== "rush") return toast("已切换到测试模式：执行时会重置场地");
  try {
    await syncRushFormation(true);
    toast("已切换到冲关模式：执行时保留当前场地");
  } catch (error) {
    toast(`冲关模式等待游戏：${error.message}`);
  }
});

function renderWorkspaceMode() {
  const rushing = workspaceModeSelect.value === "rush";
  const singleLane = workspaceModeSelect.value === "single-lane";
  verifyNoStoreButton.hidden = !singleLane;
  $("#run").textContent = rushing ? "执行当前关卡" : singleLane ? "单破测试一次" : "执行一次";
  $("#verify").textContent = singleLane ? "单破验证并入库" : "批量验证并择优入库";
  $("#run").title = rushing ? "不重置植物、僵尸、脑子和阳光，直接在当前场地执行阵解" : singleLane ? "使用第一路单行阵型、第一路脑子和输入阳光执行一次" : "按输入阵型和阳光重置场地后执行";
  renderAutoAdvance();
  $("#reset-plan-on-round-label").hidden = !rushing;
}

function syncRushFormation(force = false) {
  if (workspaceModeSelect.value !== "rush" || gameOperationBusy) return Promise.resolve(false);
  if (rushSyncPromise) return rushSyncPromise;
  const operation = (async () => {
    const snapshot = await api("/api/game/snapshot");
    const previousSnapshot = lastRushSnapshot;
    const roundChanged = rushRoundChanged(previousSnapshot, snapshot);
    const changed = force || !previousSnapshot || roundChanged || snapshot.timeCs < previousSnapshot.timeCs;
    lastRushSnapshot = { endlessRound: snapshot.endlessRound, timeCs: snapshot.timeCs };
    if (!changed) return false;
    await readCurrentFormation({ silent: true });
    if (shouldResetPlanOnRushSync(previousSnapshot, snapshot, resetPlanOnRoundCheckbox.checked)) {
      visualEditor.resetPlan();
      toast(`已进入第 ${snapshot.endlessRound} 关，阵解已重置`);
    }
    return true;
  })();
  rushSyncPromise = operation;
  const clear = () => { if (rushSyncPromise === operation) rushSyncPromise = null; };
  operation.then(clear, clear);
  return operation;
}

renderWorkspaceMode();
setInterval(() => syncRushFormation().catch(() => { lastRushSnapshot = null; }), 1500);

$("#set-sun").addEventListener("click", async () => {
  const button = $("#set-sun");
  button.disabled = true;
  try {
    const sun = Number($("#sun").value);
    const result = await api("/api/game/sun", { method: "PUT", body: JSON.stringify({ sun }) });
    toast(`当前阳光已改为 ${result.sun}`);
  } catch (error) {
    toast(`改变阳光失败：${error.message}`);
  } finally {
    button.disabled = false;
  }
});

$("#run").addEventListener("click", () => run(false));
$("#verify").addEventListener("click", () => run(true, true));
verifyNoStoreButton.addEventListener("click", () => run(true, false));

async function run(verify, store = true) {
  if (gameOperationBusy) return;
  gameOperationBusy = true;
  setExecutionButtonsDisabled(true);
  const rushExecution = !verify && workspaceModeSelect.value === "rush";
  const rushMode = workspaceModeSelect.value === "rush";
  if (rushMode) {
    if (rushSyncPromise) await rushSyncPromise.catch(() => {});
  }
  if (!await visualEditor.validateCode()) {
    gameOperationBusy = false;
    setExecutionButtonsDisabled(false);
    return;
  }
  const output = $("#result");
  output.textContent = verify ? "批量验证中…" : rushExecution ? "正在当前关卡直接执行…" : "正在重置当前游戏并执行…";
  try {
    const data = await api(verify ? "/api/solutions/verify" : "/api/executions", {
      method: verify ? "PUT" : "POST",
      body: JSON.stringify({
        formationText: formationUi.getFormationText(),
        language: visualEditor.getLanguage(),
        trials: Number($("#trials").value),
        store: verify ? store : undefined,
        simulator: verify && $("#simulator").checked,
        mode: rushExecution ? "rush" : workspaceModeSelect.value === "single-lane" ? "single-lane" : "human",
        resetField: !rushExecution,
        autoAdvance: rushExecution ? autoAdvanceEnabled : false
      })
    });
    output.textContent = verify ? formatVerification(data) : formatExecution(data);
  } catch (error) {
    output.textContent = `失败：${error.message}`;
  } finally {
    gameOperationBusy = false;
    setExecutionButtonsDisabled(false);
    if (rushExecution) {
      setTimeout(() => syncRushFormation().catch(() => {}), 300);
    }
  }
}

function setExecutionButtonsDisabled(disabled) {
  $("#run").disabled = disabled;
  $("#verify").disabled = disabled;
  verifyNoStoreButton.disabled = disabled;
}

function formatExecution(data) {
  return data.success
    ? `是否成功：是\n执行时间：${data.durationCs} cs\n剩余阳光：${data.sunRemaining}\n消耗阳光：${data.sunSpent}${data.autoAdvancePausedForGift ? "\n本关有礼物：已暂停自动跳关，请点击游戏中的礼物进入下一关" : ""}`
    : `是否成功：否\n失败原因：${data.failureReason}\n执行时间：${data.durationCs} cs\n剩余阳光：${data.sunRemaining}`;
}

function formatVerification(data) {
  const mode = data.verificationMode === "simulator" ? "内置模拟器（未启动真实游戏）" : "真实游戏跳帧";
  const failures = [...new Set((data.failures ?? []).filter(Boolean))].slice(0, 3);
  return [
    `验证方式：${mode}`,
    `测试次数：${data.trials}`,
    `成功次数：${data.successes}`,
    `成功率：${(data.successRate * 100).toFixed(2)}%`,
    `是否达到入库标准：${data.accepted ? "是" : "否"}`,
    `平均阳光消耗：${data.avgSunSpent ?? "无成功样本"}`,
    `平均执行时间：${data.avgDurationCs ?? "无成功样本"} cs`,
    `数据库更新：${data.stored ? "是" : "否"}`,
    ...(failures.length ? ["失败原因：", ...failures.map((reason) => `- ${reason}`)] : [])
  ].join("\n");
}

try {
  await api("/health");
  $("#health").textContent = "服务正常";
  try {
    const savedPreference = localStorage.getItem(autoCollectPreferenceKey);
    const enabled = savedPreference === null ? true : savedPreference === "true";
    const result = await api("/api/game/auto-collect", { method: "PUT", body: JSON.stringify({ enabled }) });
    setAutoCollectButton(result.enabled);
  }
  catch { $("#auto-collect").textContent = "自动收集：等待游戏"; }
  if (workspaceModeSelect.value === "rush") await syncRushFormation(true).catch(() => {});
} catch {
  $("#health").textContent = "服务离线";
  $("#health").className = "badge error";
}
