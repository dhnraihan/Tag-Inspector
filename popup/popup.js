/*
 * Tag Inspector — popup logic.
 *
 * Renders from the cached per-tab state held in browser.storage.session so
 * the first paint is fast (< 200 ms target), then subscribes to updates.
 * All DOM building uses createElement + textContent (never innerHTML).
 */
import { initTheme } from "../lib/ui-common.js";
import { JSONTree } from "../lib/json-tree.js";

const state = {
  tab: null,
  settings: null,
  tabId: null,
  loaded: false,
  search: "",
  category: "all",
  auditMode: false,
  auditHost: null,
  auditFetchedAt: 0,
  openCards: new Set()
};

const $ = (id) => document.getElementById(id);

/* ---------------- helpers ---------------- */

function sigOf(key) {
  for (const s of TI.signatures) if (s.key === key) return s;
  return null;
}

function categoryName(cat) {
  const map = {
    "tag-manager": "categoryTagManager",
    analytics: "categoryAnalytics",
    advertising: "categoryAdvertising",
    "session-replay": "categorySessionReplay"
  };
  return TI.i18n.t(map[cat] || cat);
}

function toast(msg) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.add("show");
  setTimeout(() => t.classList.remove("show"), 1600);
}

function copy(text) {
  navigator.clipboard.writeText(text).then(
    () => toast(TI.i18n.t("copied")),
    () => toast("⚠ " + TI.i18n.t("copied"))
  );
}

/* ---------------- data load ---------------- */

async function load() {
  const tabs = await browser.tabs.query({ active: true, currentWindow: true });
  state.tabId = tabs[0] ? tabs[0].id : null;
  const url = tabs[0] && tabs[0].url ? tabs[0].url : "";

  showState("loading");
  // Restricted pages: about:*, moz-extension, addons.mozilla.org etc.
  if (!/^https?:/i.test(url)) {
    showState("restricted");
    $("hostname").textContent = url || "";
    return;
  }

  const resp = await browser.runtime.sendMessage({ type: "get-tab", tabId: state.tabId });
  state.tab = resp.tab;
  state.settings = resp.settings || {};
  state.loaded = true;

  const settings = await browser.storage.local.get("settings");
  state.auditMode = (settings.settings && settings.settings.auditModeEnabled) || false;
  $("audit-toggle").setAttribute("aria-pressed", String(state.auditMode));

  render();
}

function showState(which) {
  ["loading", "restricted", "empty"].forEach((s) => {
    $("state-" + s).classList.toggle("hidden", s !== which);
  });
  $("tag-list").classList.toggle("hidden", which !== null);
  if (which) {
    $("tag-list").classList.add("hidden");
  }
}

/* ---------------- rendering ---------------- */

/** Filter + sort tag entries of a given tab snapshot (pure over input). */
function tagsFromTab(tab) {
  if (!tab || !tab.tags) return [];
  const search = state.search.toLowerCase();
  const out = [];
  Object.keys(tab.tags).forEach((key) => {
    const t = tab.tags[key];
    const s = sigOf(key);
    const cat = s ? s.category : "other";
    if (state.category !== "all" && cat !== state.category) return;
    const name = s ? s.name : key;
    if (
      search &&
      !name.toLowerCase().includes(search) &&
      !t.ids.some((id) => id.toLowerCase().includes(search)) &&
      !key.includes(search)
    ) {
      return;
    }
    out.push({ key, t, s, cat });
  });
  const order = ["tag-manager", "analytics", "advertising", "session-replay", "other"];
  out.sort((a, b) => {
    const d = order.indexOf(a.cat) - order.indexOf(b.cat);
    if (d !== 0) return d;
    return a.key < b.key ? -1 : 1;
  });
  return out;
}

