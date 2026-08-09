const STANDARD_COLUMNS = ["\u6491\u6746", "\u6162\u901f", "\u68af\u5b50", "\u6a44\u6984", "\u6491\u6746\u68af\u5b50"];
const CROSS_STAR_COLUMNS = ["", "\u6162\u901f", "\u72ec\u7acb\u7b97\u8840", "", ""];

export function createIzeCalculatorUi({ api, toast, formationUi }) {
  const panel = document.querySelector(".formation-panel");
  const title = panel.querySelector(".panel-title");
  const editorView = document.createElement("div");
  editorView.className = "formation-editor-view";
  while (title.nextSibling) editorView.append(title.nextSibling);
  panel.append(editorView);

  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "secondary";
  toggle.textContent = "\u5207\u6362\u7b97\u8840";
  title.querySelector("#read-game").before(toggle);

  const calculatorView = document.createElement("div");
  calculatorView.className = "ize-calculator-view";
  calculatorView.hidden = true;
  calculatorView.innerHTML = `
    <div class="ize-calculator-head">
      <div><strong>IZE \u7b97\u8840\u8868</strong><small>\u7ed3\u679c\u5355\u4f4d\u4e3a\u8c4c\u8c46\u4f24\u5bb3\u6570\uff1b\u63a8\u8350\u9879\u9ad8\u4eae\uff0c\u4e0d\u63a8\u8350\u9879\u4ee5\u62ec\u53f7\u663e\u793a\u3002</small></div>
      <button type="button" data-refresh class="secondary">\u91cd\u65b0\u8ba1\u7b97</button>
    </div>
    <div class="ize-result-table-wrap" aria-live="polite"><div class="ize-result-state">\u5207\u6362\u5230\u7b97\u8840\u9875\u9762\u540e\u663e\u793a\u7ed3\u679c\u3002</div></div>
    <div class="ize-calculator-note">\u9ed8\u8ba4\u571f\u8c46\u96f7\u5df2\u5f15\u7206\u3001\u7a9d\u74dc\u5df2\u5f15\u8d70\u3001\u5927\u5634\u82b1\u5df2\u586b\u9971\uff1b\u666e\u901a\u9635\u578b\u4e0d\u8ba1\u7b97\u5176\u4ed6\u8def\u6768\u6843\u3001\u4e09\u7ebf\u548c\u78c1\u529b\u83c7\u5f71\u54cd\uff0c\u659c\u7ebf\u9635\u578b\u6309\u5b98\u65b9\u89c4\u5219\u81ea\u52a8\u8bc6\u522b\u3002</div>`;
  panel.append(calculatorView);

  const state = { visible: false, loading: false, result: null, error: "", request: 0 };
  toggle.addEventListener("click", async () => {
    state.visible = !state.visible;
    panel.classList.toggle("calculator-active", state.visible);
    editorView.hidden = state.visible;
    calculatorView.hidden = !state.visible;
    toggle.textContent = state.visible ? "\u8fd4\u56de\u9635\u578b\u7f16\u8f91" : "\u5207\u6362\u7b97\u8840";
    if (state.visible) await calculate();
  });
  calculatorView.querySelector("[data-refresh]").addEventListener("click", calculate);
  document.addEventListener("aize:formation-change", () => {
    if (!state.visible) return;
    clearTimeout(state.debounce);
    state.debounce = setTimeout(calculate, 120);
  });

  async function calculate() {
    const request = ++state.request;
    state.loading = true;
    state.error = "";
    render();
    try {
      const result = await api("/api/ize/calculate", { method: "POST", body: JSON.stringify({ formationText: formationUi.getFormationText() }) });
      if (request !== state.request) return;
      state.result = result;
    } catch (error) {
      if (request !== state.request) return;
      state.error = error.message;
      toast(`\u7b97\u8840\u5931\u8d25\uff1a${error.message}`);
    } finally {
      if (request === state.request) {
        state.loading = false;
        render();
      }
    }
  }

  function render() {
    const output = calculatorView.querySelector(".ize-result-table-wrap");
    if (state.loading) {
      output.innerHTML = '<div class="ize-result-state">\u6b63\u5728\u6309\u5b98\u65b9\u516c\u5f0f\u8ba1\u7b97\u2026</div>';
      return;
    }
    if (state.error) {
      output.innerHTML = `<div class="ize-result-state error">${escapeHtml(state.error)}</div>`;
      return;
    }
    if (!state.result?.rows?.length) {
      output.innerHTML = '<div class="ize-result-state">\u5207\u6362\u5230\u7b97\u8840\u9875\u9762\u540e\u663e\u793a\u7ed3\u679c\u3002</div>';
      return;
    }
    const columns = state.result.mode === "cross-star" ? CROSS_STAR_COLUMNS : STANDARD_COLUMNS;
    const header = `<tr><th>\u8def</th>${columns.map((column) => `<th>${column || "\u2014"}</th>`).join("")}</tr>`;
    const rows = state.result.rows.map((row) => `<tr><th>${row.row}</th>${row.values.map((value, index) => renderValueCell(value, columns[index])).join("")}</tr>`).join("");
    output.innerHTML = `<table class="ize-result-table"><thead>${header}</thead><tbody>${rows}</tbody></table>`;
  }

  function renderValueCell(value, column) {
    if (!column) return '<td class="empty">\u2014</td>';
    const rating = value.rating === 1 ? "recommended" : value.rating === -1 ? "not-recommended" : "neutral";
    const raw = value.text || "\u2014";
    const text = value.rating === -1 && raw !== "\u2014" ? `(${raw})` : raw;
    return `<td class="${rating}">${escapeHtml(text)}</td>`;
  }

  render();
  return { calculate };
}

function escapeHtml(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
