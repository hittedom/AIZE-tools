import { TRIGGERS, ZOMBIES } from "./plant-data.js?v=20260808-9";

const DEFAULT_TIMING_CONFIG = Object.freeze({
  executionTimeoutCs: 60000,
  conditionPollCs: 1,
  defaultPlacementDelayCs: 0,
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
let activeTimingConfig = { ...DEFAULT_TIMING_CONFIG };

export function createVisualEditor({ api, toast, timingConfig = DEFAULT_TIMING_CONFIG, reloadTimingConfig, onQuerySingleLane }) {
  applyTimingConfig(timingConfig);
  const templateStorageKey = "aize:zombie-placement-templates:v1";
  const state = { nodes: [], sequence: 0, activeNodeId: null, executionTimeoutCs: activeTimingConfig.executionTimeoutCs, globalRow: 1, globalCol: 6, templates: loadTemplates(templateStorageKey) };
  const container = document.querySelector("#visual-nodes");
  const scriptBox = document.querySelector("#script");
  const quickPanel = document.createElement("div");
  quickPanel.className = "zombie-quick-panel";
  document.querySelector(".graph-tools").after(quickPanel);
  const timeoutLabel = document.createElement("label");
  timeoutLabel.className = "execution-timeout";
  timeoutLabel.innerHTML = `&#25972;&#20307;&#31561;&#24453;&#36229;&#26102;&#65288;&#31186;&#65289;<input id="execution-timeout" type="number" min="1" value="${activeTimingConfig.executionTimeoutCs / 100}">`;
  document.querySelector(".graph-tools").append(timeoutLabel);
  document.querySelector("#execution-timeout").addEventListener("change", (event) => {
    state.executionTimeoutCs = Math.max(100, Number(event.target.value || activeTimingConfig.executionTimeoutCs / 100) * 100);
    event.target.value = state.executionTimeoutCs / 100;
    compile();
  });

  document.querySelector("#add-node").addEventListener("click", () => addNode());
  document.querySelector("#add-precise-digger-node").addEventListener("click", () => {
    const candidates = metalNodeCandidates(state.nodes, state.nodes.length);
    if (!candidates.length) {
      toast("请先在上方添加铁桶、橄榄球、扶梯或矿工僵尸节点");
      return;
    }
    addNode({ nodeMode: "precise_digger", zombieType: "digger", precisePrevious: candidates.at(-1).id });
  });
  document.querySelector("#add-loop-node").addEventListener("click", () => addNode({ nodeMode: "loop" }));
  document.querySelector("#add-repair-node").addEventListener("click", () => addNode({ nodeMode: "repair_observe", row: state.globalRow }));
  document.querySelector("#initialize-placement").addEventListener("click", () => {
    if (!window.confirm("确定清空整个僵尸放置方案并恢复默认设置吗？")) return;
    state.nodes = [];
    state.sequence = 0;
    state.activeNodeId = null;
    state.executionTimeoutCs = activeTimingConfig.executionTimeoutCs;
    document.querySelector("#execution-timeout").value = activeTimingConfig.executionTimeoutCs / 100;
    addNode();
    toast("整个僵尸放置方案已初始化");
  });
  document.querySelector("#paste-code").addEventListener("click", pasteCode);
  document.querySelector("#validate").addEventListener("click", validateCode);
  renderQuickPanel();
  syncPersistentTemplates().catch((error) => toast(`\u6a21\u677f\u52a0\u8f7d\u5931\u8d25\uff1a${error.message}`));

  function renderQuickPanel() {
    quickPanel.innerHTML = `
      <div class="quick-panel-row"><strong>僵尸面板</strong><label>全局位置 <select data-global-row>${numberOptions(1, 5, state.globalRow)}</select>-<select data-global-col>${numberOptions(1, 9, state.globalCol)}</select></label></div>
      <div class="quick-panel-query"><button type="button" data-query-single-lane class="secondary">&#26597;&#35810;&#20840;&#23616;&#34892;&#21333;&#30772;</button></div>
      <div class="zombie-buttons">${ZOMBIES.map((zombie) => `<button type="button" data-quick-zombie="${zombie.value}" class="secondary"><strong>${zombie.label}</strong><small>${zombie.cost}\u9633\u5149 \u00b7 ${formatPeas(zombie.hp)}\u8c4c\u8c46\u8840</small></button>`).join("")}</div>
      <div class="template-tools"><strong>放置模板</strong><select data-template-select><option value="">选择已保存模板</option>${state.templates.map((template) => `<option value="${template.id}">${escapeHtml(template.name)} · ${template.nodes.length}节点 · ${template.variableRow ? "不定行" : "固定行"}</option>`).join("")}</select><label class="template-option"><input type="checkbox" data-template-variable-row>保存为不定行</label><label class="template-option" data-template-target-wrap hidden>插入到第<select data-template-target-row>${numberOptions(1, 5, state.globalRow)}</select>行</label><button type="button" data-save-template class="secondary">保存当前为模板</button><button type="button" data-insert-template>插入模板</button><button type="button" data-rename-template class="secondary">修改名称</button><button type="button" data-delete-template class="secondary">删除模板</button></div>`;
    quickPanel.querySelector("[data-global-row]").addEventListener("change", (event) => { state.globalRow = Number(event.target.value); });
    quickPanel.querySelector("[data-global-col]").addEventListener("change", (event) => { state.globalCol = Number(event.target.value); });
    quickPanel.querySelector("[data-query-single-lane]").addEventListener("click", () => onQuerySingleLane?.(state.globalRow));
    quickPanel.querySelectorAll("[data-quick-zombie]").forEach((button) => button.addEventListener("click", () => {
      const zombieType = button.dataset.quickZombie;
      const valid = zombieType === "bungee" ? state.globalCol >= 1 && state.globalCol <= 5 : state.globalCol >= 6 && state.globalCol <= 9;
      if (!valid) {
        toast(zombieType === "bungee" ? "蹦极僵尸只能放在1-5列" : "除蹦极外的僵尸只能放在6-9列");
        return;
      }
      addNode({ zombieType, row: state.globalRow, col: state.globalCol });
    }));
    quickPanel.querySelector("[data-save-template]").addEventListener("click", () => saveCurrentTemplate().catch((error) => toast(`\u6a21\u677f\u4fdd\u5b58\u5931\u8d25\uff1a${error.message}`)));
    quickPanel.querySelector("[data-insert-template]").addEventListener("click", insertSelectedTemplate);
    quickPanel.querySelector("[data-rename-template]").addEventListener("click", () => renameSelectedTemplate().catch((error) => toast(`\u6a21\u677f\u91cd\u547d\u540d\u5931\u8d25\uff1a${error.message}`)));
    quickPanel.querySelector("[data-delete-template]").addEventListener("click", () => deleteSelectedTemplate().catch((error) => toast(`\u6a21\u677f\u5220\u9664\u5931\u8d25\uff1a${error.message}`)));
    quickPanel.querySelector("[data-template-select]").addEventListener("change", updateTemplateRowChooser);
  }

  async function saveCurrentTemplate() {
    if (!state.nodes.length) return toast("当前没有可保存的放置节点");
    const name = window.prompt("模板名称", `模板${state.templates.length + 1}`)?.trim();
    if (!name) return;
    if (templateNameExists(state.templates, name)) return toast(`模板名称“${name}”已存在`);
    const variableRow = quickPanel.querySelector("[data-template-variable-row]").checked;
    await api("/api/placement-templates", { method: "POST", body: JSON.stringify({ name, nodes: state.nodes, executionTimeoutCs: state.executionTimeoutCs, variableRow }) });
    await refreshTemplates();
    toast(`已保存模板：${name}`);
  }

  function insertSelectedTemplate() {
    const templateId = quickPanel.querySelector("[data-template-select]").value;
    const template = state.templates.find((item) => item.id === templateId);
    if (!template) return toast("请先选择模板");
    const targetRow = template.variableRow ? Number(quickPanel.querySelector("[data-template-target-row]").value) : null;
    const instantiated = instantiateTemplateNodes(template.nodes, state.sequence, targetRow);
    state.sequence = instantiated.sequence;
    state.nodes.push(...instantiated.nodes);
    state.activeNodeId = instantiated.nodes[0]?.id ?? state.activeNodeId;
    normalizeReferences(state.nodes);
    render();
    compile();
    toast(`已插入模板：${template.name}${template.variableRow ? `（第${targetRow}行）` : ""}`);
  }

  async function renameSelectedTemplate() {
    const templateId = quickPanel.querySelector("[data-template-select]").value;
    const template = state.templates.find((item) => item.id === templateId);
    if (!template) return toast("请先选择模板");
    const name = window.prompt("修改模板名称", template.name)?.trim();
    if (!name || name === template.name) return;
    if (templateNameExists(state.templates, name, template.id)) return toast(`模板名称“${name}”已存在`);
    await api(`/api/placement-templates/${encodeURIComponent(template.id)}`, { method: "PUT", body: JSON.stringify({ ...template, name }) });
    await refreshTemplates();
    toast(`模板已重命名为：${name}`);
  }

  function updateTemplateRowChooser() {
    const templateId = quickPanel.querySelector("[data-template-select]").value;
    const template = state.templates.find((item) => item.id === templateId);
    quickPanel.querySelector("[data-template-target-wrap]").hidden = !template?.variableRow;
  }

  async function deleteSelectedTemplate() {
    const templateId = quickPanel.querySelector("[data-template-select]").value;
    const template = state.templates.find((item) => item.id === templateId);
    if (!template) return toast("请先选择模板");
    if (!window.confirm(`确定删除模板“${template.name}”吗？`)) return;
    await api(`/api/placement-templates/${encodeURIComponent(templateId)}`, { method: "DELETE" });
    await refreshTemplates();
    toast(`已删除模板：${template.name}`);
  }

  async function syncPersistentTemplates() {
    const localTemplates = [...state.templates];
    const remote = await api("/api/placement-templates");
    const knownIds = new Set(remote.templates.map((template) => template.id));
    const knownNames = new Set(remote.templates.map((template) => String(template.name).trim().toLocaleLowerCase()));
    for (const template of localTemplates) {
      if (knownIds.has(template.id) || knownNames.has(String(template.name).trim().toLocaleLowerCase())) continue;
      await api("/api/placement-templates", { method: "POST", body: JSON.stringify(template) });
    }
    await refreshTemplates();
  }

  async function refreshTemplates() {
    state.templates = (await api("/api/placement-templates")).templates;
    persistTemplates(templateStorageKey, state.templates);
    renderQuickPanel();
  }

  function addNode(initial = {}) {
    state.sequence += 1;
    const id = initial.id ?? `n${state.sequence}`;
    const zombieType = initial.zombieType ?? "bucket";
    state.nodes.push({
      id,
      nodeMode: initial.nodeMode ?? "normal",
      zombieType: initial.nodeMode === "precise_digger" ? "digger" : zombieType,
      row: initial.row ?? 1,
      col: initial.col ?? 6,
      emergeCol: initial.emergeCol ?? 1,
      precisePrevious: initial.precisePrevious ?? "",
      purpose: initial.purpose ?? { kind: "row_completed", row: initial.row ?? 1 },
      allowedZombieTypes: initial.allowedZombieTypes ?? ZOMBIES.map((zombie) => zombie.value),
      conditionRows: initial.conditionRows ?? (() => {
        const previousZombieNode = state.nodes.findLast((node) => node.nodeMode !== "repair_observe");
        return previousZombieNode ? [[{ kind: "node_finished", reference: previousZombieNode.id }]] : [];
      })(),
      terminationCondition: initial.terminationCondition ?? { kind: "row_completed", row: initial.row ?? 1 },
      sunThreshold: initial.sunThreshold ?? null,
      placementDelayCs: initial.placementDelayCs ?? activeTimingConfig.defaultPlacementDelayCs,
      bundleTarget: initial.bundleTarget ?? "",
      bundleWithPrevious: initial.bundleWithPrevious ?? false
    });
    state.activeNodeId = id;
    render();
    compile();
  }

  function appendNodes(nodes, targetRow = state.globalRow) {
    if (!Array.isArray(nodes) || !nodes.length) return [];
    const instantiated = instantiateTemplateNodes(nodes, state.sequence, targetRow);
    state.sequence = instantiated.sequence;
    state.nodes.push(...instantiated.nodes);
    state.activeNodeId = instantiated.nodes[0]?.id ?? state.activeNodeId;
    normalizeReferences(state.nodes);
    render();
    compile();
    return instantiated.nodes.map((node) => node.id);
  }

  function render() {
    state.nodes.forEach((node, index) => migrateConditionModel(node, index, state.nodes));
    normalizeReferences(state.nodes);
    container.replaceChildren();
    state.nodes.forEach((node, index) => container.append(createCard(node, index)));
    if (!state.nodes.length) {
      const empty = document.createElement("div");
      empty.className = "empty-state";
      empty.innerHTML = "<strong>尚未添加僵尸</strong><span>点击“新增放置节点”，按实际操作顺序添加。</span>";
      container.append(empty);
    }
    renderGraph();
  }

  function createCard(node, index) {
    const card = document.createElement("article");
    const expanded = node.id === state.activeNodeId;
    card.className = `visual-node-card ${expanded ? "is-expanded" : "is-collapsed"}`;
    if (!expanded) card.tabIndex = 0;
    card.dataset.id = node.id;
    const references = state.nodes.slice(0, index);
    const precise = node.nodeMode === "precise_digger";
    const loop = node.nodeMode === "loop";
    const repair = node.nodeMode === "repair_observe";
    const minCol = precise ? 6 : node.zombieType === "bungee" ? 1 : 6;
    const maxCol = precise ? 9 : node.zombieType === "bungee" ? 5 : 9;
    const metalCandidates = metalNodeCandidates(state.nodes, index);
    const bundleCandidates = references.filter((item) => !["loop", "repair_observe"].includes(item.nodeMode));
    const previousOptions = metalCandidates.length
      ? metalCandidates.map((item) => `<option value="${item.id}" ${item.id === node.precisePrevious ? "selected" : ""}>${nodeReferenceLabel(item)}</option>`).join("")
      : '<option value="">无可用带铁器节点</option>';
    card.innerHTML = `
      <div class="node-card-head"><div><span class="node-index">${escapeHtml(node.id)}</span><strong>${precise ? "接矿节点" : loop ? "循环节点" : repair ? "补僵尸节点" : "放置节点"}</strong></div><div class="node-card-actions"><button type="button" data-action="up" class="icon-button">↑</button><button type="button" data-action="down" class="icon-button">↓</button><button type="button" data-action="delete" class="icon-button danger">×</button></div></div>
      <div class="node-form-grid">
        ${repair ? `<label>监控行<select data-field="row">${numberOptions(1, 5, node.row)}</select></label><label>补僵尸目的<select data-field="repairPurpose"><option value="row_completed" ${node.purpose?.kind === "row_completed" ? "selected" : ""}>帮助本行过关</option><option value="sunflower_cleanup" ${node.purpose?.kind === "sunflower_cleanup" ? "selected" : ""}>吃掉遗漏向日葵</option></select></label><label class="repair-zombie-types">允许记录的僵尸 ${ZOMBIES.map((zombie) => `<span><input type="checkbox" data-repair-zombie="${zombie.value}" ${node.allowedZombieTypes.includes(zombie.value) ? "checked" : ""}>${zombie.label}</span>`).join("")}</label>` : `<label>僵尸类型<select data-field="zombieType" ${precise ? "disabled" : ""}>${options(ZOMBIES, node.zombieType)}</select></label><label>放置行<select data-field="row">${numberOptions(1, 5, node.row)}</select></label><label>放置列<select data-field="col">${numberOptions(minCol, maxCol, node.col)}</select></label>`}
        ${precise ? `<label>出土列<select data-field="emergeCol">${numberOptions(1, Math.max(1, node.col - 1), node.emergeCol)}</select></label><label>上一带铁器节点<select data-field="precisePrevious" ${metalCandidates.length ? "" : "disabled"}>${previousOptions}</select></label><div class="precise-digger-timing">触发：${node.precisePrevious || "未选择"} 失去铁器，且任一激活磁力菇倒计时 ≤ <strong>${preciseDiggerCountdownCs(node.col, node.emergeCol)}cs</strong></div>` : ""}
      </div>`;

    const form = card.querySelector(".node-form-grid");
    const automaticSun = visualBundledSunThreshold(state.nodes, index);
    if (!precise) form.append(createConditionEditor(node, references, automaticSun));
    if (loop) form.append(createTerminationEditor(node, references));
    const placementDelayLabel = document.createElement("label");
    placementDelayLabel.innerHTML = `${precise ? "接矿延迟" : node.bundleTarget ? "捆绑延迟" : "放置延迟"}（cs）<input data-field="placementDelayCs" type="number" min="0" value="${node.placementDelayCs}">`;
    if (precise) placementDelayLabel.title = "从上一节点僵尸失去铁器开始计时，到放置下一只矿工僵尸的延迟";
    else if (node.bundleTarget) placementDelayLabel.title = "从被捆绑节点实际放置时开始计时，延迟结束后放置当前节点";
    if (!repair) form.append(placementDelayLabel);
    if (bundleCandidates.length && !precise && !loop && !repair) {
      const bundleLabel = document.createElement("label");
      bundleLabel.className = "bundle-field";
      bundleLabel.innerHTML = `捆绑节点<select data-field="bundleTarget"><option value="">不捆绑</option>${bundleCandidates.map((item) => `<option value="${item.id}" ${node.bundleTarget === item.id ? "selected" : ""}>${nodeReferenceLabel(item)}</option>`).join("")}</select>`;
      form.append(bundleLabel);
    }
    const summary = document.createElement("div");
    summary.className = "node-summary";
    summary.textContent = summarizeNode(node, node.bundleTarget, automaticSun);
    card.querySelector(".node-card-head").after(summary);
    const expandCard = (event) => {
      if (expanded || event.target.closest("button,input,select,textarea")) return;
      state.activeNodeId = node.id;
      render();
    };
    card.addEventListener("click", expandCard);
    card.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      expandCard(event);
    });

    card.querySelectorAll("[data-field]").forEach((input) => input.addEventListener("change", () => {
      const field = input.dataset.field;
      if (field === "repairPurpose") node.purpose = { kind: input.value, row: node.row };
      else node[field] = ["row", "col", "emergeCol", "placementDelayCs"].includes(field) ? Number(input.value) : input.value;
      if (field === "bundleTarget") node.bundleWithPrevious = Boolean(node.bundleTarget);
      if (field === "row" && repair) node.purpose = { ...(node.purpose ?? { kind: "row_completed" }), row: node.row };
      if (field === "zombieType") {
        node.col = node.zombieType === "bungee" ? Math.min(node.col, 5) : Math.max(node.col, 6);
        render();
      } else if (field === "col") {
        node.emergeCol = Math.min(node.emergeCol ?? 1, node.col - 1);
        render();
      } else if (["bundleTarget", "emergeCol", "precisePrevious"].includes(field)) render();
      compile();
    }));
    card.querySelectorAll("[data-repair-zombie]").forEach((input) => input.addEventListener("change", () => {
      node.allowedZombieTypes = [...card.querySelectorAll("[data-repair-zombie]:checked")].map((item) => item.dataset.repairZombie);
      compile();
      renderGraph();
    }));
    card.querySelector('[data-action="delete"]').addEventListener("click", () => { state.nodes.splice(index, 1); state.activeNodeId = state.nodes[Math.min(index, state.nodes.length - 1)]?.id ?? null; render(); compile(); });
    card.querySelector('[data-action="up"]').addEventListener("click", () => move(index, -1));
    card.querySelector('[data-action="down"]').addEventListener("click", () => move(index, 1));
    return card;
  }

  function createConditionEditor(node, references, automaticSun) {
    const editor = document.createElement("div");
    editor.className = "condition-editor wide";
    if (node.bundleTarget) {
      editor.innerHTML = '<div class="condition-editor-head"><strong>&#25918;&#32622;&#26465;&#20214;</strong><span>&#25414;&#32465;&#33410;&#28857;&#20351;&#29992;&#32452;&#39318;&#33410;&#28857;&#26465;&#20214;</span></div>';
      return editor;
    }
    editor.innerHTML = `
      <div class="condition-editor-head"><strong>&#25918;&#32622;&#26465;&#20214;</strong><div><button type="button" data-clear-conditions class="secondary">&#31435;&#21363;&#25918;&#32622;</button><button type="button" data-add-row class="secondary">+ &#26465;&#20214;&#34892;&#65288;OR&#65289;</button></div></div>
      <div class="condition-expression"></div>
      <label class="sun-condition"><input type="checkbox" data-sun-enabled ${node.sunThreshold !== null ? "checked" : ""}>&#33258;&#23450;&#20041;&#26368;&#20302;&#38451;&#20809;&#65288;&#26410;&#36873;&#26102;&#33258;&#21160; ${automaticSun}&#65289;<input type="number" min="0" data-sun-value value="${node.sunThreshold ?? automaticSun}" ${node.sunThreshold === null ? "disabled" : ""}></label>`;
    const expression = editor.querySelector(".condition-expression");
    if (!node.conditionRows.length) {
      const immediate = document.createElement("div");
      immediate.className = "condition-empty";
      immediate.textContent = "\u65e0\u72b6\u6001\u6761\u4ef6\uff08\u7acb\u5373\u6ee1\u8db3\uff09";
      expression.append(immediate);
    }
    node.conditionRows.forEach((row, rowIndex) => {
      const rowNode = document.createElement("div");
      rowNode.className = "condition-row";
      rowNode.innerHTML = `<div class="condition-row-head"><span>OR ${rowIndex + 1} &#183; &#34892;&#20869; AND</span><div><button type="button" data-add-condition="${rowIndex}" class="icon-button">+</button><button type="button" data-delete-row="${rowIndex}" class="icon-button danger">&#215;</button></div></div><div class="condition-items"></div>`;
      const items = rowNode.querySelector(".condition-items");
      row.forEach((condition, conditionIndex) => {
        const item = document.createElement("div");
        item.className = "condition-item";
        item.innerHTML = `<select data-condition-kind data-row="${rowIndex}" data-condition="${conditionIndex}">${conditionTypeOptions(condition.kind, references)}</select>${conditionFieldsHtml(condition, references, rowIndex, conditionIndex)}<button type="button" data-delete-condition="${rowIndex}:${conditionIndex}" class="icon-button danger">&#215;</button>`;
        items.append(item);
      });
      expression.append(rowNode);
    });

    editor.querySelector("[data-add-row]").addEventListener("click", () => {
      node.conditionRows.push([defaultVisualCondition(references)]);
      render(); compile();
    });
    editor.querySelector("[data-clear-conditions]").addEventListener("click", () => {
      node.conditionRows = [];
      render(); compile();
    });
    editor.querySelectorAll("[data-add-condition]").forEach((button) => button.addEventListener("click", () => {
      node.conditionRows[Number(button.dataset.addCondition)].push(defaultVisualCondition(references));
      render(); compile();
    }));
    editor.querySelectorAll("[data-delete-row]").forEach((button) => button.addEventListener("click", () => {
      node.conditionRows.splice(Number(button.dataset.deleteRow), 1);
      render(); compile();
    }));
    editor.querySelectorAll("[data-delete-condition]").forEach((button) => button.addEventListener("click", () => {
      const [rowIndex, conditionIndex] = button.dataset.deleteCondition.split(":").map(Number);
      node.conditionRows[rowIndex].splice(conditionIndex, 1);
      if (!node.conditionRows[rowIndex].length) node.conditionRows.splice(rowIndex, 1);
      render(); compile();
    }));
    editor.querySelectorAll("[data-condition-kind]").forEach((select) => select.addEventListener("change", () => {
      const rowIndex = Number(select.dataset.row);
      const conditionIndex = Number(select.dataset.condition);
      if (select.value === "immediate") node.conditionRows = [];
      else if (select.value === "sun_gte") {
        node.sunThreshold ??= automaticSun;
        node.conditionRows[rowIndex].splice(conditionIndex, 1);
        if (!node.conditionRows[rowIndex].length) node.conditionRows.splice(rowIndex, 1);
      } else node.conditionRows[rowIndex][conditionIndex] = defaultVisualCondition(references, select.value);
      render(); compile();
    }));
    editor.querySelectorAll("[data-condition-field]").forEach((input) => input.addEventListener("change", () => {
      const condition = node.conditionRows[Number(input.dataset.row)][Number(input.dataset.condition)];
      let numericValue = input.dataset.unit === "peas" ? peasToHp(input.value) : Number(input.value);
      if (condition.kind === "node_x_lte" && input.dataset.conditionField === "value") numericValue = Math.min(9, Math.max(0, formatGridPosition(numericValue)));
      condition[input.dataset.conditionField] = ["plantRow", "plantCol", "otherPlantRow", "otherPlantCol", "row", "value"].includes(input.dataset.conditionField) ? numericValue : input.value;
      render(); compile();
    }));
    const sunEnabled = editor.querySelector("[data-sun-enabled]");
    const sunValue = editor.querySelector("[data-sun-value]");
    sunEnabled.addEventListener("change", () => {
      node.sunThreshold = sunEnabled.checked ? Number(sunValue.value) : null;
      render(); compile();
    });
    sunValue.addEventListener("change", () => { node.sunThreshold = Number(sunValue.value); render(); compile(); });
    return editor;
  }

  function createTerminationEditor(node, references) {
    const editor = document.createElement("div");
    editor.className = "condition-editor wide loop-termination";
    const condition = node.terminationCondition ?? { kind: "row_completed", row: node.row };
    const terminationOptions = [{ value: "immediate", label: "当前僵尸死亡后终止" }, ...TRIGGERS.filter((item) => item.value !== "sun_gte")];
    editor.innerHTML = `<div class="condition-editor-head"><strong>循环终止条件</strong><span>当前僵尸死亡后检查；阳光不足也会停止循环</span></div><div class="condition-item"><select data-termination-kind>${terminationOptions.map((item) => `<option value="${item.value}" ${item.value === condition.kind ? "selected" : ""}>${item.label}</option>`).join("")}</select><span data-termination-fields></span></div>`;
    editor.querySelector("[data-termination-fields]").innerHTML = conditionFieldsHtml(condition, references, 0, 0).replaceAll("data-condition-field", "data-termination-field");
    editor.querySelector("[data-termination-kind]").addEventListener("change", (event) => {
      node.terminationCondition = event.target.value === "immediate" ? { kind: "immediate" } : event.target.value === "row_completed" ? { kind: "row_completed", row: node.row } : defaultVisualCondition(references, event.target.value);
      render(); compile();
    });
    editor.querySelectorAll("[data-termination-field]").forEach((input) => input.addEventListener("change", () => {
      const field = input.dataset.terminationField;
      const numericValue = input.dataset.unit === "peas" ? peasToHp(input.value) : Number(input.value);
      node.terminationCondition[field] = ["plantRow", "plantCol", "otherPlantRow", "otherPlantCol", "row", "value"].includes(field) ? numericValue : input.value;
      render(); compile();
    }));
    return editor;
  }

  function conditionFieldsHtml(condition, references, rowIndex, conditionIndex) {
    const data = `data-row="${rowIndex}" data-condition="${conditionIndex}"`;
    if (["node_placed", "node_finished", "node_delay", "node_hp_lte", "node_x_lte", "node_metal_present", "node_metal_removed", "node_pole_landed"].includes(condition.kind)) {
      const candidates = condition.kind === "node_pole_landed" ? references.filter((item) => item.zombieType === "pole") : references;
      const reference = `<select data-condition-field="reference" ${data}>${candidates.map((item) => `<option value="${item.id}" ${item.id === condition.reference ? "selected" : ""}>${nodeReferenceLabel(item)}</option>`).join("")}</select>`;
      const value = condition.kind === "node_delay"
        ? `<input data-condition-field="value" ${data} type="number" min="0" value="${condition.value ?? 100}">`
          : condition.kind === "node_hp_lte"
          ? (() => {
              const zombie = zombieForReference(references, condition.reference);
              const defaultHp = zombie?.hp ?? 100;
              return `<span class="pea-health-input"><input data-condition-field="value" data-unit="peas" ${data} type="number" min="0" max="${hpToPeas(defaultHp)}" step="0.05" value="${hpToPeas(condition.value ?? defaultHp)}"><small>\u8c4c\u8c46\uff08${zombie?.label ?? "\u8be5\u50f5\u5c38"}\u6ee1\u8840${formatPeas(defaultHp)}\uff09</small></span>`;
            })()
          : condition.kind === "node_x_lte"
            ? `<span class="coordinate-input"><span>到达</span><input data-condition-field="value" ${data} type="number" min="0" max="9" step="0.01" value="${formatGridPosition(condition.value ?? 5)}"><span>格</span></span>`
            : "";
      return reference + value;
    }
    if (["plant_stack", "plant_memory_before", "plant_memory_after"].includes(condition.kind)) {
      const first = `<span class="plant-position-pair"><select data-condition-field="plantRow" ${data}>${numberOptions(1, 5, condition.plantRow ?? 1)}</select><select data-condition-field="plantCol" ${data}>${numberOptions(1, 5, condition.plantCol ?? 1)}</select></span>`;
      const relation = `<span class="memory-relation">地址小于</span>`;
      const second = `<span class="plant-position-pair"><select data-condition-field="otherPlantRow" ${data}>${numberOptions(1, 5, condition.otherPlantRow ?? 1)}</select><select data-condition-field="otherPlantCol" ${data}>${numberOptions(1, 5, condition.otherPlantCol ?? 2)}</select></span>`;
      return first + relation + second;
    }
    if (condition.kind === "zombie_stack") {
      const optionList = (selected) => references.map((item) => `<option value="${item.id}" ${item.id === selected ? "selected" : ""}>${nodeReferenceLabel(item)}</option>`).join("");
      return `<select data-condition-field="leftReference" ${data}>${optionList(condition.leftReference)}</select><span class="memory-relation">地址小于</span><select data-condition-field="rightReference" ${data}>${optionList(condition.rightReference)}</select>`;
    }
    if (["plant_dead", "plant_alive", "plant_hp_lte", "plant_ize_sun_remaining_lte", "plant_ize_sun_remaining_gte", "plant_magnet_sucking", "plant_magnet_countdown_lte", "plant_attack_slowest"].includes(condition.kind)) {
      const plant = `<select data-condition-field="plantRow" ${data}>${numberOptions(1, 5, condition.plantRow ?? 1)}</select><select data-condition-field="plantCol" ${data}>${numberOptions(1, 5, condition.plantCol ?? 5)}</select>`;
      return plant + (["plant_hp_lte", "plant_ize_sun_remaining_lte", "plant_ize_sun_remaining_gte", "plant_magnet_countdown_lte"].includes(condition.kind) ? `<input data-condition-field="value" ${data} type="number" min="0" step="25" value="${condition.value ?? visualConditionDefaultValue(condition.kind)}">` : "");
    }
    if (["row_completed", "row_not_completed"].includes(condition.kind)) return `<select data-condition-field="row" ${data}>${numberOptions(1, 5, condition.row ?? 1)}</select>`;
    return "";
  }

  function move(index, delta) {
    const target = index + delta;
    if (target < 0 || target >= state.nodes.length) return;
    [state.nodes[index], state.nodes[target]] = [state.nodes[target], state.nodes[index]];
    render();
    compile();
  }

  function compile() {
    if (!state.nodes.length) return;
    const nodes = {};
    state.nodes.forEach((node, index) => {
      const spawnName = `spawn_${node.id}`;
      const waitName = `wait_${node.id}`;
      const next = state.nodes[index + 1];
      const condition = compileNodeCondition(node);
      const nextName = next ? (compileNodeCondition(next) ? `wait_${next.id}` : `spawn_${next.id}`) : "success";
      if (condition) {
        nodes[waitName] = {
          maxVisits: node.placementDelayCs ? 100000 : 1,
          actions: [{ op: "wait", until: condition, pollCs: activeTimingConfig.conditionPollCs }, ...(node.placementDelayCs ? [{ op: "sleep", cs: node.placementDelayCs }] : [])],
          transition: { type: "branch", condition, then: spawnName, else: node.placementDelayCs ? waitName : "failure" }
        };
      }
      nodes[spawnName] = {
        actions: node.nodeMode === "repair_observe" ? [] : [...(!condition && node.placementDelayCs ? [{ op: "sleep", cs: node.placementDelayCs }] : []), { op: "spawn", zombies: [{ id: `${node.id}_z1`, type: node.zombieType, row: node.row, col: node.col }] }],
        transition: { type: "goto", target: nextName }
      };
    });
    nodes.success = { actions: [], transition: { type: "finish", result: "success" } };
    nodes.failure = { actions: [], transition: { type: "finish", result: "failure", reason: "放置条件超时或节点执行失败" } };
    const first = state.nodes[0];
    const script = { version: 1, entry: compileNodeCondition(first) ? `wait_${first.id}` : `spawn_${first.id}`, meta: { editor: "aize-visual-v1", visualNodes: state.nodes, executionTimeoutCs: state.executionTimeoutCs }, nodes };
    scriptBox.value = JSON.stringify(script, null, 2);
    renderGraph();
  }

  async function pasteCode() {
    try {
      const text = await navigator.clipboard.readText();
      loadScript(JSON.parse(text));
    } catch (error) { toast(`代码粘贴失败：${error.message}`); }
  }

  function loadScript(script) {
    scriptBox.value = JSON.stringify(script, null, 2);
    const hasVisualMetadata = script.meta?.editor === "aize-visual-v1" && Array.isArray(script.meta.visualNodes);
    let translatedNodes = null;
    if (!hasVisualMetadata) {
      try { translatedNodes = translateScriptToVisualNodes(script); }
      catch { translatedNodes = null; }
    }
    if (hasVisualMetadata || translatedNodes) {
      state.nodes = hasVisualMetadata ? structuredClone(script.meta.visualNodes) : translatedNodes;
      state.nodes.forEach((node, index) => {
        delete node.timeoutCs;
        node.col ??= 6;
        node.nodeMode ??= "normal";
        node.emergeCol ??= Math.max(1, node.col - 1);
        node.precisePrevious ??= "";
        node.terminationCondition ??= { kind: "row_completed", row: node.row ?? 1 };
        delete node.minSun;
        node.placementDelayCs ??= 0;
        node.bundleWithPrevious = index > 0 && Boolean(node.bundleWithPrevious);
      });
      state.executionTimeoutCs = script.meta?.executionTimeoutCs ?? activeTimingConfig.executionTimeoutCs;
      document.querySelector("#execution-timeout").value = state.executionTimeoutCs / 100;
      state.sequence = state.nodes.reduce((max, node) => Math.max(max, Number(String(node.id).replace(/\D/g, "")) || 0), 0);
      state.activeNodeId = state.nodes[0]?.id ?? null;
      render();
      compile();
      toast("代码已导入可视化编辑器；无效的节点引用已自动修正");
    } else {
      state.nodes = [];
      render();
      renderGraph();
      toast("代码已导入；缺少可视化元数据，可直接检测和执行");
    }
  }

  async function validateCode() {
    try {
      if (reloadTimingConfig) {
        const previousDefaultTimeoutCs = activeTimingConfig.executionTimeoutCs;
        applyTimingConfig(await reloadTimingConfig());
        if (state.executionTimeoutCs === previousDefaultTimeoutCs) {
          state.executionTimeoutCs = activeTimingConfig.executionTimeoutCs;
          document.querySelector("#execution-timeout").value = state.executionTimeoutCs / 100;
        }
        render();
        compile();
      }
      const result = await api("/api/language/validate", { method: "POST", body: JSON.stringify({ language: scriptBox.value }) });
      document.querySelector("#validation").textContent = `通过 · ${result.nodeCount} 节点`;
      document.querySelector("#validation").className = "badge";
      toast("生成代码语法正确");
      return true;
    } catch (error) {
      document.querySelector("#validation").textContent = "代码有误";
      document.querySelector("#validation").className = "badge error";
      toast(error.message);
      return false;
    }
  }

  function renderGraph() {
    const graph = document.querySelector("#graph");
    graph.replaceChildren();
    state.nodes.forEach((node, index) => {
      const chip = document.createElement("div");
      chip.className = "node";
      const zombie = ZOMBIES.find((item) => item.value === node.zombieType);
      chip.innerHTML = `<strong>${index + 1}. ${zombie?.label ?? node.zombieType}</strong><span>${summarizeNode(node, state.nodes[index - 1]?.id, visualBundledSunThreshold(state.nodes, index))}</span>`;
      chip.addEventListener("click", () => { state.activeNodeId = node.id; render(); });
      graph.append(chip);
    });
  }

  function resetPlan() {
    state.nodes = [];
    state.sequence = 0;
    state.activeNodeId = null;
    state.executionTimeoutCs = activeTimingConfig.executionTimeoutCs;
    document.querySelector("#execution-timeout").value = activeTimingConfig.executionTimeoutCs / 100;
    addNode();
  }

  function options(items, selected) { return items.map((item) => `<option value="${item.value}" ${item.value === selected ? "selected" : ""}>${item.label}${item.cost ? ` · ${item.cost}阳光` : ""}</option>`).join(""); }
  function conditionTypeOptions(selected, references) {
    return TRIGGERS.map((item) => {
      const unavailable = item.value === "zombie_stack" ? references.length < 2 : item.value === "node_pole_landed" ? !references.some((node) => node.zombieType === "pole") : item.value.startsWith("node_") && !references.length;
      const suffix = unavailable ? (item.value === "zombie_stack" ? "（需要两个上方节点）" : "（需要上方节点）") : item.value === "sun_gte" ? "（全局 AND）" : "";
      return `<option value="${item.value}" ${item.value === selected ? "selected" : ""} ${unavailable ? "disabled" : ""}>${item.label}${suffix}</option>`;
    }).join("");
  }
  function numberOptions(start, end, selected) { return Array.from({ length: end - start + 1 }, (_, index) => start + index).map((value) => `<option value="${value}" ${value === selected ? "selected" : ""}>${value}</option>`).join(""); }

  addNode();
  return { getLanguage: () => scriptBox.value, validateCode, loadScript, appendNodes, resetPlan, getGlobalRow: () => state.globalRow, getGlobalPosition: () => ({ row: state.globalRow, col: state.globalCol }) };
}

