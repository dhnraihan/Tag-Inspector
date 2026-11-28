/*
 * Tag Inspector — value redaction.
 *
 * Pure functions. Everything arriving from pages is untrusted; redaction runs
 * BEFORE any value is stored, displayed, or exported.
 *
 * Default behaviour (per spec):
 *  - redact values whose key matches a sensitive-name list
 *    (cid, uid, user_id, external_id, em, ph, email, phone, fn, ln, ud[*] …)
 *  - strip query string + fragment from page URLs (toggleable)
 *  - truncate long values
 *  - never keep raw request bodies, only decoded + capped fields
 */
(function (global) {
  "use strict";

  var TI = global.TI || {};
  global.TI = TI;
  TI.redact = TI.redact || {};
  var R = TI.redact;

  /** Lower-case sensitive key fragments. Substring match, case-insensitive. */
  R.SENSITIVE_KEY_FRAGMENTS = [
    "cid",
    "uid",
    "user_id",
    "userid",
    "external_id",
    "externalid",
    "email",
    "phone",
    "first_name",
    "last_name",
    "firstname",
    "lastname",
    "address",
    "postal",
    "aadhar",
    "ssn",
    "token",
    "session",
    "authorization",
    "cookie",
    "password",
    "card",
    "iban"
  ];

  /** Short keys that must match EXACTLY (avoids false hits like "page" ⊃ "ge"). */
  R.SENSITIVE_KEY_EXACT = [
    "em",
    "ph",
    "fn",
    "ln",
    "ge",
    "ct",
    "st",
    "zip",
    "uid",
    "cid",
    "ssn"
  ];

  /** Keys that must ALWAYS be redacted regardless of settings (per spec: ud[*]). */
  R.ALWAYS_SENSITIVE_PREFIX = "ud";

  /** Test whether a key is sensitive. */
  R.isSensitiveKey = function (key) {
    if (typeof key !== "string" || !key) return false;
    var k = key.toLowerCase();
    // ud[*] (Meta advanced matching) is always sensitive.
    if (k === R.ALWAYS_SENSITIVE_PREFIX || k.indexOf(R.ALWAYS_SENSITIVE_PREFIX + "[") === 0) {
      return true;
    }
    if (R.SENSITIVE_KEY_EXACT.indexOf(k) !== -1) return true;
    for (var i = 0; i < R.SENSITIVE_KEY_FRAGMENTS.length; i++) {
      if (k.indexOf(R.SENSITIVE_KEY_FRAGMENTS[i]) !== -1) return true;
    }
    return false;
  };

  // Parameter keys whose value is a page URL: their query/fragment is
  // stripped too, otherwise a JSON export leaks the full page URL (search
  // terms, tokens, e-mails in query strings) even though the event URL is
  // clean.
  R.URL_KEY_RE = /^(dl|dr|dp|dpr|page|page_location|page_path|page_referrer|url|referrer|document_location|document_referrer|location|link)$/i;

  /**
   * Redact a decoded params object.
   * opts: { enabled (default true), maxLen (default 200), keepQuery }
   * Redacted values are replaced by "[redacted]"; keys stay visible so the
   * audit report can still show WHICH fields a tag sent.
   */
  R.redactParams = function (obj, opts) {
    var settings = opts || {};
    var enabled = settings.enabled !== false;
    var maxLen = settings.maxLen || 200;
    if (!obj || typeof obj !== "object") return obj;
    return R._walk(obj, 0, enabled, maxLen, settings.keepQuery === true);
  };

  R._walk = function (v, depth, enabled, maxLen, keepQuery) {
    if (depth > 4) return "[depth-limit]";
    if (v === null || v === undefined) return v;
    if (Array.isArray(v)) {
      var arr = [];
      for (var i = 0; i < v.length && i < 32; i++) {
        arr.push(R._walk(v[i], depth + 1, enabled, maxLen, keepQuery));
      }
      if (v.length > 32) arr.push("[" + (v.length - 32) + " more]");
      return arr;
    }
    if (typeof v === "object") {
      var out = {};
      var keys = Object.keys(v);
      for (var j = 0; j < keys.length && j < 64; j++) {
        var key = keys[j];
        if (enabled && R.isSensitiveKey(key)) {
          out[key] = "[redacted]";
        } else if (enabled && !keepQuery && R.URL_KEY_RE.test(key) && typeof v[key] === "string") {
          out[key] = R.redactUrl(v[key], { keepQuery: false });
        } else {
          out[key] = R._walk(v[key], depth + 1, enabled, maxLen, keepQuery);
        }
      }
      if (keys.length > 64) out["__more__"] = keys.length - 64;
      return out;
    }
    var s = String(v);
    if (s.length > maxLen) s = s.slice(0, maxLen) + "…";
    return s;
  };

  /**
   * Redact a URL for display/export: drop query string + fragment by default
   * (toggleable via opts.keepQuery). Host and path are kept so reports remain
   * useful without leaking personal page history.
   */
  R.redactUrl = function (url, opts) {
    if (typeof url !== "string" || !url) return url;
    var settings = opts || {};
    if (settings.keepQuery === true) return url;
    var hashIdx = url.indexOf("#");
    var qIdx = url.indexOf("?");
    var cut = -1;
    if (qIdx !== -1 && (hashIdx === -1 || qIdx < hashIdx)) cut = qIdx;
    else if (hashIdx !== -1) cut = hashIdx;
    if (cut === -1) return url;
    return url.slice(0, cut);
  };

  /**
   * Full per-tag redaction for display/export.
   * Returns a new object; does NOT mutate the stored state.
   */
  R.redactTagState = function (tagState, opts) {
    var settings = opts || {};
    var out = {
      key: tagState.key,
      ids: (tagState.ids || []).slice(),
      sources: (tagState.sources || []).slice(),
      status: tagState.status,
      hits: tagState.hits,
      firstSeen: tagState.firstSeen,
      lastSeen: tagState.lastSeen,
      warnings: (tagState.warnings || []).slice(),
      events: []
    };
    var evs = (tagState.events || []).slice(-50);
    for (var i = 0; i < evs.length; i++) {
      var e = evs[i];
      out.events.push({
        t: e.t,
        name: e.name,
        params: R.redactParams(e.params, settings),
        method: e.method,
        url: R.redactUrl(e.url, settings),
        statusCode: e.statusCode,
        frameId: e.frameId
      });
    }
    return out;
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = TI;
  }
})(typeof globalThis !== "undefined" ? globalThis : typeof self !== "undefined" ? self : this);
