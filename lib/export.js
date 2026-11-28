/*
 * Tag Inspector — audit report generators (JSON / CSV / Markdown).
 *
 * Pure functions over redacted tab snapshots. No browser APIs.
 */
(function (global) {
  "use strict";

  var TI = global.TI || {};
  global.TI = TI;
  TI.export = TI.export || {};
  var X = TI.export;

  var CATEGORY_ORDER = ["tag-manager", "analytics", "advertising", "session-replay"];

  function sigByKey() {
    var map = {};
    var sigs = (TI.signatures || []);
    for (var i = 0; i < sigs.length; i++) map[sigs[i].key] = sigs[i];
    return map;
  }

  /** Build the redacted report object for one tab. */
  X.buildReport = function (tab, opts) {
    var settings = opts || {};
    var sig = sigByKey();
    var tags = [];
    var keys = tab && tab.tags ? Object.keys(tab.tags) : [];
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      var t = tab.tags[key];
      var red = TI.redact.redactTagState(t, settings);
      var s = sig[key];
      tags.push({
        key: key,
        name: s ? s.name : key,
        category: s ? s.category : "other",
        ids: red.ids,
        sources: red.sources,
        status: red.status,
        hits: red.hits,
        firstSeen: red.firstSeen,
        lastSeen: red.lastSeen,
        warnings: red.warnings,
        events: red.events
      });
    }
    tags.sort(function (a, b) {
      var ca = CATEGORY_ORDER.indexOf(a.category);
      var cb = CATEGORY_ORDER.indexOf(b.category);
      if (ca !== cb) return (ca === -1 ? 99 : ca) - (cb === -1 ? 99 : cb);
      return a.name < b.name ? -1 : 1;
    });
    return {
      generator: "Tag Inspector",
      version:
        typeof browser !== "undefined" && browser.runtime && browser.runtime.getManifest
          ? browser.runtime.getManifest().version
          : "1.0.1",
      page: {
        url: TI.redact.redactUrl(tab && tab.url, settings),
        hostname: (tab && tab.hostname) || "",
        scannedAt: new Date().toISOString()
      },
      summary: TI.state.summary(tab),
      tags: tags
    };
  };

  X.toJSON = function (report) {
    return JSON.stringify(report, null, 2);
  };

  /**
   * CSV cell encoder. Besides quoting, this neutralises spreadsheet formula
   * injection: a cell starting with = + @ (or a non-numeric -) is prefixed
   * with an apostrophe so Excel/Sheets never execute page-supplied data.
   */
  function csvCell(v) {
    var s = v === null || v === undefined ? "" : String(v);
    var formula = /^[=+@\t\r]/.test(s) || (/^-/.test(s) && !/^-?\d+(\.\d+)?$/.test(s));
    if (formula) s = "'" + s;
    if (/[",\n\r]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  /** Markdown table cell: keep pipes inside a cell from breaking the table. */
  function mdCell(v) {
    var s = v === null || v === undefined ? "" : String(v);
    return s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
  }

  /** CSV export — one row per tag event (plus one per tag even with no events). */
  X.toCSV = function (report) {
    var head = [
      "page_url",
      "scanned_at",
      "tag_key",
      "tag_name",
      "category",
      "status",
      "ids",
      "sources",
      "hits",
      "event_name",
      "event_time",
      "event_method",
      "event_status",
      "warnings"
    ];
    var rows = [head.map(csvCell).join(",")];
    var tags = report.tags || [];
    for (var i = 0; i < tags.length; i++) {
      var t = tags[i];
      var base = [
        report.page.url,
        report.page.scannedAt,
        t.key,
        t.name,
        t.category,
        t.status,
        (t.ids || []).join(" "),
        (t.sources || []).join(" "),
        String(t.hits),
        "",
        "",
        "",
        "",
        (t.warnings || []).join("; ")
      ];
      rows.push(base.map(csvCell).join(","));
      var evs = (t.events || []).slice(0, 50);
      for (var e = 0; e < evs.length; e++) {
        var ev = evs[e];
        rows.push(
          [
            report.page.url,
            report.page.scannedAt,
            t.key,
            t.name,
            t.category,
            t.status,
            (t.ids || []).join(" "),
            (t.sources || []).join(" "),
            String(t.hits),
            ev.name || "",
            new Date(ev.t).toISOString(),
            ev.method || "",
            ev.statusCode === null || ev.statusCode === undefined ? "" : String(ev.statusCode),
            ""
          ]
            .map(csvCell)
            .join(",")
        );
      }
    }
    return rows.join("\r\n");
  };

  /** Markdown audit report (human-readable deliverable). */
  X.toMarkdown = function (report) {
    var L = [];
    L.push("# Tag Inspector — Page Audit");
    L.push("");
    L.push("- **Page:** `" + report.page.url + "`");
    L.push("- **Hostname:** `" + report.page.hostname + "`");
    L.push("- **Scanned at:** " + report.page.scannedAt);
    var s = report.summary || {};
    L.push(
      "- **Tags:** " + (s.total || 0) +
      " (" + (s.fired || 0) + " fired, " + (s.installed || 0) + " installed, " +
      (s.blocked || 0) + " blocked)"
    );
    L.push("");
    if (!report.tags.length) {
      L.push("_No tags detected._");
      return L.join("\n");
    }
    var cats = {};
    for (var i = 0; i < report.tags.length; i++) {
      var t = report.tags[i];
      (cats[t.category] = cats[t.category] || []).push(t);
    }
    Object.keys(cats).forEach(function (c) {
      L.push("## " + c);
      L.push("");
      L.push("| Tag | Status | IDs | Sources | Hits | Warnings |");
      L.push("| --- | --- | --- | --- | --- | --- |");
      cats[c].forEach(function (t) {
        L.push(
          "| " + mdCell(t.name) +
          " | " + mdCell(t.status) +
          " | " + (mdCell((t.ids || []).join(" ")) || "—") +
          " | " + (mdCell((t.sources || []).join(", ")) || "—") +
          " | " + mdCell(t.hits) +
          " | " + (mdCell((t.warnings || []).join("; ")) || "—") + " |"
        );
      });
      L.push("");
    });
    return L.join("\n");
  };

  /** "Copy all IDs" — flat unique list across tags. */
  X.allIds = function (tab) {
    var out = [];
    var tags = (tab && tab.tags) || {};
    Object.keys(tags).forEach(function (k) {
      tags[k].ids.forEach(function (id) {
        if (out.indexOf(id) === -1) out.push(id);
      });
    });
    return out;
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = TI;
  }
})(typeof globalThis !== "undefined" ? globalThis : typeof self !== "undefined" ? self : this);