export function instantiateTemplateNodes(templateNodes, startSequence = 0, targetRow = null) {
  if (targetRow !== null && (!Number.isInteger(targetRow) || targetRow < 1 || targetRow > 5)) throw new Error("Template target row must be between 1 and 5");
  let sequence = startSequence;
  const idMap = new Map();
  const nodes = structuredClone(templateNodes);
  for (const node of nodes) {
    sequence += 1;
    idMap.set(node.id, `n${sequence}`);
  }
  const remapCondition = (condition) => {
    if (condition?.reference && idMap.has(condition.reference)) condition.reference = idMap.get(condition.reference);
    if (condition?.leftReference && idMap.has(condition.leftReference)) condition.leftReference = idMap.get(condition.leftReference);
    if (condition?.rightReference && idMap.has(condition.rightReference)) condition.rightReference = idMap.get(condition.rightReference);
  };
  for (const node of nodes) {
    const oldId = node.id;
    node.id = idMap.get(oldId);
    if (node.precisePrevious && idMap.has(node.precisePrevious)) node.precisePrevious = idMap.get(node.precisePrevious);
    if (node.bundleTarget && idMap.has(node.bundleTarget)) node.bundleTarget = idMap.get(node.bundleTarget);
    for (const row of node.conditionRows ?? []) for (const condition of row) remapCondition(condition);
    remapCondition(node.terminationCondition);
    if (targetRow !== null) remapTemplateNodeRow(node, targetRow);
  }
  return { nodes, sequence };
}

