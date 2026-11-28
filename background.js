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

// Shared libs are listed before this file in manifest background.scripts, so
// they are already defined here (load order is guaranteed). The
// importScripts fallback only runs if the manifest lists background.js alone,
// so the background still works when it is launched outside the packaged
// manifest (tests, debugging).
if (typeof TI === "undefined" || !TI.signatures || !TI.state || !TI.match) {
  try {
    importScripts(
      "lib/signatures.js",
      "lib/match.js",
      "lib/state.js",
      "lib/redact.js",
      "lib/export.js",
      "lib/health.js",
      "lib/decoders.js"
    );
  } catch (e) {
    console.error("Tag Inspector: shared libraries could not be loaded", e);
  }
}

var BG = {};
BG.queues = {}; // per-tab serialization queues (one tab must not block another)
BG.SKIP = {}; // mutateTab sentinel: "state unchanged, do not write"
BG.ports = []; // devtools panel ports
BG.settings = {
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
BG.registered = false;

/**
 * True when the message comes from one of our own pages (popup, options,
 * devtools, background). Content scripts run in the page origin, and an
 * extension page opened in a tab also has sender.tab set — so the check is
 * the URL origin, not the presence of sender.tab.
 */
BG.isExtensionSender = function (sender) {
  if (!sender || typeof sender.url !== "string") return false;
  try {
    return sender.url.indexOf(browser.runtime.getURL("")) === 0;
  } catch (e) {
    return false;
  }
};

/**
 * Audit data is per-origin. Extension pages may read any origin; a content
 * script may only touch its own tab's origin (defense in depth — a page's
 * content script is the only non-extension caller).
 */
BG.senderMayQueryAudit = function (sender, host) {
  if (BG.isExtensionSender(sender)) return true;
  if (!sender || typeof sender.url !== "string") return false;
  var parsed = TI.match.parseUrl(sender.url);
  return !!parsed && parsed.host === host;
};

/* ------------------------------------------------------------------ */
/* Serialized storage access                                          */
/* ------------------------------------------------------------------ */

BG.mutateTab = function (tabId, fn) {
  var key = "tab:" + tabId;
  var run = function () {
    return browser.storage.session.get(key).then(function (data) {
      var state = data[key] || TI.state.newTab();
      var next = fn(state);
      if (next === BG.SKIP) return state;
      if (next === null) return browser.storage.session.remove(key);
      var write = function (value) {
        return browser.storage.session.set({ [key]: value }).then(function () {
          return value;
        });
      };
      return write(next).catch(function (err) {
        // storage.session quota: keep the recent tail and retry once, so one
        // oversized page cannot wedge this tab for the rest of the session.
        var before = JSON.stringify(next).length;
        var small = TI.state.makeRoom(next);
        if (JSON.stringify(small).length >= before) throw err;
        return write(small);
      });
    });
  };
  // Run even when the previous operation failed, and keep the chain resolved:
  // a rejected queue would silently drop every later observation. Queues are
  // per-tab so a beacon burst in one tab does not delay the others.
  var queue = BG.queues[tabId] || Promise.resolve();
  var result = queue.then(run, run);
  BG.queues[tabId] = result.then(
    function () {},
    function (e) {
      console.error("Tag Inspector: state write failed", e);
    }
  );
  return result;
};

BG.readTab = function (tabId) {
  return browser.storage.session.get("tab:" + tabId).then(function (data) {
    return data["tab:" + tabId] || null;
  });
};

/* ------------------------------------------------------------------ */
/* Badge                                                              */
/* ------------------------------------------------------------------ */

BG.badgeTimers = {};

BG.scheduleBadge = function (tabId) {
  if (BG.badgeTimers[tabId]) return;
  BG.badgeTimers[tabId] = setTimeout(function () {
    delete BG.badgeTimers[tabId];
    BG.updateBadge(tabId);
  }, 200);
};

BG.updateBadge = function (tabId) {
  BG.readTab(tabId)
    .then(function (tab) {
      var info = TI.state.badgeInfo(tab);
      if (BG.settings.badgeMode === "none") info.text = "";
      browser.action.setBadgeText({ tabId: tabId, text: info.text });
      browser.action.setBadgeBackgroundColor({ tabId: tabId, color: info.color });
      browser.action.setTitle({ tabId: tabId, title: info.tooltip });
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
  var text;
  try {
    text = new TextDecoder("utf-8", { fatal: false }).decode(capped);
  } catch (e2) {
    return undefined;
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    // Not JSON: most beacons/legacy hits POST a urlencoded body (GA4 batch,
    // UA /r/collect, ...). Decode it so decoders see event names/params.
    if (text.indexOf("=") !== -1) {
      var parsedBody = TI.match.parseQuery(text.replace(/^\?/, ""));
      if (Object.keys(parsedBody).length) return parsedBody;
    }
    return text;
  }
};

/** One network observation → tab state update. */
BG.onNetwork = function (tagKey, rule, details) {
  var tabId = tabIdFromDetails(details);
  if (tabId < 0) return; // pre-load requests have no tab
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
  // applyObs already updates the badge, the DevTools panel and Site Audit Mode.
  BG.applyObs(tabId, obs);
};

BG.onBeforeRequest = function (details, allowedKeys) {
  // Parse URL once and try the signatures this listener covers. The one
  // <all_urls> listener is scoped to its own tag, so a normal page request
  // does not pay for the whole signature set.
  var parsed = TI.match.parseUrl(details.url);
  if (!parsed) return;
  var matches = TI.match.matchAllNetwork(parsed, allowedKeys);
  for (var i = 0; i < matches.length; i++) {
    var m = matches[i];
    // Some signatures match on generic host patterns; verify path shape here
    // (the static webRequest filter cannot express path regex).
    var rule = m.rule;
    if (rule.path && !rule.path.test(parsed.path)) continue;
    if (!BG.isTagEnabled(m.sig.key)) continue;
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
    // Record the page identity: popup header, Site Audit Mode aggregation and
    // "not fired" health checks all key off hostname/url.
    var parsed = TI.match.parseUrl(details.url);
    return BG.applyObs(tabId, {
      type: "page-info",
      url: TI.redact.redactUrl(details.url, { keepQuery: BG.settings.keepQuery }),
      hostname: parsed ? parsed.host : null,
      t: Date.now()
    });
  });
};

BG.onCompleted = function (details, allowedKeys) {
  if (details.tabId < 0) return;
  var completedKey = BG.tagKeyForUrl(details.url, allowedKeys);
  if (!completedKey) return; // not a tracking request we track
  // Events store the URL truncated to MAX_VALUE_LEN, so correlate on the same
  // clipped form. Comparing against the raw URL never matched long beacons
  // (GA4 collect URLs are routinely > 200 chars) and left statusCode null.
  var matchUrl = TI.state.clipUrl(details.url);
  var changed = false;
  BG.mutateTab(details.tabId, function (tab) {
    var tag = tab.tags[completedKey];
    if (!tag) return BG.SKIP;
    var evs = tag.events;
    // Attach statusCode to the most recent matching event.
    for (var i = evs.length - 1; i >= 0; i--) {
      if (evs[i].url === matchUrl && evs[i].statusCode === null) {
        evs[i].statusCode = details.statusCode;
        changed = true;
        break;
      }
    }
    return changed ? tab : BG.SKIP;
  })
    .then(function (tab) {
      if (changed) BG.scheduleBroadcast(details.tabId, tab);
    })
    .catch(function () {
      /* the response status is best-effort */
    });
};

BG.onErrorOccurred = function (details, allowedKeys) {
  if (details.tabId < 0) return;
  var tagKey = BG.tagKeyForUrl(details.url, allowedKeys);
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
  });
};

