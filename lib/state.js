/*
 * Tag Inspector — per-tab tag state model and merge logic.
 *
 * Pure functions: (state, observation) -> newState. The background keeps the
 * authoritative state in browser.storage.session (so it survives event-page
 * unloads) and serializes read-modify-write cycles through a promise queue.
 *
 * TagState = {
 *   key, ids: string[], sources: ("script"|"dom"|"global"|"network")[],
 *   status: "installed" | "fired" | "blocked",
 *   hits, firstSeen, lastSeen,
 *   events: [{ t, name, params, method, url, statusCode, frameId }],
 *   warnings: string[]
 * }
 */
(function (global) {
  "use strict";

  var TI = global.TI || {};
  global.TI = TI;
  TI.state = TI.state || {};

  var S = TI.state;

  /* Caps required by the spec. */
  S.MAX_EVENTS_PER_TAB = 500;
  S.MAX_IDS_PER_TAG = 50;
  S.MAX_VALUE_LEN = 200;

  function now() {
    return Date.now();
  }

  function pushUnique(list, value, cap) {
    if (typeof value !== "string" || !value) return list;
    var i = list.indexOf(value);
    if (i !== -1) return list;
    list.push(value);
    if (cap && list.length > cap) list.splice(0, list.length - cap);
    return list;
  }

  function truncate(v) {
    if (typeof v === "string" && v.length > S.MAX_VALUE_LEN) {
      return v.slice(0, S.MAX_VALUE_LEN) + "…";
    }
    return v;
  }

  /** URL as it is stored in events (truncated); used to correlate responses. */
  S.clipUrl = function (url) {
    return truncate(url);
  };

  /** Fresh tag state. */
  S.newTag = function (key, t) {
    t = t || now();
    return {
      key: key,
      ids: [],
      sources: [],
      status: "installed",
      hits: 0,
      firstSeen: t,
      lastSeen: t,
      events: [],
      warnings: []
    };
  };

  /** Empty tab state. */
  S.newTab = function () {
    return {
      url: null,
      hostname: null,
      firstLoadAt: null,
      lastActivity: 0,
      tags: {}, // key -> TagState
      dataLayer: {
        name: "dataLayer",
        entries: [],
        note: null
      },
      consent: null,
      globalsSeen: {},
      seq: 0
    };
  };

  /** Observation types:
   *  {type:"script-found", tag, id?, source:"script", frameId?, t}
   *  {type:"dom-found",   tag, id?, detail?, t}
   *  {type:"global-found", tag, id?, globalName, t}
   *  {type:"network-hit", tag, id?, event? {name, params, method, url, statusCode, frameId}, t}
   *  {type:"network-error", tag, url, error, t}
   *  {type:"datalayer", name, entries, t}
   *  {type:"globals", map, t}
   *
   * Mutates and returns `tab`. Callers own the object (the background always
   * passes the copy returned by storage.session.get) — cloning here made
   * every beacon an O(state) JSON round-trip.
   */
  S.applyObservation = function (tab, obs) {
    if (!tab || !obs || typeof obs.type !== "string") return tab;
    if (!tab.tags) {
      var fresh = S.newTab();
      for (var k in fresh) tab[k] = fresh[k];
    }
    tab.lastActivity = obs.t || now();

    switch (obs.type) {
      case "page-info":
        tab.url = obs.url || tab.url;
        tab.hostname = obs.hostname || tab.hostname;
        tab.firstLoadAt = obs.t || tab.firstLoadAt;
        break;

      case "script-found":
      case "dom-found":
        S._markSeen(tab, obs, obs.source || (obs.type === "script-found" ? "script" : "dom"));
        break;

      case "global-found":
        S._markSeen(tab, obs, "global");
        if (obs.globalName) tab.globalsSeen[obs.globalName] = true;
        break;

      case "network-hit":
        S._markSeen(tab, obs, "network");
        var tag = S._tag(tab, obs.tag, obs.t);
        tag.status = "fired";
        tag.hits += 1;
        if (obs.event) {
          var e = {
            t: obs.t || now(),
            name: truncate(obs.event.name || ""),
            params: S.sanitizeParams(obs.event.params),
            method: obs.event.method || "",
            url: truncate(obs.event.url || ""),
            statusCode: obs.event.statusCode || null,
            frameId: obs.event.frameId != null ? obs.event.frameId : null
          };
          tag.events.push(e);
          // Global event cap per tab: compute across all tags.
          var total = S._totalEvents(tab);
          if (total > S.MAX_EVENTS_PER_TAB) {
            S._trimEvents(tab, S.MAX_EVENTS_PER_TAB);
          }
        }
        break;

      case "network-error":
        var tag2 = S._tag(tab, obs.tag, obs.t);
        if (obs.url) {
          tag2.events.push({
            t: obs.t || now(),
            name: "request-blocked",
            params: { error: truncate(String(obs.error || "")) },
            method: obs.method || "",
            url: truncate(obs.url),
            statusCode: null,
            frameId: obs.frameId != null ? obs.frameId : null
          });
        }
        tag2.status = "blocked";
        // Blocked/retried requests must obey the same global event cap as
        // successful hits; a page polling a blocked endpoint used to grow
        // this list without bound.
        if (S._totalEvents(tab) > S.MAX_EVENTS_PER_TAB) {
          S._trimEvents(tab, S.MAX_EVENTS_PER_TAB);
        }
        break;

      case "datalayer":
        tab.dataLayer = {
          name: typeof obs.name === "string" ? obs.name.slice(0, 64) : "dataLayer",
          entries: S.sanitizeEntries(obs.entries),
          note: null
        };
        break;

      case "globals":
        tab.globalsSeen = {};
        var keys = Object.keys(obs.map || {});
        for (var g = 0; g < keys.length && g < 100; g++) tab.globalsSeen[keys[g]] = true;
        break;

      default:
        break;
    }
    tab.seq += 1;
    return tab;
  };

  S._tag = function (tab, key, t) {
    var tag = tab.tags[key];
    if (!tag) {
      tag = S.newTag(key, t);
      tab.tags[key] = tag;
    }
    if (t) {
      tag.lastSeen = t;
    }
    return tag;
  };

  S._markSeen = function (tab, obs, source) {
    var tag = S._tag(tab, obs.tag, obs.t);
    if (source && tag.sources.indexOf(source) === -1) tag.sources.push(source);
    if (obs.id) S._addId(tag, obs.id);
  };

  S._addId = function (tag, id) {
    id = String(id);
    if (id.length < 2 || id.length > 100) return;
    pushUnique(tag.ids, id, S.MAX_IDS_PER_TAG);
  };

  S._totalEvents = function (tab) {
    var n = 0;
    for (var k in tab.tags) n += tab.tags[k].events.length;
    return n;
  };

  S._trimEvents = function (tab, cap) {
    // Remove oldest events across tags until at or under cap.
    var flat = [];
    for (var k in tab.tags) {
      var evs = tab.tags[k].events;
      for (var i = 0; i < evs.length; i++) flat.push({ key: k, i: i, t: evs[i].t });
    }
    flat.sort(function (a, b) {
      return a.t - b.t;
    });
    var excess = flat.length - cap;
    var byKey = {};
    for (var f = 0; f < excess; f++) {
      var item = flat[f];
      byKey[item.key] = (byKey[item.key] || 0) + 1;
    }
    for (var kk in byKey) {
      tab.tags[kk].events.splice(0, byKey[kk]);
    }
  };

  /** Drop the oldest events until at most `max` remain (quota recovery). */
  S.trimTo = function (tab, max) {
    if (tab) S._trimEvents(tab, max);
    return tab;
  };

  /**
   * Shrink an over-quota tab state so the write can be retried once.
   * Returns the same object (mutated).
   */
  S.makeRoom = function (tab) {
    if (!tab) return tab;
    S._trimEvents(tab, 100);
    if (tab.dataLayer && Array.isArray(tab.dataLayer.entries) && tab.dataLayer.entries.length > 20) {
      tab.dataLayer.entries = tab.dataLayer.entries.slice(-20);
    }
    return tab;
  };

  /** Deep-sanitize an object: bounded depth, capped array sizes, string truncation. */
  S.sanitizeParams = function (obj, depth) {
    return S._sanitize(obj, depth || 0);
  };

  S._sanitize = function (v, depth) {
    if (depth > 4) return "[depth-limit]";
    if (v === null || v === undefined) return v;
    var t = typeof v;
    if (t === "string" || t === "number" || t === "boolean") return truncate(v);
    if (Array.isArray(v)) {
      var out = [];
      for (var i = 0; i < v.length && i < 32; i++) out.push(S._sanitize(v[i], depth + 1));
      if (v.length > 32) out.push("[" + (v.length - 32) + " more]");
      return out;
    }
    if (t === "object") {
      var o = {};
      var keys = Object.keys(v);
      for (var j = 0; j < keys.length && j < 64; j++) {
        o[keys[j]] = S._sanitize(v[keys[j]], depth + 1);
      }
      if (keys.length > 64) o["__more__"] = keys.length - 64;
      return o;
    }
    return String(v);
  };

  S.sanitizeEntries = function (list) {
    if (!Array.isArray(list)) return [];
    var out = [];
    for (var i = 0; i < list.length && i < 200; i++) out.push(S._sanitize(list[i], 0));
    return out;
  };

  /* ------------------------------------------------------------------ */
  /* Badge + summary helpers (pure)                                     */
  /* ------------------------------------------------------------------ */

  S.summary = function (tab) {
    var tags = tab && tab.tags ? Object.keys(tab.tags) : [];
    var fired = 0,
      installed = 0,
      blocked = 0,
      warnings = 0;
    for (var i = 0; i < tags.length; i++) {
      var t = tab.tags[tags[i]];
      if (t.status === "fired") fired++;
      else if (t.status === "blocked") blocked++;
      else installed++;
      warnings += (t.warnings || []).length;
    }
    return { total: tags.length, fired: fired, installed: installed, blocked: blocked, warnings: warnings };
  };

  S.badgeInfo = function (tab) {
    var s = S.summary(tab);
    var color = "#9ca3af"; // gray: nothing detected
    var text = s.total ? String(s.total) : "";
    if (s.total) {
      if (s.blocked) color = "#dc2626"; // red
      else if (s.installed || s.warnings) color = "#ea580c"; // orange
      else color = "#16a34a"; // green: everything fired
    }
    return {
      text: text,
      color: color,
      tooltip:
        s.total === 0
          ? "Tag Inspector: no tags detected"
          : "Tag Inspector: " +
            s.total +
            " tag(s) — " +
            s.fired +
            " fired, " +
            s.installed +
            " installed, " +
            s.blocked +
            " blocked, " +
            s.warnings +
            " warning(s)"
    };
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = TI;
  }
})(typeof globalThis !== "undefined" ? globalThis : typeof self !== "undefined" ? self : this);