function render() {
  const tab = state.tab;
  if (!tab) {
    showState("empty");
    return;
  }
  $("hostname").textContent = tab.hostname || "";
  if (tab.firstLoadAt) {
    $("scan-time").textContent =
      TI.i18n.t("scanTime") + ": " + new Date(tab.firstLoadAt).toLocaleTimeString();
  }

  // Health checks (computed live; cheap).
  const checks = TI.health.runAll(tab, state.settings || {});
  const enriched = TI.health.attach(tab, checks);
  const tags = tagsFromTab(enriched);

  const list = $("tag-list");
  list.textContent = "";
  if (!tags.length) {
    showState("empty");
  } else {
    showState(null);
    tags.forEach(({ key, t, s, cat }) => list.appendChild(card(key, t, s, cat)));
  }

  renderDataLayer(tab);
  renderConsent(tab);
  renderAudit(tab);
}

function card(key, t, s, cat) {
  const cardEl = document.createElement("div");
  cardEl.className = "tag-card";

  const head = document.createElement("button");
  head.className = "tag-card-header";
  head.setAttribute("aria-expanded", String(state.openCards.has(key)));
  head.setAttribute("aria-label", TI.i18n.t("expandCard"));

  const name = document.createElement("span");
  name.className = "tag-name";
  name.textContent = s ? s.name : key;
  head.appendChild(name);

  const pill = document.createElement("span");
  pill.className = "status-pill status-" + t.status;
  pill.textContent = TI.i18n.t("status" + t.status.charAt(0).toUpperCase() + t.status.slice(1));
  head.appendChild(pill);

  if (s && s.legacy) {
    const legacy = document.createElement("span");
    legacy.className = "status-pill status-installed";
    legacy.textContent = "legacy";
    head.appendChild(legacy);
  }

  cardEl.appendChild(head);

  const body = document.createElement("div");
  body.className = "tag-card-body";

  // ID chips (click to copy)
  (t.ids || []).forEach((id) => {
    const chip = document.createElement("button");
    chip.className = "id-chip";
    chip.textContent = id;
    chip.title = TI.i18n.t("clickToCopy");
    chip.addEventListener("click", () => copy(id));
    body.appendChild(chip);
  });

  // Source chips
  const sources = document.createElement("div");
  (t.sources || []).forEach((src) => {
    const chip = document.createElement("span");
    chip.className = "source-chip";
    chip.textContent = TI.i18n.t("source" + src.charAt(0).toUpperCase() + src.slice(1));
    sources.appendChild(chip);
  });
  if (t.sources && t.sources.length) body.appendChild(sources);

  // Meta: hits + last event
  const meta = document.createElement("div");
  meta.className = "meta-row";
  const lastEv = t.events && t.events.length ? t.events[t.events.length - 1] : null;
  meta.textContent =
    t.hits + " " + TI.i18n.t("hits") +
    (lastEv && lastEv.name ? " · " + TI.i18n.t("lastEvent") + ": " + lastEv.name : "") +
    (lastEv && lastEv.statusCode ? " (" + lastEv.statusCode + ")" : "");
  body.appendChild(meta);

  // Category row
  const catRow = document.createElement("div");
  catRow.className = "meta-row";
  catRow.textContent = categoryName(cat);
  body.appendChild(catRow);

  // Warnings
  if (t.warnings && t.warnings.length) {
    const w = document.createElement("ul");
    w.className = "warnings";
    t.warnings.slice(0, 4).forEach((warn) => {
      const li = document.createElement("li");
      li.textContent = TI.i18n.t(warn, warn);
      w.appendChild(li);
    });
    if (t.warnings.length > 4) {
      const li = document.createElement("li");
      li.textContent = "+" + (t.warnings.length - 4) + " more";
      w.appendChild(li);
    }
    body.appendChild(w);
  }

  // Expanded: last 5 events
  if (state.openCards.has(key)) {
    const evWrap = document.createElement("div");
    evWrap.className = "tag-events";
    const recent = (t.events || []).slice(-5).reverse();
    if (!recent.length) {
      const noEv = document.createElement("div");
      noEv.className = "meta-row";
      noEv.textContent = TI.i18n.t("noEventsYet");
      evWrap.appendChild(noEv);
    } else {
      recent.forEach((ev) => {
        const row = document.createElement("div");
        row.className = "event-row";
        const time = document.createElement("span");
        time.className = "event-time";
        time.textContent = new Date(ev.t).toLocaleTimeString();
        const n = document.createElement("span");
        n.className = "event-name";
        n.textContent = ev.name || "";
        row.appendChild(time);
        row.appendChild(n);
        if (ev.method) {
          const m = document.createElement("span");
          m.textContent = " · " + ev.method;
          row.appendChild(m);
        }
        if (ev.statusCode) {
          const st = document.createElement("span");
          st.textContent = " · " + ev.statusCode;
          row.appendChild(st);
        }
        evWrap.appendChild(row);
      });
    }
    body.appendChild(evWrap);
  }

  cardEl.appendChild(body);
  head.addEventListener("click", () => {
    if (state.openCards.has(key)) state.openCards.delete(key);
    else state.openCards.add(key);
    render();
  });
  return cardEl;
}