function loadTemplates(storageKey) {
  try {
    const templates = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
    return Array.isArray(templates) ? templates.filter((item) => item?.id && item?.name && Array.isArray(item.nodes)).map((item) => ({ ...item, variableRow: item.variableRow === true })) : [];
  } catch {
    return [];
  }
}

function remapTemplateNodeRow(node, targetRow) {
  node.row = targetRow;
  const remapCondition = (condition) => {
    if (!condition || typeof condition !== "object") return;
    if ("plantRow" in condition) condition.plantRow = targetRow;
    if ("otherPlantRow" in condition) condition.otherPlantRow = targetRow;
    if (condition.kind === "row_completed" && "row" in condition) condition.row = targetRow;
  };
  for (const conditionRow of node.conditionRows ?? []) for (const condition of conditionRow) remapCondition(condition);
  remapCondition(node.terminationCondition);
}

export function templateNameExists(templates, name, excludedId = null) {
  const normalized = String(name).trim().toLocaleLowerCase();
  return templates.some((template) => template.id !== excludedId && String(template.name).trim().toLocaleLowerCase() === normalized);
}

function persistTemplates(storageKey, templates) {
  localStorage.setItem(storageKey, JSON.stringify(templates));
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
}

export function normalizeReferences(nodes) {
  const referenceTriggers = new Set(["node_placed", "node_finished", "node_delay", "node_hp_lte", "node_x_lte", "node_metal_present", "node_metal_removed", "node_pole_landed"]);
  nodes.forEach((node, index) => {
    const previous = nodes.slice(0, index).filter((item) => item.nodeMode !== "repair_observe");
    const bundleCandidates = previous.filter((item) => item.nodeMode !== "loop");
    if (!node.bundleTarget && node.bundleWithPrevious) node.bundleTarget = bundleCandidates.at(-1)?.id ?? "";
    if (["precise_digger", "loop", "repair_observe"].includes(node.nodeMode) || !bundleCandidates.some((item) => item.id === node.bundleTarget)) node.bundleTarget = "";
    node.bundleWithPrevious = Boolean(node.bundleTarget);
    if (node.nodeMode === "precise_digger") {
      const candidates = metalNodeCandidates(nodes, index);
      if (!candidates.some((item) => item.id === node.precisePrevious)) node.precisePrevious = candidates.at(-1)?.id ?? "";
    }
    const normalizeCondition = (condition) => {
      if (condition.kind === "plant_memory_before") return { ...condition, kind: "plant_stack" };
      if (condition.kind === "plant_memory_after") return { kind: "plant_stack", plantRow: condition.otherPlantRow, plantCol: condition.otherPlantCol, otherPlantRow: condition.plantRow, otherPlantCol: condition.plantCol };
      if (condition.kind === "zombie_stack") {
        if (previous.length < 2) return null;
        const leftReference = previous.some((item) => item.id === condition.leftReference) ? condition.leftReference : previous.at(-2).id;
        let rightReference = previous.some((item) => item.id === condition.rightReference) ? condition.rightReference : previous.at(-1).id;
        if (rightReference === leftReference) rightReference = previous.findLast((item) => item.id !== leftReference)?.id ?? previous.at(-1).id;
        return { ...condition, leftReference, rightReference };
      }
      if (!referenceTriggers.has(condition.kind)) return condition;
      if (condition.kind === "node_pole_landed") {
        const poles = previous.filter((item) => item.zombieType === "pole");
        if (poles.some((item) => item.id === condition.reference)) return condition;
        return poles.length ? { ...condition, reference: poles.at(-1).id } : null;
      }
      if (previous.some((item) => item.id === condition.reference)) return condition;
      if (!previous.length) return null;
      return { ...condition, reference: previous.at(-1).id };
    };
    if (Array.isArray(node.conditionRows)) {
      node.conditionRows = node.conditionRows
        .map((row) => row.map(normalizeCondition).filter(Boolean))
        .filter((row) => row.length);
    }
    if (node.terminationCondition) node.terminationCondition = normalizeCondition(node.terminationCondition) ?? { kind: "immediate" };
    if (!referenceTriggers.has(node.trigger)) return;
    const normalized = normalizeCondition({
      kind: node.trigger,
      reference: node.reference,
      plantRow: node.plantRow,
      plantCol: node.plantCol,
      value: node.value
    });
    if (!normalized) {
      node.trigger = "immediate";
      node.reference = "";
    } else {
      node.reference = normalized.reference;
    }
  });
  return nodes;
}

