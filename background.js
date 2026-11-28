/*
 * Tag Inspector — background event page.
 *
 * MV3 Firefox: an event page is unloaded when idle, so per-tab state lives in
 * browser.storage.session and ALL read-modify-write cycles are serialized
 * through a promise queue (never read-modify-write without the queue — lost
 * updates otherwise when Firefox restarts the page mid-operation).
 *
 * The background is the single source of truth; the DevTools panel subscribes
 * via runtime.connect and receives diff-style updates.
 */
"use strict";

// lib/match.js is loaded with importScripts-like <script> ordering; in the
// event page we must import shared libs explicitly. Firefox event pages
// support importScripts for classic scripts.
try {
  importScripts("lib/signatures.js", "lib/match.js", "lib/state.js", "lib/redact.js", "lib/export.js", "lib/health.js", "lib/decoders.js");
} catch (e) {
  // Firefox < 114 legacy support is out of scope (min 128 supports this).
  console.error("Tag Inspector: importScripts failed", e);
}

var BG = {};
BG.tabState = {}; // in-memory cache (source of truth is storage.session)
BG.queue = Promise.resolve(); // global serialization queue
BG.ports = []; // devtools panel ports
BG.settings = {
  redactionEnabled: true,
  keepQuery: false,
  notFiredTimeoutMs: 5000,
  healthChecksEnabled: true,
  eventCap: 500,
  auditModeEnabled: false,
  auditHistorySize: 50
};

/* ------------------------------------------------------------------ */
/* Serialized storage access                                          */
/* ------------------------------------------------------------------ */

BG.mutateTab = function (tabId, fn) {
  BG.queue = BG.queue.then(function () {
    return browser.storage.session.get("tab:" + tabId).then(function (data) {
      var state = data["tab:" + tabId] || TI.state.newTab();
      var next = fn(state);
      if (next === null) {
        return browser.storage.session.remove("tab:" + tabId);
      }
      return browser.storage.session.set({ ["tab:" + tabId]: next }).then(function () {
        BG.tabState[tabId] = next;
        return next;
      });
    });
  });
  return BG.queue;
};

BG.readTab = function (tabId) {
  return browser.storage.session.get("tab:" + tabId).then(function (data) {
    return data["tab:" + tabId] || null;
  });
};

BG.getAllTabs = function () {
  return browser.storage.session.get(null).then(function (data) {
    var out = {};
    Object.keys(data).forEach(function (k) {
      if (k.indexOf("tab:") === 0) {
        var id = Number(k.slice(4));
        out[id] = data[k];
      }
    });
    return out;
  });
};

/* ------------------------------------------------------------------ */
/* Badge                                                              */
/* ------------------------------------------------------------------ */

BG.updateBadge = function (tabId) {
  BG.readTab(tabId)
    .then(function (tab) {
      var info = TI.state.badgeInfo(tab);
      browser.action.setBadgeText({ tabId: tabId, text: info.text });
      browser.action.setBadgeBackgroundColor({ tabId: tabId, color: info.color });
      browser.action.setTitle({ tabId: tabId, title: info.tooltip });
      // Store badge info for the popup loading state.
      return browser.storage.session.set({ ["badge:" + tabId]: info });
    })
    .catch(function (e) {
      // Restricted pages (about:*, addons) reject setBadge* — safe to ignore.
      if (e && e.message && /restricted|Illegal/i.test(String(e.message))) return;
    });
};

/* ------------------------------------------------------------------ */
/* Network layer                                                      */
/* ------------------------------------------------------------------ */

/**
 * Decode a request body (capped at 64 KB, JSON.parse in try/catch).
 * RequestDetails.requestBody is available via ["requestBody"] opt.
 */
