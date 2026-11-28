/*
 * Tag Inspector — MAIN-world probe.
 *
 * Runs at document_start in the top frame of the page's origin. Inspects JS
 * globals (which is only possible in the MAIN world), serializes a read-only
 * dataLayer snapshot, and pushes results to the isolated content script via
 * window.postMessage. The probe itself MUST NOT send messages to the
 * background (it has no access to browser.*).
 *
 * Probes at 0 / 1.5 / 4 / 10 s and on load, plus SPA pushState/replaceState.
 */
(function () {
  if (window.__tagInspectorProbe) return;
  window.__tagInspectorProbe = true;

  var DATA_LAYER_MAX_ENTRIES = 200;
  var DEPTH_MAX = 4;
  var VALUE_MAX = 200;

  function safeStringifyValue(v, depth) {
    try {
      if (v === null || v === undefined) return v;
      var t = typeof v;
      if (t === "string") return v.length > VALUE_MAX ? v.slice(0, VALUE_MAX) + "…" : v;
      if (t === "number" || t === "boolean") return v;
      if (t === "function") return "[function]";
      // gtag() passes Arguments objects — convert to Array.
      if (typeof Array.from === "function" && typeof v.length === "number" && typeof v !== "string" && v.length <= 1024) {
        var arr = Array.from(v);
        if (depth >= DEPTH_MAX) return "[depth-limit]";
        var out = [];
        for (var i = 0; i < arr.length && i < 32; i++) out.push(safeStringifyValue(arr[i], depth + 1));
        if (arr.length > 32) out.push("[" + (arr.length - 32) + " more]");
        return out;
      }
      if (depth >= DEPTH_MAX) return "[depth-limit]";
      if (t === "object") {
        if (typeof Error.prototype.toString === "function" && v instanceof Error) {
          return "[error] " + String(v.message || v).slice(0, VALUE_MAX);
        }
        var keys = Object.keys(v);
        var o = {};
        for (var k = 0; k < keys.length && k < 64; k++) o[keys[k]] = safeStringifyValue(v[keys[k]], depth + 1);
        if (keys.length > 64) o["__more__"] = keys.length - 64;
        return o;
      }
      return String(v);
    } catch (e) {
      return "[unserializable]";
    }
  }

  function findGtmKeys() {
    // google_tag_manager is an object keyed by container name.
    var keys = [];
    try {
      var gtm = window.google_tag_manager;
      if (gtm && typeof gtm === "object") {
        var gkeys = Object.keys(gtm);
        for (var i = 0; i < gkeys.length && i < 50; i++) {
          if (/^(GTM-|G-|AW-)[A-Za-z0-9_-]{4,64}$/.test(gkeys[i])) keys.push(gkeys[i]);
        }
      }
    } catch (e) {
      /* cross-origin or inaccessible */
    }
    return keys;
  }

  function probeGlobals() {
    var names = [
      "google_tag_manager",
      "dataLayer",
      "gtag",
      "fbq",
      "_fbq",
      "ttq",
      "TiktokAnalyticsObject",
      "hj",
      "clarity",
      "pintrk",
      "twq",
      "uetq",
      "UET",
      "lintrk",
      "GoogleAnalyticsObject",
      "ga"
    ];
    var out = {};
    for (var i = 0; i < names.length; i++) {
      try {
        if (typeof window[names[i]] !== "undefined") out[names[i]] = true;
      } catch (e) {
        /* ignore */
      }
    }
    // LinkedIn arrays use obfuscated global names: *linkedin*data_partner_ids
    try {
      var gk = Object.keys(window);
      for (var j = 0; j < gk.length && j < 300; j++) {
        if (/linkedin.*data_partner_ids|linkedin.*partner_id/i.test(gk[j])) {
          out[gk[j]] = true;
          break;
        }
      }
    } catch (e) {
      /* ignore */
    }
    return out;
  }

  function dataLayerName() {
    // GTM allows a custom dataLayer name via ?l=<name> in the loader URL.
    try {
      var scripts = document.querySelectorAll('script[src*="gtm.js"]');
      for (var i = 0; i < scripts.length; i++) {
        var src = scripts[i].getAttribute("src") || "";
        var m = /[?&]l=([A-Za-z_$][A-Za-z0-9_$]*)/.exec(src);
        if (m) return m[1];
      }
    } catch (e) {
      /* ignore */
    }
    return "dataLayer";
  }

  function serializeDataLayer() {
    var name = dataLayerName();
    var entries = [];
    try {
      var dl = window[name];
      if (Array.isArray(dl)) {
        var start = Math.max(0, dl.length - DATA_LAYER_MAX_ENTRIES);
        for (var i = start; i < dl.length; i++) {
          entries.push(safeStringifyValue(dl[i], 0));
        }
        return { name: name, entries: entries };
      }
      return { name: name, entries: [] };
    } catch (e) {
      return { name: name, entries: [] };
    }
  }

  function post(msg) {
    try {
      msg.__tagInspectorProbe = true;
      window.postMessage(msg, window.location.origin);
    } catch (e) {
      /* cross-origin */
    }
  }

  function runProbe() {
    post({ gtmKeys: findGtmKeys(), globals: probeGlobals(), datalayer: serializeDataLayer() });
  }

  [0, 1500, 4000, 10000].forEach(function (delay) {
    setTimeout(runProbe, delay);
  });

  window.addEventListener("load", runProbe);

  // SPA hook: wrap pushState/replaceState so the content script can re-scan.
  try {
    var origPush = history.pushState;
    var origReplace = history.replaceState;
    history.pushState = function () {
      var r = origPush.apply(this, arguments);
      post({ spa: "pushState" });
      return r;
    };
    history.replaceState = function () {
      var r = origReplace.apply(this, arguments);
      post({ spa: "replaceState" });
      return r;
    };
  } catch (e) {
    /* history frozen */
  }

  // Re-probe on demand (rescan from popup).
  window.addEventListener("__tagInspectorProbeNow", function () {
    runProbe();
  });
})();