export function defaultVisualCondition(references, kind = null) {
  const selectedKind = kind ?? (references.length ? "node_finished" : "plant_alive");
  if (["node_placed", "node_finished", "node_delay", "node_hp_lte", "node_x_lte", "node_metal_present", "node_metal_removed", "node_pole_landed"].includes(selectedKind)) {
    const reference = selectedKind === "node_pole_landed" ? references.filter((item) => item.zombieType === "pole").at(-1) : references.at(-1);
    const value = selectedKind === "node_delay" ? 100 : selectedKind === "node_hp_lte" ? zombieForReference(references, reference?.id)?.hp ?? 100 : selectedKind === "node_x_lte" ? 5 : null;
    return { kind: selectedKind, reference: reference?.id ?? "", ...(value === null ? {} : { value }) };
  }
  if (["row_completed", "row_not_completed"].includes(selectedKind)) return { kind: selectedKind, row: 1 };
  if (["plant_stack", "plant_memory_before", "plant_memory_after"].includes(selectedKind)) return { kind: selectedKind, plantRow: 1, plantCol: 1, otherPlantRow: 1, otherPlantCol: 2 };
  if (selectedKind === "zombie_stack") return { kind: selectedKind, leftReference: references.at(-2)?.id ?? "", rightReference: references.at(-1)?.id ?? "" };
  return { kind: selectedKind, plantRow: 1, plantCol: 5, ...(["plant_hp_lte", "plant_ize_sun_remaining_lte", "plant_ize_sun_remaining_gte", "plant_magnet_countdown_lte"].includes(selectedKind) ? { value: visualConditionDefaultValue(selectedKind) } : {}) };
}

