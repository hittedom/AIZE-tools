import { ZOMBIES } from "./plant-data.js?v=20260810-1";
import { instantiateTemplateNodes, summarizeNode, translateScriptToVisualNodes } from "./visual-editor.js?v=20260810-2";

export function createSingleLaneQueryUi({ api, toast, formationUi, visualEditor }) {
  const dialog = ensureSingleLaneDialog();
  const source = dialog.querySelector("[data-single-lane-source]");
  const solutionSelect = dialog.querySelector("[data-single-lane-solution]");
  const graph = dialog.querySelector("[data-single-lane-graph]");
  const list = dialog.querySelector("[data-single-lane-nodes]");
  const empty = dialog.querySelector("[data-single-lane-empty]");
  const insertButton = dialog.querySelector("[data-single-lane-insert]");
  const state = { row: 1, solutions: [], nodes: [] };

  dialog.querySelector("[data-single-lane-close]").addEventListener("click", () => dialog.close());
  dialog.querySelector("[data-single-lane-add]").addEventListener("click", addNode);
  solutionSelect.addEventListener("change", () => loadSolution(solutionSelect.value));
  list.addEventListener("change", changeNode);
  list.addEventListener("click", clickNodeAction);
  insertButton.addEventListener("click", insertNodes);

  async function open(row) {
    state.row = Number(row);
    state.solutions = [];
    state.nodes = [];
    source.textContent = `&#27491;&#22312;&#26597;&#35810;&#31532;${state.row}&#34892;...`;
    source.innerHTML = source.textContent;
    solutionSelect.innerHTML = "<option>&#26597;&#35810;&#20013;...</option>";
    solutionSelect.disabled = true;
    insertButton.disabled = true;
    renderNodes();
    if (!dialog.open) dialog.showModal();
    try {
      const result = await api("/api/solutions/single-lane/query", {
        method: "POST",
        body: JSON.stringify({ formationText: formationUi.getFormationText(), row: state.row })
      });
      state.solutions = result.solutions ?? [];
      source.textContent = `${sourceLabel(result.source)} ? ${state.row}\u8def ? ${result.plantRow.join(" ")}`;
      solutionSelect.innerHTML = state.solutions.length
        ? state.solutions.map((solution) => `<option value="${escapeHtml(solution.id)}">${escapeHtml(solutionLabel(solution))}</option>`).join("")
        : "<option value=\"\">&#26410;&#25214;&#21040;&#21487;&#29992;&#21333;&#30772;</option>";
      solutionSelect.disabled = state.solutions.length < 2;
      if (state.solutions.length) loadSolution(state.solutions[0].id);
      else renderNodes();
    } catch (error) {
      source.textContent = `\u67e5\u8be2\u5931\u8d25\uff1a${error.message}`;
      solutionSelect.innerHTML = "<option value=\"\">&#26597;&#35810;&#22833;&#36133;</option>";
      renderNodes();
    }
  }

  function loadSolution(solutionId) {
    const solution = state.solutions.find((item) => item.id === solutionId);
    state.nodes = solution ? singleLaneDraftNodes(solution.language, state.row) : [];
    renderNodes();
  }

  function renderNodes() {
    empty.hidden = state.nodes.length > 0;
    insertButton.disabled = state.nodes.length === 0;
    graph.innerHTML = state.nodes.length
      ? state.nodes.map((node, index) => `<span>${index + 1}. ${escapeHtml(zombieLabel(node.zombieType))} ${node.row}-${node.col}</span>`).join("<b>\u2192</b>")
      : "";
    list.innerHTML = state.nodes.map((node, index) => nodeEditor(node, index)).join("");
  }

  function nodeEditor(node, index) {
    const previous = index ? state.nodes[index - 1].id : null;
    const automaticCondition = previous && node.conditionRows?.length === 1 && node.conditionRows[0]?.length === 1
      && node.conditionRows[0][0].kind === "node_finished" && node.conditionRows[0][0].reference === previous;
    const condition = node.bundleWithPrevious ? "bundle" : automaticCondition ? "previous_dead" : node.conditionRows?.length ? "keep" : "immediate";
    return `<article class="single-lane-node" data-node-index="${index}">
      <div class="single-lane-node-head"><strong>${index + 1}. ${escapeHtml(zombieLabel(node.zombieType))}</strong><div><button type="button" data-node-action="up" class="icon-button" ${index === 0 ? "disabled" : ""}>\u2191</button><button type="button" data-node-action="down" class="icon-button" ${index === state.nodes.length - 1 ? "disabled" : ""}>\u2193</button><button type="button" data-node-action="delete" class="icon-button danger">\u00d7</button></div></div>
      <div class="single-lane-node-fields">
        <label>\u50f5\u5c38<select data-node-field="zombieType">${ZOMBIES.map((zombie) => `<option value="${zombie.value}" ${zombie.value === node.zombieType ? "selected" : ""}>${zombie.label}</option>`).join("")}</select></label>
        <label>\u4f4d\u7f6e<div class="single-lane-position"><input value="${state.row}" disabled><select data-node-field="col">${columnOptions(node.zombieType, node.col)}</select></div></label>
        <label>\u653e\u7f6e\u6761\u4ef6<select data-node-field="condition"><option value="keep" ${condition === "keep" ? "selected" : ""}>\u4fdd\u7559\u539f\u6761\u4ef6</option><option value="immediate" ${condition === "immediate" ? "selected" : ""}>\u7acb\u5373\u653e\u7f6e</option><option value="previous_dead" ${condition === "previous_dead" ? "selected" : ""} ${index === 0 ? "disabled" : ""}>\u4e0a\u4e00\u8282\u70b9\u6b7b\u4ea1</option><option value="bundle" ${condition === "bundle" ? "selected" : ""} ${index === 0 ? "disabled" : ""}>\u4e0e\u4e0a\u4e00\u8282\u70b9\u6346\u7ed1</option></select></label>
        <label>\u5ef6\u8fdfcs<input data-node-field="placementDelayCs" type="number" min="0" value="${Number(node.placementDelayCs ?? 0)}"></label>
      </div>
      <p>${escapeHtml(summarizeNode(node, node.bundleWithPrevious ? previous : null))}</p>
    </article>`;
  }

  function changeNode(event) {
    const card = event.target.closest("[data-node-index]");
    const field = event.target.dataset.nodeField;
    if (!card || !field) return;
    const index = Number(card.dataset.nodeIndex);
    const node = state.nodes[index];
    if (field === "zombieType") {
      node.zombieType = event.target.value;
      if (node.zombieType === "bungee") node.col = Math.min(5, Math.max(1, Number(node.col)));
      else node.col = Math.min(9, Math.max(6, Number(node.col)));
    } else if (field === "col" || field === "placementDelayCs") {
      node[field] = Math.max(0, Number(event.target.value));
    } else if (field === "condition") {
      applyDraftCondition(state.nodes, index, event.target.value);
    }
    renderNodes();
  }

  function clickNodeAction(event) {
    const action = event.target.closest("[data-node-action]")?.dataset.nodeAction;
    const card = event.target.closest("[data-node-index]");
    if (!action || !card) return;
    const index = Number(card.dataset.nodeIndex);
    if (action === "delete") state.nodes.splice(index, 1);
    if (action === "up" && index > 0) [state.nodes[index - 1], state.nodes[index]] = [state.nodes[index], state.nodes[index - 1]];
    if (action === "down" && index < state.nodes.length - 1) [state.nodes[index + 1], state.nodes[index]] = [state.nodes[index], state.nodes[index + 1]];
    renderNodes();
  }

  function addNode() {
    const position = visualEditor.getGlobalPosition();
    const previous = state.nodes.at(-1);
    state.nodes.push({
      id: `query_n${state.nodes.length + 1}_${Date.now()}`,
      nodeMode: "normal",
      zombieType: "bucket",
      row: state.row,
      col: Math.min(9, Math.max(6, Number(position.col ?? 6))),
      conditionRows: previous ? [[{ kind: "node_finished", reference: previous.id }]] : [],
      terminationCondition: { kind: "row_completed", row: state.row },
      sunThreshold: null,
      placementDelayCs: 0,
      bundleWithPrevious: false
    });
    renderNodes();
  }

  function insertNodes() {
    const ids = visualEditor.appendNodes(state.nodes, state.row);
    if (!ids.length) return;
    dialog.close();
    toast(`\u5df2\u5c06${ids.length}\u4e2a\u5355\u7834\u8282\u70b9\u8ffd\u52a0\u5230\u9635\u89e3\u672b\u5c3e\uff0c\u653e\u7f6e\u884c\u4e3a${state.row}\u8def`);
  }

  return { open };
}