/** Map a URL back to a tag key via its signature (for onCompleted/onError). */
BG.tagKeyForUrl = function (url, allowedKeys) {
  var parsed = TI.match.parseUrl(url);
  if (!parsed) return null;
  var matches = TI.match.matchAllNetwork(parsed, allowedKeys);
  return matches.length ? matches[0].sig.key : null;
};

/* Register webRequest listeners with narrow URL filters. */
BG.registerWebRequest = function () {
  // onInstalled / onStartup and the top-level call can all run in the same
  // event-page lifecycle; registering twice would duplicate every hit.
  if (BG.registered) return;
  BG.registered = true;
  var specs = TI.match.buildWebRequestSpecs();
  specs.forEach(function (spec) {
    var filter = { urls: spec.urls, types: spec.types };
    var tags = spec.tags || [];
    var broad = spec.urls.length === 1 && spec.urls[0] === "<all_urls>";
    // Request bodies are copied by Firefox for every matching request, so only
    // tags whose POST body carries the event (GA4, UA, TikTok) ask for them.
    var extraInfo = !broad && spec.needsBody ? ["requestBody"] : [];
    // One common listener, filtered per-spec by URL shape; the match engine
    // re-validates path/params to avoid false positives.
    browser.webRequest.onBeforeRequest.addListener(
      function (details) {
        BG.onBeforeRequest(details, tags);
      },
      filter,
      extraInfo
    );
    browser.webRequest.onCompleted.addListener(
      function (details) {
        BG.onCompleted(details, tags);
      },
      filter
    );
    browser.webRequest.onErrorOccurred.addListener(
      function (details) {
        BG.onErrorOccurred(details, tags);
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

/** Per-tag enable/disable (options page). Disabled tags are not recorded. */
BG.isTagEnabled = function (key) {
  var map = BG.settings.enabledTags || {};
  return map[key] !== false;
};

BG.applyObs = function (tabId, obs) {
  if (obs && obs.tag && !BG.isTagEnabled(obs.tag)) return Promise.resolve(null);
  return BG.mutateTab(tabId, function (tab) {
    return TI.state.applyObservation(tab, obs);
  }).then(function (tab) {
    BG.scheduleBadge(tabId);
    BG.scheduleBroadcast(tabId, tab);
    BG.auditModeRecord(tabId, tab).catch(function () {
      /* audit write failure must not break observation handling */
    });
    return tab;
  });
};

/* ------------------------------------------------------------------ */
/* DevTools panel subscription (runtime.connect)                       */
/* ------------------------------------------------------------------ */

BG.broadcastTimers = {};
BG.pendingBroadcast = {};

/** Coalesce per-tab updates: a beacon burst must not clone the tab state N times. */
BG.scheduleBroadcast = function (tabId, tab) {
  BG.pendingBroadcast[tabId] = tab;
  if (BG.broadcastTimers[tabId]) return;
  BG.broadcastTimers[tabId] = setTimeout(function () {
    delete BG.broadcastTimers[tabId];
    var latest = BG.pendingBroadcast[tabId];
    delete BG.pendingBroadcast[tabId];
    if (latest) BG.broadcastUpdate(tabId, latest);
  }, 120);
};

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

/** Hostnames become storage keys: accept only plain DNS-ish strings. */
BG.auditHost = function (host) {
  if (typeof host !== "string" || !host || host.length > 253) return null;
  if (!/^[a-z0-9.-]+$/i.test(host)) return null;
  return host;
};

BG.auditQueue = Promise.resolve();
BG.auditSig = {};

BG.auditModeRecord = function (tabId, tab) {
  if (!BG.settings.auditModeEnabled || !tab || !tab.hostname || !tab.tags || !Object.keys(tab.tags).length) {
    return Promise.resolve();
  }
  // Only rewrite when the page/tag snapshot actually changed: in audit mode
  // every beacon would otherwise trigger a full storage.local round-trip.
  var sig = tab.hostname + "|" + tab.url + "|";
  Object.keys(tab.tags).forEach(function (k) {
    sig += k + ":" + tab.tags[k].status + ":" + tab.tags[k].ids.join(",") + ";";
  });
  if (BG.auditSig[tabId] === sig) return Promise.resolve();
  BG.auditSig[tabId] = sig;
  var run = function () { return BG.auditWrite(tab); };
  // Serialize read-modify-write: concurrent navigations used to overwrite
  // each other and lose pages from the matrix.
  var p = BG.auditQueue.then(run, run);
  BG.auditQueue = p.then(
    function () {},
    function (e) {
      console.error("Tag Inspector: audit write failed", e);
    }
  );
  return p;
};

BG.auditWrite = function (tab) {
  var host = BG.auditHost(tab.hostname);
  if (!host) return Promise.resolve();
  return browser.storage.local.get("audit:" + host).then(function (data) {
    var key = "audit:" + host;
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

/** Apply the user-configured event cap to the state model. */
BG.applyEventCap = function () {
  if (!TI.state) return;
  var cap = parseInt(BG.settings.eventCap, 10);
  if (cap > 0) TI.state.MAX_EVENTS_PER_TAB = Math.min(cap, 2000);
};

// Keep the in-memory copy in sync with the options page (which writes
// storage.local directly), without racing the initial load.
browser.storage.onChanged.addListener(function (changes, area) {
  if (area !== "local" || !changes.settings) return;
  BG.settings = Object.assign(BG.settings, changes.settings.newValue || {});
  BG.applyEventCap();
});

BG.loadSettings = function () {
  return browser.storage.local.get("settings").then(function (data) {
    if (data.settings) BG.settings = Object.assign(BG.settings, data.settings);
    BG.applyEventCap();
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
  browser.storage.session.remove("tab:" + tabId);
  delete BG.queues[tabId];
  delete BG.auditSig[tabId];
  if (BG.badgeTimers[tabId]) {
    clearTimeout(BG.badgeTimers[tabId]);
    delete BG.badgeTimers[tabId];
  }
  if (BG.broadcastTimers[tabId]) {
    clearTimeout(BG.broadcastTimers[tabId]);
    delete BG.broadcastTimers[tabId];
  }
  delete BG.pendingBroadcast[tabId];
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
      BG.applyObs(senderTabId, obs)
        .then(function (tab) {
          sendResponse({ ok: true, summary: TI.state.summary(tab) });
        })
        .catch(function () {
          sendResponse({ ok: false });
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
      // GTM container keys (GTM-/G-/AW- prefixes) arrive in the same message as
      // the globals, so classification cannot pick up another tab's keys.
      if (Array.isArray(msg.gtmKeys)) {
        BG.gtmKeys = msg.gtmKeys
          .filter(function (k) {
            return typeof k === "string" && k.length <= 64;
          })
          .slice(0, 50);
      }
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
      }).catch(function (e) {
        console.error("Tag Inspector: probe observation failed", e);
      });
      return false; // no response needed
    }

    case "datalayer": {
      // MAIN-world dataLayer snapshot relayed by content.js.
      if (!msg.datalayer || typeof msg.datalayer !== "object") return false;
      var entries = Array.isArray(msg.datalayer.entries) ? msg.datalayer.entries.slice(0, 200) : [];
      BG.applyObs(senderTabId, {
        type: "datalayer",
        name: typeof msg.datalayer.name === "string" ? msg.datalayer.name : "dataLayer",
        entries: entries,
        t: Date.now()
      }).catch(function () {
        /* storage failure: the next probe re-sends the snapshot */
      });
      return false;
    }

    case "get-tab": {
      var readId = senderTabId != null ? senderTabId : msg.tabId;
      BG.readTab(readId)
        .then(function (tab) {
          sendResponse({ ok: true, tab: tab, settings: BG.publicSettings() });
        })
        .catch(function () {
          sendResponse({ ok: false, tab: null });
        });
      return true;
    }

    case "rescan": {
      // Popup asks the content scripts of the current tab to re-scan.
      var t = typeof msg.tabId === "number" ? msg.tabId : senderTabId;
      if (typeof t === "number" && t >= 0) {
        browser.tabs.sendMessage(t, { type: "rescan" }).catch(function () {
          /* page without content script (restricted page) */
        });
      }
      BG.readTab(t)
        .then(function (tab) {
          sendResponse({ ok: true, tab: tab, settings: BG.publicSettings() });
        })
        .catch(function () {
          sendResponse({ ok: false, tab: null });
        });
      return true;
    }

    case "get-audit": {
      var auditHost = BG.auditHost(msg.hostname);
      if (!auditHost || !BG.senderMayQueryAudit(sender, auditHost)) {
        sendResponse({ ok: false, audit: null });
        return true;
      }
      browser.storage.local
        .get("audit:" + auditHost)
        .then(function (data) {
          sendResponse({ ok: true, audit: data["audit:" + auditHost] || null });
        })
        .catch(function () {
          sendResponse({ ok: false, audit: null });
        });
      return true;
    }

    case "clear-audit": {
      var clearHost = BG.auditHost(msg.hostname);
      if (!clearHost || !BG.senderMayQueryAudit(sender, clearHost)) {
        sendResponse({ ok: false });
        return true;
      }
      browser.storage.local
        .remove("audit:" + clearHost)
        .then(function () {
          sendResponse({ ok: true });
        })
        .catch(function () {
          sendResponse({ ok: false });
        });
      return true;
    }

    case "clear-all-data": {
      // Destructive: only extension pages (popup/options), never a content
      // script, may wipe local data.
      if (!BG.isExtensionSender(sender)) {
        sendResponse({ ok: false, error: "forbidden" });
        return true;
      }
      // storage.local.remove() takes exact keys, not globs: collect the audit
      // keys first, then remove them all in one call.
      browser.storage.local
        .get(null)
        .then(function (all) {
          var auditKeys = Object.keys(all).filter(function (k) {
            return k.indexOf("audit:") === 0;
          });
          return Promise.all([
            browser.storage.session.clear(),
            auditKeys.length ? browser.storage.local.remove(auditKeys) : Promise.resolve()
          ]);
        })
        .then(function () {
          BG.auditSig = {};
          sendResponse({ ok: true });
        })
        .catch(function () {
          sendResponse({ ok: false });
        });
      return true;
    }

    case "save-settings": {
      if (!BG.isExtensionSender(sender)) {
        // Settings are user-level; a page must not be able to flip them
        // (e.g. disable redaction) even if a content script is compromised.
        sendResponse({ ok: false, error: "forbidden" });
        return true;
      }
      var s = msg.settings || {};
      // Strict validation: only known keys.
      var allowed = Object.keys(BG.settings);
      var next = {};
      allowed.forEach(function (k) {
        if (typeof s[k] === typeof BG.settings[k]) next[k] = s[k];
      });
      if (next.enabledTags && typeof next.enabledTags === "object") {
        var cleanTags = {};
        Object.keys(next.enabledTags).forEach(function (k) {
          if (typeof next.enabledTags[k] === "boolean") cleanTags[k] = next.enabledTags[k];
        });
        next.enabledTags = cleanTags;
      }
      BG.settings = Object.assign(BG.settings, next);
      BG.applyEventCap();
      browser.storage.local
        .set({ settings: BG.settings })
        .then(function () {
          sendResponse({ ok: true });
        })
        .catch(function () {
          sendResponse({ ok: false });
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
    // google_tag_manager key prefixes (GTM-, G-, AW-) → tag + ID. The prefix
    // is a whole prefix ("G-", "AW-", "GTM-"), not a fixed-length slice:
    // slicing the first three characters made GTM- → "GTM" and G- → "G-A".
    if (sig.key === "gtm" && map["google_tag_manager"] && Array.isArray(BG.gtmKeys)) {
      var prefixes = sig.globalKeys || {};
      BG.gtmKeys.forEach(function (k) {
        var target = null;
        Object.keys(prefixes).forEach(function (prefix) {
          if (!target && k.indexOf(prefix) === 0) target = prefixes[prefix];
        });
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

// GTM container keys cache, filled by page-probe-globals messages.
BG.gtmKeys = BG.gtmKeys || [];

// Receives MAIN-world dataLayer snapshots relayed by content.js
// (message type "datalayer", handled in the runtime.onMessage switch above).