export function visualConditionDefaultValue(kind) {
  return kind === "plant_magnet_countdown_lte" ? activeTimingConfig.magnetCountdownDefaultCs : 100;
}

export function hpToPeas(hp) {
  return Number(hp ?? 0) / 20;
}

export function peasToHp(peas) {
  return Math.round(Number(peas ?? 0) * 20);
}

function formatPeas(hp) {
  return Number(hpToPeas(hp).toFixed(2));
}

export function formatGridPosition(grid) {
  return Number(Math.min(9, Math.max(0, Number(grid ?? 0))).toFixed(2));
}

export function pixelToGridPosition(pixel) {
  return formatGridPosition(Number(pixel) / 80);
}

function zombieForReference(references, reference) {
  const zombieType = references.find((item) => item.id === reference)?.zombieType;
  return ZOMBIES.find((item) => item.value === zombieType);
}

export function nodeReferenceLabel(node) {
  const zombie = ZOMBIES.find((item) => item.value === node.zombieType)?.label ?? node.zombieType;
  return `${node.id} · ${zombie} · ${node.row}-${node.col}`;
}

export function migrateConditionModel(node, index = 0) {
  node.nodeMode ??= "normal";
  if (node.nodeMode === "precise_digger") {
    node.zombieType = "digger";
    node.col = Math.min(9, Math.max(6, Number(node.col ?? 6)));
    node.emergeCol = Math.min(node.col - 1, Math.max(1, Number(node.emergeCol ?? 1)));
    node.precisePrevious ??= "";
    node.conditionRows = [];
    node.bundleWithPrevious = false;
    node.bundleTarget = "";
  }
  if (node.nodeMode === "loop") {
    node.terminationCondition ??= { kind: "row_completed", row: Number(node.row ?? 1) };
    node.bundleWithPrevious = false;
    node.bundleTarget = "";
  }
  if (node.nodeMode === "repair_observe") {
    node.purpose ??= { kind: "row_completed", row: Number(node.row ?? 1) };
    node.allowedZombieTypes ??= ZOMBIES.map((zombie) => zombie.value);
    node.bundleWithPrevious = false;
    node.bundleTarget = "";
    node.sunThreshold = null;
    node.placementDelayCs = 0;
  }
  if (!Array.isArray(node.conditionRows)) {
    if (node.trigger === "sun_gte") {
      node.conditionRows = [];
      node.sunThreshold = Number(node.value ?? 0);
    } else if (!node.trigger || node.trigger === "immediate") {
      node.conditionRows = [];
    } else {
      node.conditionRows = [[{
        kind: node.trigger,
        reference: node.reference,
        plantRow: node.plantRow,
        plantCol: node.plantCol,
        value: node.value
      }]];
    }
  }
  node.sunThreshold = node.sunThreshold === undefined ? null : node.sunThreshold;
  for (const row of node.conditionRows) {
    for (const condition of row) {
      if (condition.kind === "node_x_lte" && Number(condition.value) > 9) condition.value = pixelToGridPosition(condition.value);
    }
  }
  node.placementDelayCs ??= 0;
  node.bundleTarget ??= "";
  node.bundleWithPrevious = index > 0 && (Boolean(node.bundleTarget) || Boolean(node.bundleWithPrevious));
  delete node.trigger;
  delete node.reference;
  delete node.plantRow;
  delete node.plantCol;
  delete node.value;
  return node;
}