/* ---------------- dataLayer + consent ---------------- */

function renderDataLayer(tab) {
  const section = $("dataLayer-section");
  const bodyEl = $("dataLayer-body");
  bodyEl.textContent = "";
  const dl = tab && tab.dataLayer;
  if (!dl || !Array.isArray(dl.entries) || !dl.entries.length) {
    section.classList.add("hidden");
    return;
  }
  section.classList.remove("hidden");
  const label = document.createElement("div");
  label.className = "meta-row";
  label.textContent = dl.name + " — " + dl.entries.length + " entries (max 200)";
  bodyEl.appendChild(label);
  const tree = document.createElement("div");
  tree.className = "json-tree";
  dl.entries.slice(-30).forEach((entry, i) => {
    tree.appendChild(JSONTree.node(entry, "#" + (dl.entries.length - 30 + i + 1)));
  });
  bodyEl.appendChild(tree);
}

function renderConsent(tab) {
  const section = $("consent-section");
  const bodyEl = $("consent-body");
  bodyEl.textContent = "";
  const consent = extractConsent(tab);
  if (!consent) {
    section.classList.add("hidden");
    return;
  }
  section.classList.remove("hidden");
  const grid = document.createElement("div");
  grid.className = "consent-grid";
  const fields = ["ad_storage", "analytics_storage", "ad_user_data", "ad_personalization"];
  const headerCmd = document.createElement("div");
  headerCmd.className = "consent-header";
  headerCmd.textContent = TI.i18n.t("consent");
  const headerState = document.createElement("div");
  headerState.className = "consent-header";
  headerState.textContent = "";
  grid.appendChild(headerCmd);
  grid.appendChild(headerState);
  fields.forEach((f) => {
    const key = document.createElement("div");
    key.textContent = TI.i18n.t(f);
    const val = document.createElement("div");
    const stateVal = consent[f];
    val.textContent = stateVal ? TI.i18n.t(stateVal) : "—";
    val.className = stateVal === "granted" ? "badge-granted" : stateVal === "denied" ? "badge-denied" : "";
    grid.appendChild(key);
    grid.appendChild(val);
  });
  bodyEl.appendChild(grid);
}

/**
 * Parse Consent Mode default/update commands from dataLayer entries.
 * Entries look like: ["consent", "default", {ad_storage:"granted", …}] or the
 * object form {0:"consent",1:"update",2:{…}} after JSON round-trip of Arguments.
 */
function extractConsent(tab) {
  const dl = tab && tab.dataLayer;
  if (!dl || !Array.isArray(dl.entries)) return null;
  let result = null;
  dl.entries.forEach((entry) => {
    let arr = null;
    if (Array.isArray(entry)) arr = entry;
    else if (entry && typeof entry === "object" && (entry[0] === "consent" || entry["0"] === "consent")) {
      arr = [entry[0] !== undefined ? entry[0] : entry["0"], entry[1] !== undefined ? entry[1] : entry["1"], entry[2] !== undefined ? entry[2] : entry["2"]];
    }
    if (!arr || arr[0] !== "consent") return;
    const cmd = arr[1];
    const params = arr[2];
    if (!params || typeof params !== "object") return;
    result = result || {};
    ["ad_storage", "analytics_storage", "ad_user_data", "ad_personalization"].forEach((f) => {
      if (params[f] === "granted" || params[f] === "denied") {
        // update overrides default
        if (cmd === "update" || result[f] === undefined) result[f] = params[f];
      }
    });
  });
  return result;
}