export function singleLaneDraftNodes(language, targetRow) {
  let source;
  if (language?.meta?.editor === "aize-visual-v1" && Array.isArray(language.meta.visualNodes)) source = structuredClone(language.meta.visualNodes);
  else {
    try { source = translateScriptToVisualNodes(language); }
    catch { source = extractSpawnNodes(language); }
  }
  return instantiateTemplateNodes(source, 0, targetRow).nodes;
}

export function applyDraftCondition(nodes, index, mode) {
  const node = nodes[index];
  const previous = nodes[index - 1];
  if (!node) return;
  node.bundleWithPrevious = mode === "bundle" && Boolean(previous);
  if (mode === "immediate" || node.bundleWithPrevious) node.conditionRows = [];
  if (mode === "previous_dead" && previous) node.conditionRows = [[{ kind: "node_finished", reference: previous.id }]];
}

function solutionLabel(solution) {
  const source = sourceLabel(solution.source);
  const cost = Number.isFinite(Number(solution.avgSunSpent)) ? `${solution.avgSunSpent}\u9633\u5149` : "\u672a\u77e5\u9633\u5149";
  const trials = solution.trials ? ` ? ${solution.trials}\u6b21\u9a8c\u8bc1` : "";
  return `${source} ? ${solution.name || solution.id} ? ${cost}${trials}`;
}