export function compileVisualCondition(condition) {
  const zombieId = condition.reference ? `${condition.reference}_z1` : "";
  const map = {
    node_placed: { kind: "zombie.spawned", id: zombieId },
    node_finished: { kind: "zombie.dead", id: zombieId },
    node_delay: { kind: "zombie.spawn.elapsed.gte", id: zombieId, value: Number(condition.value ?? 0) },
    node_hp_lte: { kind: "zombie.hp.lte", id: zombieId, value: Number(condition.value ?? 0) },
    node_x_lte: { kind: "zombie.grid.lte", id: zombieId, value: Number(condition.value ?? 5) },
    node_metal_present: { kind: "zombie.metal.present", id: zombieId },
    node_metal_removed: { kind: "zombie.metal.removed", id: zombieId },
    node_pole_landed: { kind: "zombie.pole.landed", id: zombieId },
    plant_dead: { kind: "plant.dead", row: Number(condition.plantRow), col: Number(condition.plantCol) },
    plant_alive: { kind: "plant.alive", row: Number(condition.plantRow), col: Number(condition.plantCol) },
    plant_hp_lte: { kind: "plant.hp.lte", row: Number(condition.plantRow), col: Number(condition.plantCol), value: Number(condition.value ?? 0) },
    plant_ize_sun_remaining_lte: { kind: "plant.ize.sun.remaining.lte", row: Number(condition.plantRow), col: Number(condition.plantCol), value: Number(condition.value ?? 0) },
    plant_ize_sun_remaining_gte: { kind: "plant.ize.sun.remaining.gte", row: Number(condition.plantRow), col: Number(condition.plantCol), value: Number(condition.value ?? 0) },
    plant_magnet_sucking: { kind: "plant.magnet.sucking", row: Number(condition.plantRow), col: Number(condition.plantCol) },
    plant_magnet_countdown_lte: { kind: "plant.magnet.countdown.lte", row: Number(condition.plantRow), col: Number(condition.plantCol), value: Number(condition.value ?? 0) },
    plant_attack_slowest: { kind: "plant.attack.slowest", row: Number(condition.plantRow), col: Number(condition.plantCol) },
    plant_stack: { kind: "plant.memory.before", row: Number(condition.plantRow), col: Number(condition.plantCol), otherRow: Number(condition.otherPlantRow), otherCol: Number(condition.otherPlantCol) },
    zombie_stack: { kind: "zombie.memory.before", id: `${condition.leftReference}_z1`, otherId: `${condition.rightReference}_z1` },
    plant_memory_before: { kind: "plant.memory.before", row: Number(condition.plantRow), col: Number(condition.plantCol), otherRow: Number(condition.otherPlantRow), otherCol: Number(condition.otherPlantCol) },
    plant_memory_after: { kind: "plant.memory.after", row: Number(condition.plantRow), col: Number(condition.plantCol), otherRow: Number(condition.otherPlantRow), otherCol: Number(condition.otherPlantCol) },
    row_completed: { kind: "row.completed", row: Number(condition.row) },
    row_not_completed: { kind: "row.not_completed", row: Number(condition.row) }
  };
  return map[condition.kind] ?? null;
}

export function compileNodeCondition(node) {
  if (node.nodeMode === "precise_digger") {
    return {
      kind: "all",
      conditions: [
        { kind: "zombie.metal.removed", id: `${node.precisePrevious}_z1` },
        { kind: "plant.magnet.any.countdown.lte", value: preciseDiggerCountdownCs(node.col, node.emergeCol) },
        { kind: "sun.gte", value: effectiveSunThreshold(node) }
      ]
    };
  }
  const rows = (node.conditionRows ?? []).map((row) => row.map(compileVisualCondition).filter(Boolean)).filter((row) => row.length);
  const rowConditions = rows.map((row) => row.length === 1 ? row[0] : { kind: "all", conditions: row });
  let condition = rowConditions.length === 0 ? null : rowConditions.length === 1 ? rowConditions[0] : { kind: "any", conditions: rowConditions };
  if (node.nodeMode === "repair_observe") return condition;
  const sun = { kind: "sun.gte", value: effectiveSunThreshold(node) };
  condition = condition ? { kind: "all", conditions: [condition, sun] } : sun;
  return condition;
}

export function visualAutomaticSunThreshold(node) {
  if (node.nodeMode === "repair_observe") return 0;
  return ZOMBIES.find((item) => item.value === node.zombieType)?.cost ?? 0;
}

export function visualBundledSunThreshold(nodes, index) {
  const rootId = visualBundleRootId(nodes, index);
  return nodes.reduce((total, node, nodeIndex) => visualBundleRootId(nodes, nodeIndex) === rootId ? total + visualAutomaticSunThreshold(node) : total, 0);
}

function visualBundleRootId(nodes, index) {
  let node = nodes[index];
  const visited = new Set();
  while (node?.bundleTarget && !visited.has(node.id)) {
    visited.add(node.id);
    node = nodes.find((item) => item.id === node.bundleTarget);
  }
  return node?.id ?? nodes[index]?.id;
}

export function effectiveSunThreshold(node) {
  return node.sunThreshold === null || node.sunThreshold === undefined ? visualAutomaticSunThreshold(node) : Number(node.sunThreshold);
}