BG.decodeRequestBody = function (details) {
  if (!details.requestBody) return undefined;
  var raw = null;
  if (details.requestBody.raw && details.requestBody.raw[0] && details.requestBody.raw[0].bytes) {
    raw = new Uint8Array(details.requestBody.raw[0].bytes);
  } else if (details.requestBody.formData) {
    var fd = details.requestBody.formData;
    // Flatten form-data keys into a pseudo-JSON body so decoders can treat
    // them uniformly.
    var flat = {};
    Object.keys(fd).forEach(function (k) {
      if (Array.isArray(fd[k])) flat[k] = fd[k][0];
      else flat[k] = fd[k];
    });
    return flat;
  }
  if (!raw) return undefined;
  var capped = raw.length > 65536 ? raw.slice(0, 65536) : raw;
  try {
    var text = new TextDecoder("utf-8", { fatal: false }).decode(capped);
    return JSON.parse(text);
  } catch (e) {
    // Not JSON (e.g. form-encoded): return text form for generic decoders.
    try {
      return new TextDecoder("utf-8", { fatal: false }).decode(capped);
    } catch (e2) {
      return undefined;
    }
  }
};

/** One network observation → tab state update. */
BG.onNetwork = function (tagKey, rule, details) {
  var url = details.url;
  var parsed = TI.match.parseUrl(url);
  if (!parsed) return;
  var method = details.method || "GET";
  var body = undefined;
  if (method === "POST") {
    body = BG.decodeRequestBody(details);
  }
  var query = TI.match.parseQuery(parsed.query);
  var event = null;
  try {
    var decoder = TI.decoders[rule.decoder || TI.sigDecoder(tagKey)] || TI.decoders.generic;
    event = decoder(query, body, url);
  } catch (e) {
    event = { name: "decode-error", params: {} };
  }
  var id = TI.match.extractIdFromUrl(TI.sigByKey(tagKey), parsed, query);
  var obs = {
    type: "network-hit",
    tag: tagKey,
    id: id,
    t: Date.now(),
    event: {
      name: (event && event.name) || "request",
      params: (event && event.params) || {},
      method: method,
      url: url,
      statusCode: null, // filled by onCompleted
      frameId: details.frameId
    }
  };
  BG.applyObs(tabIdFromDetails(details), obs).then(function (tab) {
    BG.updateBadge(tabIdFromDetails(details));
    BG.broadcastUpdate(tabIdFromDetails(details), tab);
    BG.auditModeRecord(tabIdFromDetails(details), tab);
  });
};

BG.onBeforeRequest = function (details) {
  // Parse URL once and try all signatures; narrow listeners per URL set are
  // registered below, so this runs only for candidate hosts.
  var parsed = TI.match.parseUrl(details.url);
  if (!parsed) return;
  var matches = TI.match.matchAllNetwork(parsed);
  for (var i = 0; i < matches.length; i++) {
    var m = matches[i];
    // Some signatures match on generic host patterns; verify path shape here
    // (the static webRequest filter cannot express path regex).
    var rule = m.rule;
    if (rule.path && !rule.path.test(parsed.path)) continue;
    BG.onNetwork(m.sig.key, { decoder: m.sig.decoder }, details);
  }
};

function tabIdFromDetails(details) {
  return details.tabId;
}

BG.onMainRequest = function (details) {
  // Reset tab state on every top-level navigation.
  if (details.frameId !== 0) return;
  var tabId = details.tabId;
  if (tabId < 0) return;
  BG.mutateTab(tabId, function () {
    return TI.state.newTab();
  }).then(function () {
    BG.tabState[tabId] = null;
    BG.readTab(tabId).then(function (t) {
      BG.updateBadge(tabId);
      BG.broadcastUpdate(tabId, t);
    });
  });
};

BG.onCompleted = function (details) {
  BG.mutateTab(details.tabId, function (tab) {
    var tagKey = BG.tagKeyForUrl(details.url);
    if (!tagKey || !tab.tags[tagKey]) return tab;
    var evs = tab.tags[tagKey].events;
    // Attach statusCode to the most recent matching event.
    for (var i = evs.length - 1; i >= 0; i--) {
      if (evs[i].url === details.url && evs[i].statusCode === null) {
        evs[i].statusCode = details.statusCode;
        break;
      }
    }
    return tab;
  }).then(function (tab) {
    BG.broadcastUpdate(details.tabId, tab);
  });
};