function sourceLabel(value) {
  return value === "database" ? "\u6570\u636e\u5e93" : value === "calculator" ? "\u7b97\u8840\u5668" : "\u5355\u7834\u89c4\u5219";
}

function zombieLabel(value) {
  return ZOMBIES.find((zombie) => zombie.value === value)?.label ?? value;
}

function columnOptions(type, selected) {
  const first = type === "bungee" ? 1 : 6;
  const last = type === "bungee" ? 5 : 9;
  return Array.from({ length: last - first + 1 }, (_, index) => first + index).map((col) => `<option value="${col}" ${col === Number(selected) ? "selected" : ""}>${col}</option>`).join("");
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
}

function extractSpawnNodes(language) {
  const result = [];
  for (const graphNode of Object.values(language?.nodes ?? {})) {
    for (const action of graphNode.actions ?? []) {
      if (action.op !== "spawn") continue;
      action.zombies.forEach((zombie, batchIndex) => {
        const previous = result.at(-1);
        result.push({
          id: `query_source_${result.length + 1}`,
          nodeMode: "normal",
          zombieType: zombie.type,
          row: zombie.row ?? 1,
          col: zombie.col ?? (zombie.type === "bungee" ? 5 : 6),
          conditionRows: previous && batchIndex === 0 ? [[{ kind: "node_finished", reference: previous.id }]] : [],
          terminationCondition: { kind: "row_completed", row: zombie.row ?? 1 },
          sunThreshold: null,
          placementDelayCs: Number(action.delayCs ?? 0),
          bundleWithPrevious: batchIndex > 0
        });
      });
    }
  }
  if (!result.length) throw new Error("The queried solution contains no zombie placement nodes");
  return result;
}

function ensureSingleLaneDialog() {
  const existing = document.querySelector("#single-lane-query-dialog");
  if (existing) return existing;
  const dialog = document.createElement("dialog");
  dialog.id = "single-lane-query-dialog";
  dialog.className = "single-lane-dialog";
  dialog.innerHTML = `<div class="single-lane-dialog-head"><div><span class="eyebrow">SINGLE LANE</span><h2>&#26597;&#35810;&#21333;&#30772;</h2></div><button type="button" data-single-lane-close class="icon-button">&#215;</button></div>
    <p data-single-lane-source class="single-lane-source">&#31561;&#24453;&#26597;&#35810;</p>
    <label>&#20505;&#36873;&#38453;&#35299;<select data-single-lane-solution></select></label>
    <div data-single-lane-graph class="single-lane-graph"></div>
    <div data-single-lane-empty class="single-lane-empty">&#25968;&#25454;&#24211;&#21644;&#31639;&#34880;&#22120;&#37117;&#26410;&#32473;&#20986;&#21487;&#29992;&#21333;&#30772;&#12290;</div>
    <div data-single-lane-nodes class="single-lane-node-list"></div>
    <div class="single-lane-dialog-actions"><button type="button" data-single-lane-add class="secondary">&#26032;&#22686;&#33410;&#28857;</button><button type="button" data-single-lane-insert class="accent">&#25554;&#20837;&#38453;&#35299;</button></div>`;
  document.body.append(dialog);
  return dialog;
}