export function summarizeNode(node, bundleRootId, automaticSunOverride = null) {
  const zombie = ZOMBIES.find((item) => item.value === node.zombieType)?.label ?? node.zombieType;
  if (node.nodeMode === "repair_observe") return `监控${node.row}路 · ${node.purpose?.kind === "sunflower_cleanup" ? "吃掉遗漏向日葵" : "帮助本行过关"} · 记录用户手动补僵尸`;
  if (node.nodeMode === "precise_digger") {
    const sunThreshold = node.sunThreshold === null || node.sunThreshold === undefined ? effectiveSunThreshold(node) : Number(node.sunThreshold);
    const delay = node.placementDelayCs ? ` · 接矿延迟${node.placementDelayCs}cs` : "";
    return `${zombie} · ${node.row}-${node.col} · 接矿到${node.emergeCol}列 · ${node.precisePrevious || "未选择"}失铁 且 磁力≤${preciseDiggerCountdownCs(node.col, node.emergeCol)}cs 且 阳光≥${sunThreshold}${delay}`;
  }
  const migrated = Array.isArray(node.conditionRows) ? node : migrateConditionModel({ ...node });
  const leaf = (condition) => ({
    node_placed: `${condition.reference}\u5df2\u653e\u7f6e`,
    node_finished: `${condition.reference}\u6b7b`,
    node_delay: `${condition.reference}\u653e\u7f6e\u540e${condition.value}cs`,
    node_hp_lte: `${condition.reference}\u8840\u91cf\u2264${formatPeas(condition.value)}\u8c4c\u8c46`,
    node_x_lte: `${condition.reference}到达${formatGridPosition(condition.value)}格`,
    node_metal_present: `${condition.reference}\u4ecd\u6709\u94c1\u5668`,
    node_metal_removed: `${condition.reference}\u94c1\u5668\u5df2\u88ab\u5438\u8d70`,
    node_pole_landed: `${condition.reference}\u6491\u6746\u5df2\u843d\u5730`,
    plant_dead: `${condition.plantRow}-${condition.plantCol}\u690d\u7269\u6b7b`,
    plant_alive: `${condition.plantRow}-${condition.plantCol}\u690d\u7269\u5b58\u6d3b`,
    plant_hp_lte: `${condition.plantRow}-${condition.plantCol}\u690d\u7269\u8840\u91cf\u2264${condition.value}`,
    plant_ize_sun_remaining_lte: `${condition.plantRow}-${condition.plantCol}\u5411\u65e5\u8475\u5269\u4f59\u9633\u5149\u2264${condition.value}`,
    plant_ize_sun_remaining_gte: `${condition.plantRow}-${condition.plantCol}\u5411\u65e5\u8475\u5269\u4f59\u9633\u5149\u2265${condition.value}`,
    plant_magnet_sucking: `${condition.plantRow}-${condition.plantCol}\u78c1\u529b\u83c7\u6b63\u5728\u5438\u94c1`,
    plant_magnet_countdown_lte: `${condition.plantRow}-${condition.plantCol}\u78c1\u529b\u83c7\u5269\u4f59\u2264${condition.value}cs`,
    plant_attack_slowest: `${condition.plantRow}-${condition.plantCol}攻击前摇最慢`,
    plant_stack: `${condition.plantRow}-${condition.plantCol}植物栈位<${condition.otherPlantRow}-${condition.otherPlantCol}`,
    zombie_stack: `${condition.leftReference}僵尸栈位<${condition.rightReference}`,
    plant_memory_before: `${condition.plantRow}-${condition.plantCol}地址低于${condition.otherPlantRow}-${condition.otherPlantCol}`,
    plant_memory_after: `${condition.plantRow}-${condition.plantCol}地址高于${condition.otherPlantRow}-${condition.otherPlantCol}`,
    row_completed: `${condition.row}路已通过`,
    row_not_completed: `${condition.row}路未通过`
  })[condition.kind] ?? condition.kind;
  const rows = migrated.conditionRows.map((row) => row.map(leaf).join(" \u4e14 "));
  let expression = rows.length ? rows.map((row) => rows.length > 1 ? `(${row})` : row).join(" \u6216 ") : "\u7acb\u5373\u653e\u7f6e";
  const sunThreshold = migrated.sunThreshold === null ? automaticSunOverride ?? effectiveSunThreshold(migrated) : effectiveSunThreshold(migrated);
  expression = `${expression} \u4e14 \u9633\u5149\u2265${sunThreshold}${migrated.sunThreshold === null ? "(\u81ea\u52a8)" : ""}`;
  const condition = node.bundleTarget ? `${bundleRootId ?? "\u4e0a\u8282\u70b9"}\u6346\u7ed1` : expression;
  const delay = node.placementDelayCs ? ` \u00b7 ${node.bundleTarget ? "捆绑延迟" : "延迟"}${node.placementDelayCs}cs` : "";
  const loop = node.nodeMode === "loop" ? ` · 循环至${summarizeVisualCondition(node.terminationCondition)}` : "";
  return `${zombie} \u00b7 ${node.row}-${node.col} \u00b7 ${condition}${delay}${loop}`;
}

function summarizeVisualCondition(condition) {
  if (!condition || condition.kind === "immediate") return "当前僵尸死亡";
  if (condition.kind === "row_completed") return `${condition.row}路通过`;
  if (condition.kind === "row_not_completed") return `${condition.row}路未通过`;
  if (condition.reference) return `${condition.reference}:${condition.kind}`;
  if (condition.leftReference) return `${condition.leftReference}<${condition.rightReference}:${condition.kind}`;
  if (condition.plantRow) return `${condition.plantRow}-${condition.plantCol}:${condition.kind}`;
  return condition.kind;
}

export function translateScriptToVisualNodes(script) {
  if (!script?.nodes || !script.nodes[script.entry]) throw new Error("Script entry is unavailable");
  const visualNodes = [];
  const zombieNodeIds = new Map();
  const usedNodeIds = new Set();
  const visited = new Set();
  let current = script.entry;
  let pendingCondition = null;
  let pendingDelayCs = 0;

  while (current && !visited.has(current)) {
    visited.add(current);
    const graphNode = script.nodes[current];
    if (!graphNode) throw new Error(`Unknown script node: ${current}`);

    for (const action of graphNode.actions ?? []) {
      if (action.op === "wait") pendingCondition = action.until;
      else if (action.op === "sleep") pendingDelayCs += action.cs;
      else if (action.op === "mark") continue;
      else if (action.op === "spawn") {
        const placementDelayCs = pendingDelayCs + (action.delayCs ?? 0);
        action.zombies.forEach((zombie, index) => {
          const id = uniqueVisualNodeId(zombie.id, usedNodeIds, visualNodes.length + 1);
          const zombieType = canonicalZombieType(zombie.type);
          const preciseFields = index === 0 && zombieType === "digger" && pendingCondition ? preciseDiggerFieldsFromCondition(pendingCondition, zombieNodeIds, zombie.col ?? 6) : null;
          const conditionFields = index === 0 && pendingCondition && !preciseFields ? visualFieldsFromCondition(pendingCondition, zombieNodeIds) : { conditionRows: [], sunThreshold: null };
          const visualNode = {
            id,
            nodeMode: preciseFields ? "precise_digger" : "normal",
            zombieType,
            row: zombie.row,
            col: zombie.col ?? (zombieType === "bungee" ? 5 : 6),
            conditionRows: index === 0 ? structuredClone(conditionFields.conditionRows) : [],
            sunThreshold: index === 0 ? conditionFields.sunThreshold : null,
            placementDelayCs: index === 0 ? placementDelayCs : 0,
            bundleTarget: index > 0 ? visualNodes.at(-1)?.id ?? "" : "",
            bundleWithPrevious: index > 0
          };
          if (preciseFields) Object.assign(visualNode, preciseFields);
          visualNodes.push(visualNode);
          zombieNodeIds.set(zombie.id, id);
        });
        pendingCondition = null;
        pendingDelayCs = 0;
      } else throw new Error(`Unsupported visual action: ${action.op}`);
    }

    const transition = graphNode.transition;
    if (!transition || transition.type === "finish") break;
    if (transition.type === "goto") current = transition.target;
    else if (transition.type === "branch") {
      pendingCondition ??= transition.condition;
      if (!pathContainsSpawn(script, transition.then, new Set(), 24)) throw new Error("Branch success path has no spawn action");
      current = transition.then;
    } else throw new Error(`Unsupported visual transition: ${transition.type}`);
  }

  if (!visualNodes.length) throw new Error("Script contains no translatable spawn actions");
  normalizeReferences(visualNodes);
  return visualNodes;
}

function visualFieldsFromCondition(condition, zombieNodeIds) {
  const parsed = visualExpressionFromCondition(condition, zombieNodeIds, true);
  return { conditionRows: parsed.rows, sunThreshold: parsed.sunThreshold };
}

