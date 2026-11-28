/*
 * Tag Inspector — options page.
 * Strict settings validation on import; every control persists through the
 * background's validated save-settings handler.
 */
import { initTheme } from "../lib/ui-common.js";

const $ = (id) => document.getElementById(id);

const SETTINGS_DEFAULTS = {
  theme: "system",
  language: "auto",
  badgeMode: "count",
  redactionEnabled: true,
  keepQuery: false,
  notFiredTimeoutMs: 5000,
  healthChecksEnabled: true,
  eventCap: 500,
  auditModeEnabled: false,
  auditHistorySize: 50,
  enabledTags: {}
};

function status(msg) {
  $("status").textContent = msg;
  setTimeout(() => {
    if ($("status").textContent === msg) $("status").textContent = "";
  }, 3000);
}

function clampInt(v, min, max, dflt) {
  const n = Math.round(Number(v));
  if (isNaN(n)) return dflt;
  return Math.min(max, Math.max(min, n));
}

/** Strict validation: unknown keys / wrong types are dropped. */
function validateSettings(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const out = Object.assign({}, SETTINGS_DEFAULTS);
  if (typeof input.theme === "string" && ["system", "light", "dark"].includes(input.theme)) out.theme = input.theme;
  if (typeof input.language === "string" && ["auto", "en", "bn"].includes(input.language)) out.language = input.language;
  if (typeof input.badgeMode === "string" && ["count", "none"].includes(input.badgeMode)) out.badgeMode = input.badgeMode;
  if (typeof input.redactionEnabled === "boolean") out.redactionEnabled = input.redactionEnabled;
  if (typeof input.keepQuery === "boolean") out.keepQuery = input.keepQuery;
  if (typeof input.healthChecksEnabled === "boolean") out.healthChecksEnabled = input.healthChecksEnabled;
  if (typeof input.auditModeEnabled === "boolean") out.auditModeEnabled = input.auditModeEnabled;
  if (typeof input.notFiredTimeoutMs === "number") out.notFiredTimeoutMs = clampInt(input.notFiredTimeoutMs, 1000, 60000, 5000);
  if (typeof input.eventCap === "number") out.eventCap = clampInt(input.eventCap, 50, 2000, 500);
  if (typeof input.auditHistorySize === "number") out.auditHistorySize = clampInt(input.auditHistorySize, 5, 500, 50);
  if (input.enabledTags && typeof input.enabledTags === "object" && !Array.isArray(input.enabledTags)) {
    const tags = {};
    Object.keys(input.enabledTags).forEach((k) => {
      if (typeof input.enabledTags[k] === "boolean") tags[k] = input.enabledTags[k];
    });
    out.enabledTags = tags;
  }
  return out;
}

async function load() {
  const data = await browser.storage.local.get("settings");
  const s = Object.assign({}, SETTINGS_DEFAULTS, data.settings || {});
  $("theme").value = s.theme;
  $("language").value = s.language;
  $("badge-mode").value = s.badgeMode;
  $("redaction").checked = s.redactionEnabled;
  $("strip-query").checked = !s.keepQuery;
  $("health-checks").checked = s.healthChecksEnabled;
  $("not-fired-timeout").value = Math.round(s.notFiredTimeoutMs / 1000);
  $("event-cap").value = s.eventCap;
  $("audit-history").value = s.auditHistorySize;

  // Tag toggles
  const wrap = $("tag-toggles");
  wrap.textContent = "";
  TI.signatures.forEach((sig) => {
    const label = document.createElement("label");
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = s.enabledTags[sig.key] !== false; // enabled by default
    cb.addEventListener("change", () => save());
    const span = document.createElement("span");
    span.textContent = sig.name;
    label.appendChild(cb);
    label.appendChild(span);
    label.dataset.tagKey = sig.key;
    wrap.appendChild(label);
  });
}

async function save() {
  const enabledTags = {};
  document.querySelectorAll("#tag-toggles label").forEach((label) => {
    const cb = label.querySelector("input");
    enabledTags[label.dataset.tagKey] = cb.checked;
  });
  const settings = {
    theme: $("theme").value,
    language: $("language").value,
    badgeMode: $("badge-mode").value,
    redactionEnabled: $("redaction").checked,
    keepQuery: !$("strip-query").checked,
    healthChecksEnabled: $("health-checks").checked,
    notFiredTimeoutMs: clampInt($("not-fired-timeout").value, 1, 60, 5) * 1000,
    eventCap: clampInt($("event-cap").value, 50, 2000, 500),
    auditModeEnabled: (await browser.storage.local.get("settings")).settings?.auditModeEnabled || false,
    auditHistorySize: clampInt($("audit-history").value, 5, 500, 50),
    enabledTags: enabledTags
  };
  const clean = validateSettings(settings);
  await browser.storage.local.set({ settings: clean });
  await initTheme();
  await TI.i18n.setLanguage(clean.language);
  TI.i18n.apply(document);
  status(TI.i18n.t("saved"));
}

/* Settings export / import */
$("export-settings").addEventListener("click", async () => {
  const data = await browser.storage.local.get("settings");
  const blob = new Blob([JSON.stringify(data.settings || {}, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "tag-inspector-settings.json";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
});

$("import-settings").addEventListener("click", () => $("import-file").click());

$("import-file").addEventListener("change", async (e) => {
  const file = e.target.files && e.target.files[0];
  // Reset so selecting the same file again fires `change`.
  e.target.value = "";
  if (!file) return;
  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    const clean = validateSettings(parsed);
    if (!clean) throw new Error("invalid");
    await browser.storage.local.set({ settings: clean });
    await load();
    status(TI.i18n.t("saved"));
  } catch (err) {
    status(TI.i18n.t("invalidSettings"));
  }
});

$("clear-all").addEventListener("click", async () => {
  await browser.runtime.sendMessage({ type: "clear-all-data" });
  status(TI.i18n.t("saved"));
});

["theme", "language", "badge-mode", "redaction", "strip-query", "health-checks", "not-fired-timeout", "event-cap", "audit-history"].forEach((id) => {
  $(id).addEventListener("change", save);
});

(async function init() {
  await initTheme();
  const data = await browser.storage.local.get("settings");
  const lang = (data.settings && data.settings.language) || "auto";
  await TI.i18n.setLanguage(lang);
  TI.i18n.apply(document);
  await load();
})();
