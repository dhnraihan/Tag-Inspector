/*
 * Tag Inspector — content script (isolated world, top frame only).
 *
 * 1. DOM scan: script[src], iframe[src], img[src], inline <script> text
 *    (capped at 300 KB each), <noscript> textContent.
 * 2. Re-scan on MutationObserver (debounced 1 s) and SPA navigations
 *    (pushState/replaceState hooks happen in the MAIN-world probe which
 *    relays via postMessage; we also listen to popstate/hashchange here).
 * 3. Relay: receives MAIN-world probe results via window.postMessage
 *    (validated event.source === window), normalizes them, and forwards
 *    to the background with browser.runtime.sendMessage.
 *
 * No innerHTML. Everything from the page is treated as untrusted.
 */
"use strict";

(function () {
  if (window.__tagInspectorContentLoaded) return;
  window.__tagInspectorContentLoaded = true;

  var INLINE_CAP = 300 * 1024; // 300 KB per inline script
  var INLINE_BUDGET = 2 * 1024 * 1024; // total inline text per scan

  // Findings already forwarded for this page load. The MutationObserver
  // re-scans on every DOM burst; without this each re-scan re-sent every
  // tag and caused a storage read-modify-write per message.
  var sent = Object.create(null);
  // Inline <script> elements already scanned: their text does not change,
  // so re-reading 300 KB scripts on each re-scan is wasted work.
  var scannedInline = typeof WeakSet === "function" ? new WeakSet() : null;

  function sendOnce(obs) {
    var key = obs.type + "|" + (obs.tag || "") + "|" + (obs.id == null ? "" : obs.id) + "|" + (obs.detail || "");
    if (sent[key]) return;
    sent[key] = true;
    send(obs);
  }

  /* ---------------- DOM scan ---------------- */

  function scanAll() {
    var t = Date.now();
    // script[src]
    var scripts = document.querySelectorAll("script[src]");
    for (var i = 0; i < scripts.length && i < 500; i++) {
      scanUrlElement(scripts[i], "src", "script", t);
    }
    // iframe[src]
    var frames = document.querySelectorAll("iframe[src]");
    for (var f = 0; f < frames.length && f < 200; f++) {
      scanUrlElement(frames[f], "src", "dom", t);
    }
    // img[src]
    var imgs = document.querySelectorAll("img[src]");
    for (var g = 0; g < imgs.length && g < 500; g++) {
      scanUrlElement(imgs[g], "src", "dom", t);
    }
    // <noscript> textContent (GTM noscript iframe URL is plain text)
    var nos = document.querySelectorAll("noscript");
    for (var n = 0; n < nos.length && n < 50; n++) {
      scanText(nos[n].textContent, "dom", t);
    }
    // inline <script> text (no src)
    var inline = document.querySelectorAll("script:not([src])");
    var budget = INLINE_BUDGET;
    for (var s = 0; s < inline.length && s < 300 && budget > 0; s++) {
      var el = inline[s];
      if (scannedInline) {
        if (scannedInline.has(el)) continue;
        scannedInline.add(el);
      }
      var text = el.textContent;
      if (!text || text.length > INLINE_CAP || text.length > budget) continue;
      budget -= text.length;
      scanText(text, "script", t);
    }
  }

  function scanUrlElement(el, attr, kind, t) {
    var src = el.getAttribute(attr);
    if (!src || src.length > 4096) return;
    var url = normalizeUrl(src);
    if (!url) return;
    reportScriptUrl(url, kind, t);
  }

  function scanText(text, kind, t) {
    if (!text || text.length > INLINE_CAP) return;
    var sigs = TI.signatures;
    for (var i = 0; i < sigs.length; i++) {
      var sig = sigs[i];
      var inline = sig.inline || [];
      for (var j = 0; j < inline.length; j++) {
        var m = inline[j].exec(text);
        if (m && m[1]) {
          sendOnce({
            type: "dom-found",
            tag: sig.key,
            id: String(m[1]).slice(0, 100),
            detail: "inline-script",
            t: t
          });
        }
      }
      // GTM noscript: /ns.html?id=GTM-XXXX (plain text in <noscript>)
      if (sig.key === "gtm" && /ns\.html\?id=/.test(text)) {
        var mm = /ns\.html\?id=(GTM-[A-Z0-9]{4,10})/.exec(text);
        if (mm) {
          sendOnce({
            type: "dom-found",
            tag: sig.key,
            id: mm[1],
            detail: "noscript-iframe",
            t: t
          });
        }
      }
    }
  }

  function normalizeUrl(src) {
    try {
      // resolve relative URLs
      return new URL(src, location.href).href;
    } catch (e) {
      return null;
    }
  }

  function reportScriptUrl(url, kind, t) {
    var parsed = TI.match.parseUrl(url);
    if (!parsed) return;
    var sigs = TI.signatures;
    for (var i = 0; i < sigs.length; i++) {
      var sig = sigs[i];
      var rule = TI.match.matchScriptRules(sig, parsed);
      if (!rule) continue;
      var id = TI.match.extractIdFromScriptUrl(sig, parsed);
      sendOnce({
        type: kind === "script" ? "script-found" : "dom-found",
        tag: sig.key,
        id: id,
        detail: kind,
        t: t
      });
    }
  }

  /* ---------------- Relay to background ---------------- */

  function send(obs) {
    if (!obs || typeof obs.type !== "string") return;
    browser.runtime.sendMessage({ type: "obs", obs: obs }).catch(function () {
      /* background not ready — next probe will re-report */
    });
  }

  /* ---------------- MAIN-world probe relay ---------------- */

  // The page controls the MAIN-world relay (see DECISIONS D20). Cap how often
  // page-supplied messages can trigger background storage writes / DOM scans,
  // so one hostile page cannot turn them into a CPU or storage amplifier.
  var probeWindowStart = 0;
  var probeWindowCount = 0;
  function probeBudgetOk() {
    var now = Date.now();
    if (now - probeWindowStart > 1000) {
      probeWindowStart = now;
      probeWindowCount = 0;
    }
    probeWindowCount += 1;
    return probeWindowCount <= 20;
  }

  var spaTimer = null;

  function onProbeMessage(ev) {
    // Only accept same-origin messages from our own probe.
    if (ev.source !== window) return;
    var msg = ev.data;
    if (!msg || typeof msg !== "object" || msg.__tagInspectorProbe !== true) return;
    // Validate shape strictly; cap lengths.
    if (msg.spa === "pushState" || msg.spa === "replaceState" || msg.spa === "popstate") {
      // SPA navigation: the URL changed without a reload. Coalesce bursts
      // (frameworks call replaceState on every scroll) into one re-scan now
      // and one after the framework has had time to inject its tags.
      if (spaTimer) return;
      spaTimer = setTimeout(function () {
        spaTimer = null;
        scanAll();
        setTimeout(scanAll, 1000);
      }, 100);
      return;
    }
    if (!probeBudgetOk()) return;
    var keys = Array.isArray(msg.gtmKeys)
      ? msg.gtmKeys
          .filter(function (k) {
            return typeof k === "string" && k.length <= 64;
          })
          .slice(0, 50)
      : [];
    // Send globals and GTM keys together: the background needs both to
    // classify google_tag_manager["G-…"] keys, and one message means another
    // tab cannot interleave with stale keys.
    if ((msg.globals && typeof msg.globals === "object") || keys.length) {
      browser.runtime
        .sendMessage({
          type: "page-probe-globals",
          globals: msg.globals && typeof msg.globals === "object" ? msg.globals : {},
          gtmKeys: keys
        })
        .catch(function () {});
    }
    if (msg.datalayer && typeof msg.datalayer === "object") {
      var name = typeof msg.datalayer.name === "string" ? msg.datalayer.name.slice(0, 64) : "dataLayer";
      var entries = Array.isArray(msg.datalayer.entries) ? msg.datalayer.entries.slice(0, 200) : [];
      browser.runtime
        .sendMessage({
          type: "datalayer",
          datalayer: { name: name, entries: entries }
        })
        .catch(function () {});
    }
  }
  window.addEventListener("message", onProbeMessage, false);

  /* ---------------- SPA / navigation re-scan ---------------- */

  window.addEventListener("popstate", function () {
    scanAll();
  });
  window.addEventListener("hashchange", function () {
    scanAll();
  });

  var scanTimer = null;
  var observer = new MutationObserver(function () {
    if (scanTimer) return;
    scanTimer = setTimeout(function () {
      scanTimer = null;
      scanAll();
    }, 1000);
  });

  function startObserving() {
    observer.observe(document.documentElement || document, { childList: true, subtree: true });
  }

  // Initial scan (idle: document is ready at document_idle).
  scanAll();
  startObserving();

  // Rescan request from the popup (via background tabs.sendMessage).
  browser.runtime.onMessage.addListener(function (msg) {
    if (msg && msg.type === "rescan") {
      scanAll();
      window.dispatchEvent(new CustomEvent("__tagInspectorProbeNow")); // probe re-runs
      return Promise.resolve({ ok: true });
    }
    return false;
  });
})();
