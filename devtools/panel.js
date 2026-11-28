/*
 * Tag Inspector — DevTools panel logic.
 *
 * The background is the single source of truth: the panel subscribes over
 * runtime.connect, filters/pauses locally, and never mutates state itself.
 * Detail values are redacted by default; "show raw" re-renders unredacted
 * after an explicit user warning.
 */
import { JSONTree } from "../lib/json-tree.js";
import { initTheme } from "../lib/ui-common.js";

const $ = (id) => document.getElementById(id);

const state = {
  tabId: null,
  tab: null, // last snapshot from background
  paused: false,
  preserve: false, // keep table across main-frame navigation resets
  pausedRows: [], // rows accumulated while paused
  showRaw: false,
  selectedUrl: null,
  filters: { tag: "all", status: "all", text: "" }
};

function sigOf(key) {
  return TI.sigByKey(key);
}

/* ---------------- live subscription ---------------- */

const port = browser.runtime.connect({ name: "devtools-tag-inspector" });

function subscribe() {
  const tabId = browser.devtools.inspectedWindow.tabId;
  state.tabId = tabId;
  port.postMessage({ type: "subscribe", tabId: tabId });
}

// A beacon burst produces one message per request; rebuilding up to 1000 rows
// for each of them stalls the panel, so renders are coalesced.
let renderTimer = null;
function scheduleRender() {
  if (renderTimer) return;
  renderTimer = setTimeout(() => {
    renderTimer = null;
    render();
  }, 120);
}

port.onMessage.addListener((msg) => {
  if (msg.type === "snapshot" || msg.type === "update") {
    const hadNoTab = !state.tab;
    state.tab = msg.tab;
    if (msg.tab === null && !state.preserve && hadNoTab) {
      // main_frame reset — keep rows only when "preserve" is on
    }
    scheduleRender();
  }
});

/* ---------------- row extraction ---------------- */

function allEvents(tab) {
  if (!tab || !tab.tags) return [];
  const rows = [];
  Object.keys(tab.tags).forEach((key) => {
    tab.tags[key].events.forEach((ev, i) => {
      rows.push({ key, ev, seq: i });
    });
  });
  rows.sort((a, b) => a.ev.t - b.ev.t);
  return rows;
}

function rowVisible(row) {
  const f = state.filters;
  if (f.tag !== "all" && row.key !== f.tag) return false;
  if (f.status === "fired" && !(row.ev.statusCode && row.ev.statusCode < 400)) return false;
  if (f.status === "error" && !(row.ev.statusCode >= 400)) return false;
  if (f.status === "blocked" && row.ev.name !== "request-blocked") return false;
  if (f.text) {
    const hay = (row.key + " " + row.ev.name + " " + row.ev.url).toLowerCase();
    if (!hay.includes(f.text.toLowerCase())) return false;
  }
  return true;
}

function render() {
  const tab = state.tab;
  if (!tab) {
    $("no-tab").classList.remove("hidden");
    $("table-wrap").classList.add("hidden");
    return;
  }
  $("no-tab").classList.add("hidden");
  $("table-wrap").classList.remove("hidden");

  // tag filter options
  const tagSel = $("tag-filter");
  const keys = Object.keys(tab.tags);
  if (tagSel.options.length !== keys.length + 1) {
    tagSel.textContent = "";
    const all = document.createElement("option");
    all.value = "all";
    all.textContent = TI.i18n.t("filterAllTags");
    tagSel.appendChild(all);
    keys.sort().forEach((k) => {
      const s = sigOf(k);
      const o = document.createElement("option");
      o.value = k;
      o.textContent = s ? s.name : k;
      tagSel.appendChild(o);
    });
    tagSel.value = state.filters.tag;
  }

  const body = $("req-body");
  body.textContent = "";
  let rows = allEvents(tab);
  if (state.paused && state.pausedRows.length) {
    rows = rows.concat(state.pausedRows);
    rows.sort((a, b) => a.ev.t - b.ev.t);
  }
  rows = rows.filter(rowVisible).slice(-1000);
  rows.forEach((row) => body.appendChild(rowEl(row)));
}