/* ---------------- Site Audit Mode ---------------- */

function renderAudit(tab) {
  const section = $("audit-section");
  const bodyEl = $("audit-body");
  if (!state.auditMode || !tab || !tab.hostname) {
    bodyEl.textContent = "";
    section.classList.add("hidden");
    return;
  }
  // render() runs on every search keystroke; do not hit storage each time.
  const now = Date.now();
  if (tab.hostname === state.auditHost && now - state.auditFetchedAt < 1000) return;
  state.auditHost = tab.hostname;
  state.auditFetchedAt = now;
  bodyEl.textContent = "";
  browser.runtime.sendMessage({ type: "get-audit", hostname: tab.hostname }).then((resp) => {
    section.classList.remove("hidden");
    if (!resp || !resp.audit || !resp.audit.pages) {
      const empty = document.createElement("div");
      empty.className = "meta-row";
      empty.textContent = TI.i18n.t("auditModeHint");
      bodyEl.appendChild(empty);
      const clearBtn = document.createElement("button");
      clearBtn.textContent = TI.i18n.t("clearAudit");
      clearBtn.addEventListener("click", () =>
        browser.runtime
          .sendMessage({ type: "clear-audit", hostname: tab.hostname })
          .then(() => {
            state.auditHost = null;
            render();
          })
      );
      bodyEl.appendChild(clearBtn);
      return;
    }
    const pages = Object.keys(resp.audit.pages);
    const summary = document.createElement("div");
    summary.className = "meta-row";
    summary.textContent = pages.length + " pages audited on " + tab.hostname;
    bodyEl.appendChild(summary);
    // Page × tag matrix
    const table = document.createElement("table");
    const tagKeys = new Set();
    pages.forEach((p) => Object.keys(resp.audit.pages[p].tags).forEach((k) => tagKeys.add(k)));
    const head = document.createElement("tr");
    const c1 = document.createElement("th");
    c1.textContent = TI.i18n.t("page");
    head.appendChild(c1);
    Array.from(tagKeys).forEach((k) => {
      const th = document.createElement("th");
      th.textContent = k;
      head.appendChild(th);
    });
    table.appendChild(head);
    pages.sort().forEach((p) => {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.textContent = p.length > 40 ? p.slice(0, 40) + "…" : p;
      tr.appendChild(td);
      Array.from(tagKeys).forEach((k) => {
        const td2 = document.createElement("td");
        td2.textContent = resp.audit.pages[p].tags[k] ? "✓" : "";
        tr.appendChild(td2);
      });
      table.appendChild(tr);
    });
    bodyEl.appendChild(table);
    const btnRow = document.createElement("div");
    const clear = document.createElement("button");
    clear.textContent = TI.i18n.t("clearAudit");
    clear.addEventListener("click", () =>
      browser.runtime
        .sendMessage({ type: "clear-audit", hostname: tab.hostname })
        .then(() => {
          state.auditHost = null;
          render();
        })
    );
    btnRow.appendChild(clear);
    bodyEl.appendChild(btnRow);
  }).catch(() => {
    // A failed audit read must not leave an unhandled rejection; allow a retry
    // on the next render.
    state.auditFetchedAt = 0;
  });
}

/* ---------------- events ---------------- */

$("search").addEventListener("input", (e) => {
  state.search = e.target.value || "";
  render();
});

document.querySelectorAll(".chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    state.category = chip.dataset.cat;
    document.querySelectorAll(".chip").forEach((c) => c.setAttribute("aria-pressed", String(c === chip)));
    render();
  });
});