function visualExpressionFromCondition(condition, zombieNodeIds, allowSun) {
  if (condition.kind === "sun.gte") {
    if (!allowSun) throw new Error("Unsupported visual condition: sun.gte inside OR");
    return { rows: [], sunThreshold: Number(condition.value) };
  }
  if (condition.kind === "any") {
    const children = condition.conditions.map((item) => visualExpressionFromCondition(item, zombieNodeIds, false));
    return { rows: children.flatMap((item) => item.rows), sunThreshold: null };
  }
  if (condition.kind === "all") {
    let rows = [[]];
    let sunThreshold = null;
    for (const child of condition.conditions) {
      const parsed = visualExpressionFromCondition(child, zombieNodeIds, allowSun);
      if (parsed.sunThreshold !== null) sunThreshold = Math.max(sunThreshold ?? 0, parsed.sunThreshold);
      if (parsed.rows.length) rows = rows.flatMap((left) => parsed.rows.map((right) => [...left, ...right]));
    }
    return { rows: rows.filter((row) => row.length), sunThreshold };
  }
  return { rows: [[visualLeafFromCondition(condition, zombieNodeIds)]], sunThreshold: null };
}

function visualLeafFromCondition(condition, zombieNodeIds) {
  if (condition.kind === "zombie.spawned") return { kind: "node_placed", reference: referencedVisualNode(condition.id, zombieNodeIds) };
  if (condition.kind === "zombie.dead") return { kind: "node_finished", reference: referencedVisualNode(condition.id, zombieNodeIds) };
  if (condition.kind === "zombie.spawn.elapsed.gte") return { kind: "node_delay", reference: referencedVisualNode(condition.id, zombieNodeIds), value: condition.value };
  if (condition.kind === "zombie.hp.lte") return { kind: "node_hp_lte", reference: referencedVisualNode(condition.id, zombieNodeIds), value: condition.value };
  if (condition.kind === "zombie.grid.lte") return { kind: "node_x_lte", reference: referencedVisualNode(condition.id, zombieNodeIds), value: condition.value };
  if (condition.kind === "zombie.x.lte") return { kind: "node_x_lte", reference: referencedVisualNode(condition.id, zombieNodeIds), value: pixelToGridPosition(condition.value) };
  if (condition.kind === "zombie.metal.present") return { kind: "node_metal_present", reference: referencedVisualNode(condition.id, zombieNodeIds) };
  if (condition.kind === "zombie.metal.removed") return { kind: "node_metal_removed", reference: referencedVisualNode(condition.id, zombieNodeIds) };
  if (condition.kind === "zombie.pole.landed") return { kind: "node_pole_landed", reference: referencedVisualNode(condition.id, zombieNodeIds) };
  if (condition.kind === "plant.dead") return { kind: "plant_dead", plantRow: condition.row, plantCol: condition.col };
  if (condition.kind === "plant.alive") return { kind: "plant_alive", plantRow: condition.row, plantCol: condition.col };
  if (condition.kind === "plant.hp.lte") return { kind: "plant_hp_lte", plantRow: condition.row, plantCol: condition.col, value: condition.value };
  if (condition.kind === "plant.ize.sun.remaining.lte") return { kind: "plant_ize_sun_remaining_lte", plantRow: condition.row, plantCol: condition.col, value: condition.value };
  if (condition.kind === "plant.ize.sun.remaining.gte") return { kind: "plant_ize_sun_remaining_gte", plantRow: condition.row, plantCol: condition.col, value: condition.value };
  if (condition.kind === "plant.magnet.sucking") return { kind: "plant_magnet_sucking", plantRow: condition.row, plantCol: condition.col };
  if (condition.kind === "plant.magnet.countdown.lte") return { kind: "plant_magnet_countdown_lte", plantRow: condition.row, plantCol: condition.col, value: condition.value };
  if (condition.kind === "plant.attack.slowest") return { kind: "plant_attack_slowest", plantRow: condition.row, plantCol: condition.col };
  if (condition.kind === "plant.memory.before") return { kind: "plant_stack", plantRow: condition.row, plantCol: condition.col, otherPlantRow: condition.otherRow, otherPlantCol: condition.otherCol };
  if (condition.kind === "plant.memory.after") return { kind: "plant_stack", plantRow: condition.otherRow, plantCol: condition.otherCol, otherPlantRow: condition.row, otherPlantCol: condition.col };
  if (condition.kind === "zombie.memory.before") return { kind: "zombie_stack", leftReference: referencedVisualNode(condition.id, zombieNodeIds), rightReference: referencedVisualNode(condition.otherId, zombieNodeIds) };
  if (condition.kind === "row.completed") return { kind: "row_completed", row: condition.row };
  if (condition.kind === "row.not_completed") return { kind: "row_not_completed", row: condition.row };
  throw new Error(`Unsupported visual condition: ${condition.kind}`);
}

function preciseDiggerFieldsFromCondition(condition, zombieNodeIds, placementCol) {
  const children = condition.kind === "all" ? condition.conditions : [condition];
  if (children.some((item) => item.kind === "all" || item.kind === "any" || item.kind === "not")) return null;
  const removed = children.find((item) => item.kind === "zombie.metal.removed");
  const countdown = children.find((item) => item.kind === "plant.magnet.any.countdown.lte");
  const sun = children.find((item) => item.kind === "sun.gte");
  if (!removed || !countdown || children.some((item) => !["zombie.metal.removed", "plant.magnet.any.countdown.lte", "sun.gte"].includes(item.kind))) return null;
  const precisePrevious = referencedVisualNode(removed.id, zombieNodeIds);
  const emergeCol = Array.from({ length: Number(placementCol) - 1 }, (_, index) => index + 1).find((col) => preciseDiggerCountdownCs(placementCol, col) === Number(countdown.value));
  if (!emergeCol) return null;
  return { precisePrevious, emergeCol, sunThreshold: sun ? Number(sun.value) : null };
}

export function preciseDiggerCountdownCs(placementCol, emergeCol) {
  const value = activeTimingConfig.preciseDiggerTimingCs?.[String(placementCol)]?.[String(emergeCol)];
  return Number.isInteger(value) && value > 0 ? value : 0;
}

function applyTimingConfig(config) {
  const merged = { ...DEFAULT_TIMING_CONFIG, ...config };
  for (const [key, value] of Object.entries(merged)) {
    if (key === "preciseDiggerTimingCs") continue;
    if (!Number.isInteger(value) || value < 0) throw new Error(`时序配置 ${key} 必须是非负整数`);
  }
  if (!merged.preciseDiggerTimingCs || typeof merged.preciseDiggerTimingCs !== "object" || Array.isArray(merged.preciseDiggerTimingCs)) throw new Error("时序配置 preciseDiggerTimingCs 必须是完整表格");
  for (let placementCol = 6; placementCol <= 9; placementCol += 1) {
    for (let emergeCol = 1; emergeCol <= 5; emergeCol += 1) {
      const value = merged.preciseDiggerTimingCs[String(placementCol)]?.[String(emergeCol)];
      if (!Number.isInteger(value) || value < 1) throw new Error(`接矿时序 ${placementCol}-${emergeCol} 必须是正整数`);
    }
  }
  if (merged.executionTimeoutCs < 1 || merged.conditionPollCs < 1) throw new Error("超时和轮询配置必须大于0");
  activeTimingConfig = merged;
}

export function metalNodeCandidates(nodes, index) {
  const metalTypes = new Set(["bucket", "football", "ladder", "digger"]);
  return nodes.slice(0, index).filter((node) => metalTypes.has(canonicalZombieType(node.zombieType)));
}


function referencedVisualNode(zombieId, zombieNodeIds) {
  const nodeId = zombieNodeIds.get(zombieId);
  if (!nodeId) throw new Error(`Condition references a zombie outside the visual sequence: ${zombieId}`);
  return nodeId;
}

function canonicalZombieType(type) {
  const aliases = {
    xg: "imp", conehead: "cone", lz: "cone", pole_vaulting: "pole", cg: "pole",
    buckethead: "bucket", tt: "bucket", bj: "bungee", xt: "bungee", kg: "digger",
    tz: "ladder", ft: "ladder", gl: "football", dancing: "dancer", ww: "dancer", mj: "dancer"
  };
  const canonical = aliases[type] ?? type;
  if (!ZOMBIES.some((item) => item.value === canonical)) throw new Error(`Unsupported visual zombie type: ${type}`);
  return canonical;
}

function uniqueVisualNodeId(zombieId, usedNodeIds, fallbackIndex) {
  let base = String(zombieId ?? `n${fallbackIndex}`).replace(/_z\d+$/i, "").replace(/[^A-Za-z0-9_-]/g, "_");
  if (!/^[A-Za-z_]/.test(base)) base = `n_${base}`;
  if (!base) base = `n${fallbackIndex}`;
  let candidate = base;
  let suffix = 2;
  while (usedNodeIds.has(candidate)) candidate = `${base}_${suffix++}`;
  usedNodeIds.add(candidate);
  return candidate;
}

function pathContainsSpawn(script, nodeName, visited, remaining) {
  if (!nodeName || remaining <= 0 || visited.has(nodeName)) return false;
  visited.add(nodeName);
  const node = script.nodes[nodeName];
  if (!node) return false;
  if ((node.actions ?? []).some((action) => action.op === "spawn")) return true;
  const transition = node.transition;
  if (!transition || transition.type === "finish") return false;
  if (transition.type === "goto") return pathContainsSpawn(script, transition.target, visited, remaining - 1);
  if (transition.type === "branch") return pathContainsSpawn(script, transition.then, visited, remaining - 1) || pathContainsSpawn(script, transition.else, visited, remaining - 1);
  return false;
}