BG.onErrorOccurred = function (details) {
  var tagKey = BG.tagKeyForUrl(details.url);
  if (!tagKey) return;
  // TODO(verify): exact Firefox error strings for tracking protection.
  // Known values in Gecko: NS_ERROR_TRACKING_URI, NS_ERROR_BLOCKED_BY_POLICY,
  // NS_ERROR_BLOCKED_BY_CLIENT (some content blockers), NS_ERROR_FAILURE.
  var err = details.error || "";
  var isBlock = /TRACKING_URI|BLOCKED_BY_POLICY|BLOCKED_BY_CLIENT|TRACKING_URL/i.test(err);
  if (!isBlock) return; // other network failures are not "blocked"
  BG.applyObs(details.tabId, {
    type: "network-error",
    tag: tagKey,
    url: details.url,
    error: err,
    method: "",
    t: Date.now()
  }).then(function (tab) {
    BG.updateBadge(details.tabId);
    BG.broadcastUpdate(details.tabId, tab);
  });
};

/** Map a URL back to a tag key via its signature (for onCompleted/onError). */
BG.tagKeyForUrl = function (url) {
  var parsed = TI.match.parseUrl(url);
  if (!parsed) return null;
  var matches = TI.match.matchAllNetwork(parsed);
  return matches.length ? matches[0].sig.key : null;
};

/* Register webRequest listeners with narrow URL filters. */
BG.registerWebRequest = function () {
  var specs = TI.match.buildWebRequestSpecs();
  specs.forEach(function (spec) {
    var filter = { urls: spec.urls, types: spec.types };
    // One common listener, filtered per-spec by URL shape; the match engine
    // re-validates path/params to avoid false positives.
    browser.webRequest.onBeforeRequest.addListener(
      function (details) {
        BG.onBeforeRequest(details);
      },
      filter,
      ["requestBody"]
    );
    browser.webRequest.onCompleted.addListener(
      function (details) {
        BG.onCompleted(details);
      },
      filter
    );
    browser.webRequest.onErrorOccurred.addListener(
      function (details) {
        BG.onErrorOccurred(details);
      },
      filter
    );
  });
  // main_frame reset listener — the ONE broad listener allowed.
  browser.webRequest.onBeforeRequest.addListener(
    function (details) {
      BG.onMainRequest(details);
    },
    { urls: ["<all_urls>"], types: ["main_frame"] }
  );
};

/* ------------------------------------------------------------------ */
/* Observations from content scripts / popup rescan                    */
/* ------------------------------------------------------------------ */

BG.applyObs = function (tabId, obs) {
  return BG.mutateTab(tabId, function (tab) {
    return TI.state.applyObservation(tab, obs);
  }).then(function (tab) {
    BG.updateBadge(tabId);
    BG.broadcastUpdate(tabId, tab);
    BG.auditModeRecord(tabId, tab);
    return tab;
  });
};

/* ------------------------------------------------------------------ */
/* DevTools panel subscription (runtime.connect)                       */
/* ------------------------------------------------------------------ */

BG.broadcastUpdate = function (tabId, tab) {
  BG.ports.forEach(function (port) {
    if (port.tabId !== tabId) return;
    try {
      port.postMessage({ type: "update", tab: tab });
    } catch (e) {
      /* port closed */
    }
  });
};

/* ------------------------------------------------------------------ */
/* Audit Mode (per origin aggregation, storage.local)                  */
/* ------------------------------------------------------------------ */

