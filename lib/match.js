/*
 * Tag Inspector — signature matching engine.
 *
 * Pure functions shared by the background (network layer) and the content
 * scripts (DOM layer). No browser APIs here; fully unit-testable in Node.
 */
(function (global) {
  "use strict";

  var TI = global.TI || {};
  global.TI = TI;
  TI.match = TI.match || {};

  var M = TI.match;

  /* ------------------------------------------------------------------ */
  /* URL helpers                                                        */
  /* ------------------------------------------------------------------ */

  var URL_RE =
    /^([a-z][a-z0-9+.-]*:)?(\/\/)?([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/i;

  /** Parse a URL into {scheme, host, path, query, fragment} without exceptions. */
  M.parseUrl = function (url) {
    if (typeof url !== "string" || url.length === 0 || url.length > 8192) {
      return null;
    }
    var m = URL_RE.exec(url);
    if (!m) return null;
    var authority = m[3] || "";
    var host = authority;
    var idx = authority.indexOf("@");
    if (idx !== -1) host = authority.slice(idx + 1);
    idx = host.indexOf(":");
    if (idx !== -1) host = host.slice(0, idx); // strip port
    return {
      scheme: (m[1] || "").replace(/:$/, ""),
      host: host.toLowerCase(),
      path: m[4] || "/",
      query: (m[5] || "").replace(/^\?/, ""),
      fragment: (m[6] || "").replace(/^#/, "")
    };
  };

  /** Parse a query string into a plain object (bounded at 200 keys). */
  M.parseQuery = function (qs) {
    var out = {};
    if (typeof qs !== "string" || !qs) return out;
    var parts = qs.split("&");
    for (var i = 0; i < parts.length && i < 200; i++) {
      var kv = parts[i];
      if (!kv) continue;
      var eq = kv.indexOf("=");
      var k = eq === -1 ? kv : kv.slice(0, eq);
      var v = eq === -1 ? "" : kv.slice(eq + 1);
      try {
        k = decodeURIComponent(k.replace(/\+/g, " "));
        v = decodeURIComponent(v.replace(/\+/g, " "));
      } catch (e) {
        /* malformed %-encoding: keep the raw value */
      }
      if (k.length <= 128 && v.length <= 2048) out[k] = v;
    }
    return out;
  };

  /* ------------------------------------------------------------------ */
  /* Host matching (same semantics as signatures host helpers)          */
  /* ------------------------------------------------------------------ */

  M.hostMatchesPattern = function (pattern, host) {
    if (typeof host !== "string" || typeof pattern !== "string") return false;
    if (pattern === "*") return true;
    if (pattern.indexOf("*") === -1) return host === pattern;
    var escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    var rx = new RegExp("^" + escaped.replace(/\*/g, "[^/?#]*") + "$", "i");
    return rx.test(host);
  };

  M.hostMatchesAny = function (patterns, host) {
    if (!Array.isArray(patterns)) return false;
    for (var i = 0; i < patterns.length; i++) {
      if (M.hostMatchesPattern(patterns[i], host)) return true;
    }
    return false;
  };

  /** hostSuffix list → host equals or ends with ".<suffix>". */
  M.hostInSuffixes = function (suffixes, host) {
    if (!Array.isArray(suffixes)) return false;
    for (var i = 0; i < suffixes.length; i++) {
      var s = suffixes[i];
      if (host === s || (s.charAt(0) === "." ? host.slice(-s.length) === s : host.endsWith("." + s))) {
        return true;
      }
    }
    return false;
  };

  /* ------------------------------------------------------------------ */
  /* Signature matching                                                 */
  /* ------------------------------------------------------------------ */

  /**
   * Match a network signature rule against a parsed URL.
   * Returns null or { rule, query }.
   */
  M.matchNetworkRule = function (sig, rule, parsedUrl) {
    if (!parsedUrl) return null;
    if (rule.host && !M.hostMatchesAny(rule.host, parsedUrl.host)) return null;
    if (rule.hostSuffix && !M.hostInSuffixes(rule.hostSuffix, parsedUrl.host)) return null;
    if (rule.path && !rule.path.test(parsedUrl.path)) return null;
    return { rule: rule, query: M.parseQuery(parsedUrl.query) };
  };

  /** Find the first matching network rule for a URL. */
  M.matchNetwork = function (sig, parsedUrl) {
    var rules = sig.network || [];
    for (var i = 0; i < rules.length; i++) {
      var hit = M.matchNetworkRule(sig, rules[i], parsedUrl);
      if (hit) return hit;
    }
    return null;
  };

  /**
   * Extract the tag ID from a URL (loader script or hit).
   * Order: explicit query params → idFromUrl regex → signature idPattern
   * against the full URL (bounded scan).
   */
  M.extractIdFromUrl = function (sig, parsedUrl, query) {
    if (!parsedUrl) return null;
    var e = {};
    // Find the network rule that matched, if any, for its extract hints.
    var net = M.matchNetwork(sig, parsedUrl);
    if (net) e = net.rule.extract || {};

    var candidates = [];
    var params = e.idParam ? [e.idParam] : e.idParams || [];
    for (var i = 0; i < params.length; i++) {
      var v = query[params[i]];
      if (v) candidates.push(v);
    }
    // Script-side idParam (e.g. TikTok sdkid)
    if (!candidates.length && query.id && sig.idPattern) {
      if (sig.idPattern.test(query.id)) candidates.push(query.id);
    }
    if (!candidates.length && e.idFromUrl) {
      var full = parsedUrl.path + "?" + parsedUrl.query;
      if (full.length <= 2048) {
        var m = e.idFromUrl.exec(full);
        if (m) candidates.push(m[1]);
      }
    }
    if (!candidates.length && sig.idPattern) {
      var scan = parsedUrl.query.length <= 2048 ? parsedUrl.query : "";
      if (scan) {
        var m2 = sig.idPattern.exec(scan);
        if (m2) candidates.push(m2[0]);
      }
    }
    // Filter by the tag's own idPattern where possible.
    var out = [];
    for (var j = 0; j < candidates.length; j++) {
      var c = String(candidates[j]);
      if (c.length >= 4 && c.length <= 64 && out.indexOf(c) === -1) out.push(c);
    }
    return out.length ? out[0] : null;
  };

  /** Generic "id=<something>" extraction from a query string. */
  M.genericIdFromQuery = function (query) {
    var v = query.id || query.gtmid || query.gtm_id || query.a || query.mid;
    if (typeof v === "string" && v.length >= 4 && v.length <= 64) return v;
    return null;
  };

  /**
   * Build webRequest URL filters from all signatures.
   * One narrow filter per tag network layer. `main_frame` reset is added
   * separately in the background.
   */
  M.buildWebRequestSpecs = function () {
    TI._urlFilterCache = null;
    var specs = [];
    var sigs = TI.signatures;
    for (var i = 0; i < sigs.length; i++) {
      var sig = sigs[i];
      var hosts = {};
      var paths = [];
      var rules = sig.network || [];
      var anyHost = false;
      for (var r = 0; r < rules.length; r++) {
        var rule = rules[r];
        var hs = rule.host || rule.hostSuffix || [];
        for (var h = 0; h < hs.length; h++) {
          hosts[hs[h]] = true;
        }
        // path -> RegExp for the filter matcher (first path is enough per host)
        if (rule.path) paths.push(rule.path.source);
      }
      var hostList = Object.keys(hosts);
      if (!hostList.length) continue;
      if (hostList.indexOf("*") !== -1) {
        anyHost = true;
      }
      // webRequest match patterns treat "*.host" and "host" as different
      // patterns, so both variants are needed for hostSuffix-style rules.
      var urls = [];
      hostList.forEach(function (h) {
        if (h === "*") return;
        urls.push("*://" + h + "/*");
        if (h.indexOf(".") !== -1) urls.push("*://*." + h + "/*");
      });
      var filter = {
        urls: urls,
        types: ["script", "image", "sub_frame", "xmlhttprequest", "beacon", "ping", "other"]
      };
      if (anyHost) {
        // GTM can be served first-party; match by path is impossible in a
        // static filter, so use <all_urls> for this tag but verify the path
        // in the listener before recording anything.
        filter.urls = ["<all_urls>"];
      }
      filter.tag = sig.key;
      filter.paths = paths;
      specs.push(filter);
    }
    // Merge identical url sets to reduce listener count.
    var merged = [];
    var seen = {};
    for (var s = 0; s < specs.length; s++) {
      var key = specs[s].urls.join(",");
      if (seen[key]) {
        // Append paths to the existing spec for this URL set.
        for (var p = 0; p < specs[s].paths.length; p++) {
          seen[key].paths.push(specs[s].paths[p]);
        }
        seen[key].tags.push(specs[s].tag);
      } else {
        specs[s].tags = [specs[s].tag];
        merged.push(specs[s]);
        seen[key] = specs[s];
      }
    }
    return merged;
  };

  /**
   * Given a URL, return array of { sigKey, rule } network matches across ALL
   * signatures. Fast enough for one request per call.
   */
  M.matchAllNetwork = function (parsedUrl, onlyKeys) {
    var out = [];
    var allow = null;
    if (Array.isArray(onlyKeys) && onlyKeys.length) {
      allow = {};
      for (var a = 0; a < onlyKeys.length; a++) allow[onlyKeys[a]] = true;
    }
    var sigs = TI.signatures;
    for (var i = 0; i < sigs.length; i++) {
      // A listener registered for <all_urls> must only evaluate its own tags;
      // otherwise every request pays for the full signature set.
      if (allow && !allow[sigs[i].key]) continue;
      var net = M.matchNetwork(sigs[i], parsedUrl);
      if (net) out.push({ sig: sigs[i], rule: net.rule, query: net.query });
    }
    return out;
  };

  /* ------------------------------------------------------------------ */
  /* Script/DOM URL matching                                            */
  /* ------------------------------------------------------------------ */

  /** Match a signature's script rules against a parsed URL (loader detection). */
  M.matchScriptRules = function (sig, parsedUrl) {
    var rules = sig.script || [];
    for (var i = 0; i < rules.length; i++) {
      var rule = rules[i];
      if (rule.host && !M.hostMatchesAny(rule.host, parsedUrl.host)) continue;
      if (rule.pathRegex && !rule.pathRegex.test(parsedUrl.path)) continue;
      if (rule.queryRegex && !rule.queryRegex.test(parsedUrl.query)) continue;
      return rule;
    }
    return null;
  };

  /** Extract the loader ID from a matched script rule URL. */
  M.extractIdFromScriptUrl = function (sig, parsedUrl) {
    var query = M.parseQuery(parsedUrl.query);
    if (query.id && sig.idPattern.test(query.id)) return query.id;
    var rules = sig.script || [];
    for (var i = 0; i < rules.length; i++) {
      var r = rules[i];
      // tag-specific query param (e.g. TikTok sdkid)
      if (r.idParam && query[r.idParam] && sig.idPattern.test(query[r.idParam])) {
        return query[r.idParam];
      }
      // ID captured from the path itself (e.g. Hotjar /c/hotjar-<id>.js,
      // Clarity /tag/<id> — first capture group of pathRegex).
      if (r.pathRegex) {
        var m = r.pathRegex.exec(parsedUrl.path);
        if (m && m[1] && sig.idPattern.test(m[1])) return m[1];
      }
    }
    // noscript GTM: ?id=GTM-XXXX
    if (query.id && /[A-Z]{2,4}-/.test(query.id)) return query.id;
    return null;
  };

  /** Inline script scan: apply sig.inline regexes to text (bounded). */
  M.matchInline = function (sig, text) {
    var rx = sig.inline || [];
    var ids = [];
    for (var i = 0; i < rx.length; i++) {
      var m = rx[i].exec(text);
      if (m) {
        var id = m[1] || m[0];
        if (id && ids.indexOf(id) === -1) ids.push(id);
      }
    }
    return ids;
  };

  /* ------------------------------------------------------------------ */
  /* Node-require support for Vitest                                   */
  /* ------------------------------------------------------------------ */
  if (typeof module !== "undefined" && module.exports) {
    module.exports = TI;
  }
})(typeof globalThis !== "undefined" ? globalThis : typeof self !== "undefined" ? self : this);