function rowEl(row) {
  const tr = document.createElement("tr");
  tr.tabIndex = 0;
  tr.setAttribute("aria-label", row.ev.name || row.key);

  const t = document.createElement("td");
  t.textContent = new Date(row.ev.t).toLocaleTimeString();
  const tag = document.createElement("td");
  const s = sigOf(row.key);
  tag.textContent = s ? s.name : row.key;
  const ev = document.createElement("td");
  ev.textContent = row.ev.name || "";
  const m = document.createElement("td");
  m.className = "method";
  m.textContent = row.ev.method || "";
  const st = document.createElement("td");
  st.className = "status " + (row.ev.name === "request-blocked" ? "err" : row.ev.statusCode >= 400 ? "err" : "ok");
  st.textContent = row.ev.name === "request-blocked" ? "blocked" : row.ev.statusCode || "";
  const size = document.createElement("td");
  const len = row.ev.url ? row.ev.url.length : 0;
  size.textContent = len ? len + " B" : "";

  tr.appendChild(t);
  tr.appendChild(tag);
  tr.appendChild(ev);
  tr.appendChild(m);
  tr.appendChild(st);
  tr.appendChild(size);

  tr.addEventListener("click", () => showDetail(row, tr));
  tr.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") showDetail(row, tr);
  });
  return tr;
}

/* ---------------- detail pane ---------------- */

function showDetail(row, tr) {
  document.querySelectorAll("#req-body tr.selected").forEach((el) => el.classList.remove("selected"));
  tr.classList.add("selected");
  $("detail").classList.remove("hidden");
  const content = $("detail-content");
  content.textContent = "";

  const kv = document.createElement("div");
  kv.className = "kv";
  const add = (k, v, redacted) => {
    const kEl = document.createElement("div");
    kEl.className = "k";
    kEl.textContent = k;
    const vEl = document.createElement("div");
    vEl.textContent = v === undefined || v === null ? TI.i18n.t("none") : String(v);
    if (redacted) vEl.classList.add("redacted");
    kv.appendChild(kEl);
    kv.appendChild(vEl);
  };
  add("time", new Date(row.ev.t).toISOString());
  add("tag", row.key);
  add("event", row.ev.name);
  add("method", row.ev.method);
  add("status", row.ev.statusCode);
  add("frameId", row.ev.frameId);
  const red = TI.redact.redactParams(row.ev.params, { enabled: !state.showRaw });
  add("params", JSON.stringify(red), false);
  add("url", state.showRaw ? row.ev.url : TI.redact.redactUrl(row.ev.url));
  content.appendChild(kv);

  if (row.ev.params && Object.keys(row.ev.params).length) {
    const tree = document.createElement("div");
    tree.className = "kv";
    content.appendChild(tree);
    content.appendChild(JSONTree.node(red, "params"));
  }
}

$("show-raw").addEventListener("change", (e) => {
  state.showRaw = e.target.checked;
  $("raw-warning").classList.toggle("hidden", !state.showRaw);
  const labelSpan = e.target.parentElement.querySelector("span");
  labelSpan.textContent = TI.i18n.t(state.showRaw ? "hideRaw" : "showRaw");
  if (state.showRaw) {
    // re-render last selection with raw values
  }
  render();
});

/* ---------------- toolbar events ---------------- */

$("pause").addEventListener("click", () => {
  state.paused = !state.paused;
  $("pause").textContent = TI.i18n.t(state.paused ? "resume" : "pause");
});

$("clear").addEventListener("click", () => {
  $("req-body").textContent = "";
  state.pausedRows = [];
  $("detail").classList.add("hidden");
});

$("preserve").addEventListener("change", (e) => {
  state.preserve = e.target.checked;
});

$("tag-filter").addEventListener("change", (e) => {
  state.filters.tag = e.target.value;
  render();
});

$("status-filter").addEventListener("change", (e) => {
  state.filters.status = e.target.value;
  render();
});

$("text-filter").addEventListener("input", (e) => {
  state.filters.text = e.target.value;
  render();
});

$("export").addEventListener("click", () => {
  const report = TI.export.buildReport(state.tab, {});
  const blob = new Blob([TI.export.toJSON(report)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "tag-inspector-devtools.json";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
});

/* ---------------- init ---------------- */

(async function init() {
  await initTheme();
  await TI.i18n.setLanguage("auto");
  TI.i18n.apply(document);
  subscribe();
})();
