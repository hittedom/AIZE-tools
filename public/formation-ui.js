import { PLANTS, PLANT_BY_CODE } from "./plant-data.js?v=20260808-9";

export function parseSingleLaneClipboard(text) {
  const lines = String(text).replace(/\r/g, "").split("\n").map((line) => line.trim()).filter(Boolean);
  if (lines.length !== 1) throw new Error("单破模式只接受一行植物编码");
  const cells = lines[0].split(/\s+/);
  if (cells.length !== 5) throw new Error("单破阵型必须包含5个植物编码");
  if (cells.some((code) => !PLANT_BY_CODE.has(String(code)))) throw new Error("阵型中包含不支持的植物编码");
  return cells.map(String);
}

export function createFormationUi({ api, toast }) {
  const state = { mode: "test", targets: new Set([1, 2, 3, 4, 5]), activeCell: 0, cells: Array(25).fill("0") };
  const grid = document.querySelector("#grid");
  const picker = document.querySelector("#plant-picker");
  const plantOptions = document.querySelector("#plant-options");

  for (let index = 0; index < 25; index += 1) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "plant-cell";
    button.dataset.index = index;
    button.addEventListener("click", () => openPicker(index));
    button.addEventListener("keydown", (event) => moveByKey(event, index));
    grid.append(button);
  }

  for (const plant of PLANTS) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "plant-option";
    button.innerHTML = `${plant.image ? `<img class="plant-icon" src="${plant.image}" alt="">` : '<span class="plant-icon empty-plant">·</span>'}<strong></strong><small></small>`;
    button.querySelector("strong").textContent = plant.name;
    button.querySelector("small").textContent = `编码 ${plant.code}`;
    button.addEventListener("click", () => choosePlant(plant.code));
    plantOptions.append(button);
  }

  for (let row = 1; row <= 5; row += 1) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = row;
    button.className = "active";
    button.addEventListener("click", () => {
      state.targets.has(row) ? state.targets.delete(row) : state.targets.add(row);
      if (!state.targets.size) state.targets.add(row);
      renderTargets();
      syncFormation();
    });
    document.querySelector("#targets").append(button);
  }

  document.querySelector("#close-plant-picker").addEventListener("click", closePicker);
  const placeFormationButton = document.createElement("button");
  placeFormationButton.id = "place-formation";
  placeFormationButton.type = "button";
  placeFormationButton.textContent = "\u653e\u7f6e\u690d\u7269";
  placeFormationButton.title = "\u53ea\u5c06\u524d\u7aef\u7f16\u8f91\u7684 5x5 \u690d\u7269\u5199\u5165\u5f53\u524d\u6e38\u620f\uff0c\u4fdd\u7559\u5f53\u524d\u9633\u5149";
  document.querySelector("#copy-formation").after(placeFormationButton);
  const resetFieldButton = document.createElement("button");
  resetFieldButton.id = "reset-field";
  resetFieldButton.type = "button";
  resetFieldButton.textContent = "\u91cd\u7f6e\u573a\u5730";
  resetFieldButton.title = "\u6e05\u9664\u5f53\u524d\u690d\u7269\u548c\u50f5\u5c38\uff0c\u518d\u5199\u5165\u524d\u7aef\u9635\u578b\u3001\u521d\u59cb\u9633\u5149\u548c\u76ee\u6807\u884c\u8111\u5b50";
  placeFormationButton.after(resetFieldButton);
  placeFormationButton.addEventListener("click", placeFormationInGame);
  resetFieldButton.addEventListener("click", resetFieldInGame);
  document.addEventListener("pointerdown", (event) => {
    if (!picker.hidden && !picker.contains(event.target) && !event.target.closest(".plant-cell")) closePicker();
  });
  document.querySelector("#sun").addEventListener("input", syncFormation);
  document.querySelector("#paste-formation").addEventListener("click", pasteFormation);
  document.querySelector("#copy-formation").addEventListener("click", async () => {
    await navigator.clipboard.writeText(state.mode === "single-lane" ? state.cells.slice(0, 5).join(" ") : getFormationText());
    toast("阵型编码已复制");
  });

  function openPicker(index) {
    if (!isEditableCell(index)) return;
    state.activeCell = index;
    picker.hidden = false;
    renderCells();
    const cell = grid.children[index];
    const rect = cell.getBoundingClientRect();
    const width = picker.offsetWidth || 430;
    const left = Math.min(window.innerWidth - width - 10, Math.max(10, rect.right - 12));
    const top = Math.min(window.innerHeight - picker.offsetHeight - 10, rect.bottom + 7);
    picker.style.left = `${left}px`;
    picker.style.top = `${Math.max(10, top)}px`;
  }

  function closePicker() { picker.hidden = true; renderCells(); }

  function choosePlant(code) {
    state.cells[state.activeCell] = code;
    renderCells();
    syncFormation();
    const lastEditableCell = state.mode === "single-lane" ? 4 : 24;
    if (state.activeCell < lastEditableCell) {
      const next = state.activeCell + 1;
      state.activeCell = next;
      grid.children[next].focus();
      requestAnimationFrame(() => openPicker(next));
    } else closePicker();
  }

  async function placeFormationInGame() {
    setGameButtonsDisabled(true);
    try {
      await api("/api/game/formation", { method: "POST", body: JSON.stringify({ formationText: getFormationText() }) });
      toast("\u690d\u7269\u5df2\u653e\u7f6e\uff0c\u5f53\u524d\u6e38\u620f\u9633\u5149\u4fdd\u6301\u4e0d\u53d8");
    } catch (error) {
      toast(`\u653e\u7f6e\u9635\u578b\u5931\u8d25\uff1a${error.message}`);
    } finally {
      setGameButtonsDisabled(false);
    }
  }

  async function resetFieldInGame() {
    setGameButtonsDisabled(true);
    try {
      const result = await api("/api/game/reset", { method: "POST", body: JSON.stringify({ formationText: getFormationText() }) });
      const brainRows = result.brainRows?.join("\u3001") || "\u65e0";
      toast(`\u573a\u5730\u5df2\u91cd\u7f6e\uff1a\u690d\u7269\u5df2\u653e\u7f6e\uff0c\u9633\u5149 ${result.sun}\uff0c\u8111\u5b50\u884c ${brainRows}`);
    } catch (error) {
      toast(`\u91cd\u7f6e\u573a\u5730\u5931\u8d25\uff1a${error.message}`);
    } finally {
      setGameButtonsDisabled(false);
    }
  }

  function setGameButtonsDisabled(disabled) {
    placeFormationButton.disabled = disabled;
    resetFieldButton.disabled = disabled;
  }

  function moveByKey(event, index) {
    const moves = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -5, ArrowDown: 5 };
    if (!(event.key in moves)) return;
    event.preventDefault();
    const target = index + moves[event.key];
    if (target >= 0 && target < 25 && isEditableCell(target) && (event.key !== "ArrowLeft" || index % 5 !== 0) && (event.key !== "ArrowRight" || index % 5 !== 4)) {
      grid.children[target].focus();
    }
  }

  async function pasteFormation() {
    try {
      const text = await navigator.clipboard.readText();
      if (!text.trim()) throw new Error("剪贴板中没有阵型编码");
      if (state.mode === "single-lane") {
        state.targets = new Set([1]);
        state.cells = [...parseSingleLaneClipboard(text), ...Array(20).fill("0")];
        renderTargets();
        renderCells();
        syncFormation();
        toast("单行阵型已从剪贴板导入");
        return;
      }
      const data = await api("/api/formations/parse", { method: "POST", body: JSON.stringify({ formationText: text }) });
      loadFormation(data.formation);
      toast("阵型已从剪贴板导入");
    } catch (error) {
      toast(`粘贴失败：${error.message}`);
    }
  }

  function loadFormation(formation) {
    state.targets = state.mode === "single-lane" ? new Set([1]) : new Set(formation.targetRows);
    const cells = formation.plants.flat().map((code) => PLANT_BY_CODE.has(String(code)) ? String(code) : "0");
    state.cells = state.mode === "single-lane" ? [...cells.slice(0, 5), ...Array(20).fill("0")] : cells;
    document.querySelector("#sun").value = formation.initialSun;
    renderTargets();
    renderCells();
    syncFormation();
  }

  function renderTargets() {
    [...document.querySelector("#targets").children].forEach((button, index) => {
      button.classList.toggle("active", state.targets.has(index + 1));
      button.disabled = state.mode === "single-lane";
      button.hidden = state.mode === "single-lane" && index > 0;
    });
  }

  function renderCells() {
    [...grid.children].forEach((button, index) => {
      const plant = PLANT_BY_CODE.get(state.cells[index]) ?? PLANT_BY_CODE.get("0");
      button.dataset.code = plant.code;
      button.innerHTML = `${plant.image ? `<img class="plant-thumb" src="${plant.image}" alt="">` : '<span class="plant-thumb empty-plant">·</span>'}<small>${plant.name}</small>`;
      button.classList.toggle("is-active", !picker.hidden && index === state.activeCell);
      button.disabled = !isEditableCell(index);
      button.hidden = state.mode === "single-lane" && index >= 5;
      button.title = `${Math.floor(index / 5) + 1}-${index % 5 + 1}：${plant.name}（${plant.code}）`;
    });
  }

  function syncFormation() {
    const rows = Array.from({ length: 5 }, (_, row) => state.cells.slice(row * 5, row * 5 + 5).join(" "));
    document.querySelector("#formation").value = state.mode === "single-lane" ? rows[0] : [[...state.targets].sort().join(" "), document.querySelector("#sun").value || "0", ...rows].join("\n");
    document.dispatchEvent(new CustomEvent("aize:formation-change"));
  }

  function getFormationText() {
    const rows = Array.from({ length: 5 }, (_, row) => state.cells.slice(row * 5, row * 5 + 5).join(" "));
    return [[...state.targets].sort().join(" "), document.querySelector("#sun").value || "0", ...rows].join("\n");
  }

  function isEditableCell(index) {
    return state.mode !== "single-lane" || index < 5;
  }

  function setMode(mode, options = {}) {
    state.mode = mode === "single-lane" ? "single-lane" : "test";
    if (state.mode === "single-lane") {
      state.targets = new Set([1]);
      state.cells = [...state.cells.slice(0, 5), ...Array(20).fill("0")];
      state.activeCell = Math.min(state.activeCell, 4);
      closePicker();
      if (options.resetSun !== false) document.querySelector("#sun").value = "5000";
    }
    document.querySelector("#plant-grid-label").textContent = state.mode === "single-lane" ? "单行植物编码（第一路）" : "5 × 5 植物编码";
    document.querySelector("#formation").rows = state.mode === "single-lane" ? 2 : 8;
    renderTargets();
    renderCells();
    syncFormation();
  }

  renderTargets();
  renderCells();
  syncFormation();
  return { getFormationText, loadFormation, setMode };
}