$("rescan").addEventListener("click", async () => {
  if (state.tabId == null) return;
  await browser.runtime.sendMessage({ type: "rescan", tabId: state.tabId });
  const resp = await browser.runtime.sendMessage({ type: "get-tab", tabId: state.tabId });
  state.tab = resp.tab;
  render();
  toast("↻");
});

$("open-options").addEventListener("click", () => {
  browser.runtime.openOptionsPage();
});

$("audit-toggle").addEventListener("click", async () => {
  state.auditMode = !state.auditMode;
  $("audit-toggle").setAttribute("aria-pressed", String(state.auditMode));
  const settings = await browser.storage.local.get("settings");
  const next = Object.assign({}, settings.settings || {}, { auditModeEnabled: state.auditMode });
  await browser.runtime.sendMessage({ type: "save-settings", settings: next });
  state.auditFetchedAt = 0;
  render();
});

/* Export menu */
$("export-btn").addEventListener("click", () => {
  $("export-menu").classList.toggle("hidden");
});

document.addEventListener("click", (e) => {
  if (!$("export-menu").contains(e.target) && e.target !== $("export-btn")) {
    $("export-menu").classList.add("hidden");
  }
});

function currentSettings() {
  return {
    enabled: state.settings ? state.settings.redactionEnabled !== false : true,
    keepQuery: state.settings ? !!state.settings.keepQuery : false
  };
}

function pageName() {
  return (state.tab && state.tab.hostname) || "page";
}

function download(content, filename, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

$("export-json").addEventListener("click", () => {
  $("export-menu").classList.add("hidden");
  if (!state.tab) return;
  const report = TI.export.buildReport(state.tab, currentSettings());
  download(TI.export.toJSON(report), "tag-inspector-" + pageName() + ".json", "application/json");
});

$("export-csv").addEventListener("click", () => {
  $("export-menu").classList.add("hidden");
  if (!state.tab) return;
  const report = TI.export.buildReport(state.tab, currentSettings());
  download(TI.export.toCSV(report), "tag-inspector-" + pageName() + ".csv", "text/csv");
});

$("export-md").addEventListener("click", () => {
  $("export-menu").classList.add("hidden");
  if (!state.tab) return;
  const report = TI.export.buildReport(state.tab, currentSettings());
  download(TI.export.toMarkdown(report), "tag-inspector-" + pageName() + ".md", "text/markdown");
});

$("copy-ids").addEventListener("click", () => {
  copy(TI.export.allIds(state.tab).join("\n"));
  $("export-menu").classList.add("hidden");
});

$("export-audit").addEventListener("click", async () => {
  if (!state.tab || !state.tab.hostname) return;
  const resp = await browser.runtime.sendMessage({ type: "get-audit", hostname: state.tab.hostname });
  const audit = resp && resp.audit;
  if (!audit) return;
  let md = "# Site audit — " + state.tab.hostname + "\n\n";
  Object.keys(audit.pages).sort().forEach((p) => {
    md += "## " + p + "\n";
    Object.keys(audit.pages[p].tags).forEach((k) => {
      const t = audit.pages[p].tags[k];
      md += "- " + k + " (" + t.status + "): " + t.ids.join(", ") + "\n";
    });
    md += "\n";
  });
  download(md, "site-audit-" + state.tab.hostname + ".md", "text/markdown");
  $("export-menu").classList.add("hidden");
});

/* ---------------- init ---------------- */

(async function init() {
  await initTheme();
  const settingsData = await browser.storage.local.get("settings");
  const lang = (settingsData.settings && settingsData.settings.language) || "auto";
  await TI.i18n.setLanguage(lang);
  TI.i18n.apply(document);
  await load();

  // Live updates: the background writes the per-tab snapshot to
  // storage.session on every observation; re-render from the change instead
  // of requiring a manual rescan.
  let liveTimer = null;
  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== "session" || !state.loaded || state.tabId == null) return;
    const change = changes["tab:" + state.tabId];
    if (!change) return;
    state.tab = change.newValue || null;
    if (liveTimer) return;
    liveTimer = setTimeout(() => {
      liveTimer = null;
      state.auditFetchedAt = 0;
      render();
    }, 150);
  });
})();