BG.auditModeRecord = function (tabId, tab) {
  if (!BG.settings.auditModeEnabled || !tab || !tab.hostname || !tab.tags || !Object.keys(tab.tags).length) {
    return Promise.resolve();
  }
  return browser.storage.local.get("audit:" + tab.hostname).then(function (data) {
    var key = "audit:" + tab.hostname;
    var entry = data[key] || { pages: {} };
    var pageUrl = TI.redact.redactUrl(tab.url, { keepQuery: false });
    entry.pages[pageUrl] = entry.pages[pageUrl] || { tags: {}, lastSeen: Date.now() };
    entry.pages[pageUrl].lastSeen = Date.now();
    Object.keys(tab.tags).forEach(function (k) {
      entry.pages[pageUrl].tags[k] = { ids: tab.tags[k].ids.slice(), status: tab.tags[k].status };
    });
    // Cap pages (default 50, most recent).
    var pages = Object.keys(entry.pages);
    if (pages.length > BG.settings.auditHistorySize) {
      pages.sort(function (a, b) {
        return entry.pages[a].lastSeen - entry.pages[b].lastSeen;
      });
      while (pages.length > BG.settings.auditHistorySize) {
        delete entry.pages[pages.shift()];
      }
    }
    var next = {};
    next[key] = entry;
    return browser.storage.local.set(next);
  });
};

/* ------------------------------------------------------------------ */
/* Settings + runtime plumbing                                        */
/* ------------------------------------------------------------------ */

BG.loadSettings = function () {
  return browser.storage.local.get("settings").then(function (data) {
    if (data.settings) BG.settings = Object.assign(BG.settings, data.settings);
  });
};

browser.runtime.onInstalled.addListener(function () {
  BG.loadSettings().then(BG.registerWebRequest);
});

browser.runtime.onStartup.addListener(function () {
  BG.loadSettings().then(BG.registerWebRequest);
});

// First run in a freshly created event page: register once per lifecycle.
BG.loadSettings().then(BG.registerWebRequest);

browser.tabs.onRemoved.addListener(function (tabId) {
  browser.storage.session.remove(["tab:" + tabId, "badge:" + tabId]);
  delete BG.tabState[tabId];
  BG.ports = BG.ports.filter(function (p) {
    return p.tabId !== tabId;
  });
});

browser.runtime.onConnect.addListener(function (port) {
  if (port.name === "devtools-tag-inspector") {
    port.onMessage.addListener(function (msg) {
      if (msg.type === "subscribe" && typeof msg.tabId === "number") {
        port.tabId = msg.tabId;
        if (BG.ports.indexOf(port) === -1) BG.ports.push(port);
        BG.readTab(msg.tabId).then(function (tab) {
          try {
            port.postMessage({ type: "snapshot", tab: tab });
          } catch (e) {
            /* closed */
          }
        });
      }
    });
    port.onDisconnect.addListener(function () {
      BG.ports = BG.ports.filter(function (p) {
        return p !== port;
      });
    });
  }
});

/* ------------------------------------------------------------------ */
/* Messages from content scripts and popup                            */
/* ------------------------------------------------------------------ */

