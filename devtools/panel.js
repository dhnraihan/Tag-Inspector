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
  paused: false, // freeze the rendered table; new events are still received
  preserve: false, // keep rows across main-frame navigation resets
  archive: [], // rows kept while preserve is on
  showRaw: false,
  selectedRow: null,
  selectedId: null,
  selectedEl: null,
  tagOptionsSig: null,
  filters: { tag: "all", status: "all", text: "" }
};

// Rendering up to 1000 rows per update is expensive during a beacon burst.
// Row elements are reused (keyed by their content) and renders are coalesced.
const rowCache = new Map();
const MAX_ROWS = 1000;
const MAX_ARCHIVE = 2000;

function sigOf(key) {
  return TI.sigByKey(key);
}

function sigName(key) {
  const s = sigOf(key);
  return s ? s.name : key;
}

function rowId(row) {
  return row.key + "|" + row.ev.t + "|" + (row.ev.url || "") + "|" + (row.ev.name || "");
}

/* ---------------- live subscription ---------------- */

const port = browser.runtime.connect({ name: "devtools-tag-inspector" });

function subscribe() {
  const tabId = browser.devtools.inspectedWindow.tabId;
  state.tabId = tabId;
  port.postMessage({ type: "subscribe", tabId: tabId });
}

let renderTimer = null;
function scheduleRender() {
  if (renderTimer) return;
  renderTimer = setTimeout(() => {
    renderTimer = null;
    render();
  }, 120);
}

port.onMessage.addListener((msg) => {
  if (msg.type !== "snapshot" && msg.type !== "update") return;
  state.tab = msg.tab;
  if (state.preserve) {
    if (msg.tab) archiveRows(msg.tab);
  } else if (state.archive.length) {
    state.archive = [];
  }
  // While paused the received state keeps accumulating; the table is only
  // redrawn on resume.
  if (!state.paused) scheduleRender();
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

function archiveRows(tab) {
  const have = new Set(state.archive.map(rowId));
  allEvents(tab).forEach((row) => {
    const id = rowId(row);
    if (have.has(id)) return;
    have.add(id);
    state.archive.push(row);
  });
  if (state.archive.length > MAX_ARCHIVE) {
    state.archive = state.archive.slice(-MAX_ARCHIVE);
  }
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
  const archive = state.preserve ? state.archive : [];
  if (!tab && !archive.length) {
    $("no-tab").classList.remove("hidden");
    $("table-wrap").classList.add("hidden");
    return;
  }
  $("no-tab").classList.add("hidden");
  $("table-wrap").classList.remove("hidden");

  // Tag filter options (rebuild only when the tag set changes).
  const tagSel = $("tag-filter");
  const keys = tab && tab.tags ? Object.keys(tab.tags) : [];
  const optionsSig = keys.slice().sort().join(",");
  if (state.tagOptionsSig !== optionsSig) {
    state.tagOptionsSig = optionsSig;
    tagSel.textContent = "";
    const all = document.createElement("option");
    all.value = "all";
    all.textContent = TI.i18n.t("filterAllTags");
    tagSel.appendChild(all);
    keys.sort().forEach((k) => {
      const o = document.createElement("option");
      o.value = k;
      o.textContent = sigName(k);
      tagSel.appendChild(o);
    });
  }
  if (keys.indexOf(state.filters.tag) === -1) state.filters.tag = "all";
  tagSel.value = state.filters.tag;

  const body = $("req-body");
  let rows = tab ? allEvents(tab) : [];
  if (archive.length) {
    const have = new Set(rows.map(rowId));
    rows = rows.concat(archive.filter((r) => !have.has(rowId(r))));
    rows.sort((a, b) => a.ev.t - b.ev.t);
  }
  rows = rows.filter(rowVisible).slice(-MAX_ROWS);

  body.textContent = "";
  rows.forEach((row) => body.appendChild(rowEl(row)));
}

/* ---------------- row elements ---------------- */

function buildRowEl() {
  const tr = document.createElement("tr");
  tr.tabIndex = 0;
  for (let i = 0; i < 6; i++) tr.appendChild(document.createElement("td"));
  tr.children[3].className = "method";
  tr.children[4].className = "status";
  tr.addEventListener("click", () => showDetail(tr.__row, tr));
  tr.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") showDetail(tr.__row, tr);
  });
  return tr;
}

function updateRowEl(tr, row) {
  const t = tr.children[0];
  const tag = tr.children[1];
  const ev = tr.children[2];
  const method = tr.children[3];
  const status = tr.children[4];
  const size = tr.children[5];
  t.textContent = new Date(row.ev.t).toLocaleTimeString();
  tag.textContent = sigName(row.key);
  ev.textContent = row.ev.name || "";
  method.textContent = row.ev.method || "";
  const blocked = row.ev.name === "request-blocked";
  const failed = blocked || row.ev.statusCode >= 400;
  status.className = "status " + (failed ? "err" : "ok");
  status.textContent = blocked ? "blocked" : row.ev.statusCode || "";
  const len = row.ev.url ? row.ev.url.length : 0;
  // The panel only has the request URL, not the response body size; the
  // header says "URL bytes" to avoid claiming otherwise.
  size.textContent = len ? len + " B" : "";
  tr.setAttribute("aria-label", row.ev.name || row.key);
  tr.classList.toggle("selected", rowId(row) === state.selectedId);
}

function rowEl(row) {
  const id = rowId(row);
  let tr = rowCache.get(id);
  if (!tr) {
    tr = buildRowEl();
    rowCache.set(id, tr);
    if (rowCache.size > 3000) {
      rowCache.clear();
      rowCache.set(id, tr);
    }
  }
  tr.__row = row;
  updateRowEl(tr, row);
  return tr;
}

/* ---------------- detail pane ---------------- */

function showDetail(row, tr) {
  if (!row) return;
  state.selectedRow = row;
  state.selectedId = rowId(row);
  state.selectedEl = tr || null;
  document.querySelectorAll("#req-body tr.selected").forEach((el) => el.classList.remove("selected"));
  if (tr) tr.classList.add("selected");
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
  // Re-render the open detail pane with the new redaction mode.
  if (state.selectedRow) showDetail(state.selectedRow, state.selectedEl);
});

/* ---------------- toolbar events ---------------- */

$("pause").addEventListener("click", () => {
  state.paused = !state.paused;
  $("pause").textContent = TI.i18n.t(state.paused ? "resume" : "pause");
  if (!state.paused) render();
});

$("clear").addEventListener("click", () => {
  rowCache.clear();
  state.archive = [];
  state.selectedRow = null;
  state.selectedId = null;
  state.selectedEl = null;
  $("req-body").textContent = "";
  $("detail").classList.add("hidden");
});

$("preserve").addEventListener("change", (e) => {
  state.preserve = e.target.checked;
  if (!state.preserve) state.archive = [];
  render();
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
