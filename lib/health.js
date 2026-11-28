/*
 * Tag Inspector — health checks (pure functions, unit tested).
 *
 * Each check takes (tab, settings) and returns a list of
 * { tagKey?: string, level: "warning"|"info", code: string, message: string }
 * items. Messages are i18n keys + fallback text; the popup resolves them.
 */
(function (global) {
  "use strict";

  var TI = global.TI || {};
  global.TI = TI;
  TI.health = TI.health || {};
  var H = TI.health;

  function pushItem(out, item) {
    out.push(item);
  }

  /**
   * Consent Mode signal decoding.
   * gcs= is a 3-char code: G1[0|1][0|1] where char2 = analytics_storage
   * and char3 = ad_storage. G100 = both denied, G111 = both granted.
   * TODO(verify) exact bit order against official docs.
   */
  H.decodeConsentCode = function (code) {
    if (typeof code !== "string" || code.length !== 4) return null;
    var m = /^G1([01])([01])$/.exec(code);
    if (!m) return null;
    // Observed in practice: G1 followed by two bits. Vendor docs treat G100 as
    // "denied everything". We map position 2 -> ad_storage, position 3 ->
    // analytics_storage and mark the mapping as TODO(verify).
    var ad = m[1] === "1";
    var an = m[2] === "1";
    return { ad_storage: ad ? "granted" : "denied", analytics_storage: an ? "granted" : "denied" };
  };

  /**
   * All checks. settings: {
   *   notFiredTimeoutMs (default 5000), healthChecksEnabled (default true)
   * }
   */
  H.runAll = function (tab, settings) {
    var out = [];
    if (!tab || !tab.tags) return out;
    var s = settings || {};
    if (s.healthChecksEnabled === false) return out;
    var notFiredMs = typeof s.notFiredTimeoutMs === "number" ? s.notFiredTimeoutMs : 5000;
    var now = Date.now();

    var keys = Object.keys(tab.tags);
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      var t = tab.tags[key];

      // 1. Blocked requests
      if (t.status === "blocked") {
        pushItem(out, {
          tagKey: key,
          level: "warning",
          code: "blocked-request",
          messageKey: "healthBlockedRequest",
          message: "Requests for this tag were blocked (tracking protection or content blocker)."
        });
      }

      // 2. Installed but not fired within N seconds
      if (t.status === "installed" && now - t.firstSeen > notFiredMs) {
        pushItem(out, {
          tagKey: key,
          level: "warning",
          code: "not-fired",
          messageKey: "healthNotFired",
          message: "Installed but no tracking hit was seen within " + Math.round(notFiredMs / 1000) + "s (consent, blocker, or invalid configuration)."
        });
      }

      // 3. Duplicate page-view events for same ID within 2 s
      var pv = [];
      for (var e = 0; e < t.events.length; e++) {
        var ev = t.events[e];
        if (/page_view|pageview|pv/i.test(ev.name || "")) pv.push(ev);
      }
      pv.sort(function (a, b) {
        return a.t - b.t;
      });
      for (var p = 1; p < pv.length; p++) {
        if (pv[p].t - pv[p - 1].t < 2000) {
          pushItem(out, {
            tagKey: key,
            level: "warning",
            code: "duplicate-pageview",
            messageKey: "healthDuplicatePageview",
            message: "Duplicate page-view events within 2s — check for double initialisation."
          });
          break;
        }
      }

      // 4. Same ID loaded through more than one mechanism
      var multiMech = t.sources.length >= 3; // script + dom + network etc.
      if (multiMech) {
        pushItem(out, {
          tagKey: key,
          level: "info",
          code: "multi-mechanism",
          messageKey: "healthMultiMechanism",
          message: "This tag was detected via multiple mechanisms (" + t.sources.join(", ") + "). Check for double loading."
        });
      }

      // 5. Legacy Universal Analytics
      if (key === "ua") {
        pushItem(out, {
          tagKey: key,
          level: "warning",
          code: "legacy-ua",
          messageKey: "healthLegacyUa",
          message: "Legacy Universal Analytics is deprecated and no longer collects data."
        });
      }

      // 6. Consent signal denied storage (GA4)
      if (key === "ga4") {
        for (var g = 0; g < t.events.length; g++) {
          var p2 = t.events[g].params || {};
          var code2 = p2.gcs || p2._gcs || (p2.query && p2.query.gcs);
          var dec = H.decodeConsentCode(String(code2 || ""));
          if (dec && (dec.ad_storage === "denied" || dec.analytics_storage === "denied")) {
            pushItem(out, {
              tagKey: key,
              level: "warning",
              code: "consent-denied",
              messageKey: "healthConsentDenied",
              message: "Consent Mode signal shows denied storage (gcs=" + code2 + ")."
            });
            break;
          }
        }
      }
    }

    // 7. Multiple GTM containers on one page (info)
    var gtmTags = Object.keys(tab.tags).filter(function (k) {
      return k === "gtm" && tab.tags[k].ids.length > 1;
    });
    gtmTags.forEach(function (k) {
      pushItem(out, {
        tagKey: k,
        level: "info",
        code: "multi-gtm",
        messageKey: "healthMultiGtm",
        message: "Multiple GTM containers on this page: " + tab.tags[k].ids.join(", ")
      });
    });

    // Site-level: same pixel initialised twice (two distinct "init" inline ids
    // for the same tag key is already handled by multi-mechanism; here we
    // check two identical tags with different IDs where one is a duplicate).
    Object.keys(tab.tags).forEach(function (k) {
      var t = tab.tags[k];
      if (t.ids.length > 1 && (t.sources.indexOf("global") !== -1 || t.sources.indexOf("script") !== -1)) {
        pushItem(out, {
          tagKey: k,
          level: "info",
          code: "multi-id",
          messageKey: "healthMultiId",
          message: "More than one ID initialised for this tag: " + t.ids.join(", ")
        });
      }
    });

    return out;
  };

  /**
   * Group checks by tagKey and attach warnings onto shallow TagState copies.
   * Deep-cloning the whole tab here made every popup render (including each
   * search keystroke) copy the dataLayer and all events.
   */
  H.attach = function (tab, checks) {
    var src = tab || {};
    var out = Object.assign({}, src);
    out.tags = {};
    var tags = src.tags || {};
    Object.keys(tags).forEach(function (k) {
      var t = tags[k];
      out.tags[k] = {
        key: t.key,
        ids: t.ids,
        sources: t.sources,
        status: t.status,
        hits: t.hits,
        firstSeen: t.firstSeen,
        lastSeen: t.lastSeen,
        events: t.events,
        warnings: []
      };
    });
    (checks || []).forEach(function (c) {
      if (c.tagKey && out.tags[c.tagKey]) {
        // Store the i18n key; the popup falls back to the English text.
        out.tags[c.tagKey].warnings.push(c.messageKey || c.message);
      }
    });
    return out;
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = TI;
  }
})(typeof globalThis !== "undefined" ? globalThis : typeof self !== "undefined" ? self : this);