browser.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  if (!msg || typeof msg !== "object") return false;
  var senderTabId = sender && sender.tab ? sender.tab.id : null;

  switch (msg.type) {
    case "obs": {
      // Content script observations: {obs:{...}}
      var obs = msg.obs;
      if (!obs || typeof obs.type !== "string") return false;
      BG.applyObs(senderTabId, obs).then(function (tab) {
        sendResponse({ ok: true, summary: TI.state.summary(tab) });
      });
      return true; // async response
    }

    case "page-probe-globals": {
      // MAIN-world probe → isolated world → background. Validate shape.
      if (!msg.globals || typeof msg.globals !== "object") return false;
      var map = {};
      Object.keys(msg.globals)
        .slice(0, 50)
        .forEach(function (k) {
          if (typeof k === "string" && k.length <= 64) map[k] = true;
        });
      var sigKeys = BG.classifyGlobals(map);
      var obsG = { type: "globals", map: map, t: Date.now() };
      BG.applyObs(senderTabId, obsG).then(function () {
        var promise = Promise.resolve();
        sigKeys.forEach(function (sk) {
          promise = promise.then(function () {
            return BG.applyObs(senderTabId, {
              type: "global-found",
              tag: sk.tag,
              id: sk.id,
              globalName: sk.globalName,
              t: Date.now()
            });
          });
        });
        return promise;
      });
      return false; // no response needed
    }

    case "get-tab": {
      BG.readTab(msg.tabId || senderTabId).then(function (tab) {
        sendResponse({ ok: true, tab: tab, settings: BG.publicSettings() });
      });
      return true;
    }

    case "rescan": {
      // Popup asks the content scripts of the current tab to re-scan.
      var t = msg.tabId;
      browser.tabs.sendMessage(t, { type: "rescan" }).catch(function () {
        /* page without content script (restricted page) */
      });
      BG.readTab(t).then(function (tab) {
        sendResponse({ ok: true, tab: tab, settings: BG.publicSettings() });
      });
      return true;
    }

    case "get-audit": {
      browser.storage.local.get("audit:" + msg.hostname).then(function (data) {
        sendResponse({ ok: true, audit: data["audit:" + msg.hostname] || null });
      });
      return true;
    }

    case "clear-audit": {
      browser.storage.local.remove("audit:" + msg.hostname).then(function () {
        sendResponse({ ok: true });
      });
      return true;
    }

    case "clear-all-data": {
      var clears = [browser.storage.session.clear(), browser.storage.local.remove("audit:*")];
      Promise.all(clears).then(function () {
        sendResponse({ ok: true });
      });
      return true;
    }

    case "save-settings": {
      var s = msg.settings || {};
      // Strict validation: only known keys.
      var allowed = Object.keys(BG.settings);
      var next = {};
      allowed.forEach(function (k) {
        if (typeof s[k] === typeof BG.settings[k]) next[k] = s[k];
      });
      BG.settings = Object.assign(BG.settings, next);
      browser.storage.local.set({ settings: BG.settings }).then(function () {
        sendResponse({ ok: true });
      });
      return true;
    }

    default:
      return false;
  }
});

/** Classify MAIN-world globals into tags using signature globalKeys. */
BG.classifyGlobals = function (map) {
  var out = [];
  var sigs = TI.signatures;
  sigs.forEach(function (sig) {
    (sig.global || []).forEach(function (gname) {
      if (map[gname]) {
        out.push({ tag: sig.key, id: null, globalName: gname });
      }
    });
    // google_tag_manager key prefixes (GTM-, G-, AW-) → tag + ID.
    if (sig.key === "gtm" && map["google_tag_manager"] && typeof BG.gtmKeys === "object" && BG.gtmKeys) {
      BG.gtmKeys.forEach(function (k) {
        var prefix = k.slice(0, 3);
        var target = sig.globalKeys && sig.globalKeys[prefix];
        if (target) out.push({ tag: target, id: k, globalName: "google_tag_manager." + k });
      });
    }
  });
  return out;
};

/** Popup helpers. */
BG.publicSettings = function () {
  return {
    redactionEnabled: BG.settings.redactionEnabled,
    keepQuery: BG.settings.keepQuery,
    notFiredTimeoutMs: BG.settings.notFiredTimeoutMs,
    healthChecksEnabled: BG.settings.healthChecksEnabled,
    auditModeEnabled: BG.settings.auditModeEnabled
  };
};

/* Signature decoder lookup (referenced from signatures data). */
TI.sigByKey = function (key) {
  var sigs = TI.signatures;
  for (var i = 0; i < sigs.length; i++) {
    if (sigs[i].key === key) return sigs[i];
  }
  return null;
};

TI.sigDecoder = function (key) {
  var sig = TI.sigByKey(key);
  return sig && sig.decoder ? sig.decoder : null;
};

// Receives MAIN-world dataLayer/GTM key snapshots relayed by content.js.
// See content/content.js for the message shape contract.
BG.onProbeMessage = function (msg) {
  if (!msg || msg.type !== "probe") return;
  if (msg.gtmKeys && Array.isArray(msg.gtmKeys)) BG.gtmKeys = msg.gtmKeys;
  if (msg.datalayer) {
    BG.applyObs(msg.tabId, {
      type: "datalayer",
      name: msg.datalayer.name,
      entries: msg.datalayer.entries,
      t: Date.now()
    });
  }
};
