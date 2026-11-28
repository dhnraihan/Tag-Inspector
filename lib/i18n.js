/*
 * Tag Inspector — tiny runtime i18n loader.
 *
 * browser.i18n cannot switch language at runtime, so we load our own JSON
 * dictionaries and resolve keys with a 3-level fallback:
 *   requested language -> "en" -> raw key.
 * Dictionaries are fetched from i18n/<lang>.json (same-origin extension
 * resource, no network).
 */
(function (global) {
  "use strict";

  var TI = global.TI || {};
  global.TI = TI;
  TI.i18n = TI.i18n || {};
  var I = TI.i18n;

  I.languages = {
    auto: "auto",
    en: "en",
    bn: "bn"
  };

  I.current = "en";
  I.dicts = {}; // loaded dictionaries per language

  function normalize(lang) {
    if (lang === "auto" || !lang) {
      // Use the browser's preferred language, clamped to our supported set.
      var nav = (global.navigator && global.navigator.language) || "en";
      return nav && nav.toLowerCase().indexOf("bn") === 0 ? "bn" : "en";
    }
    return I.languages[lang] ? lang : "en";
  }

  /** Load a dictionary (cached). Returns a promise. */
  I.load = function (lang) {
    var l = normalize(lang);
    if (I.dicts[l]) {
      I.current = l;
      return Promise.resolve(I.dicts[l]);
    }
    return fetch(browser.runtime.getURL("i18n/" + l + ".json"))
      .then(function (r) {
        if (!r.ok) throw new Error("i18n HTTP " + r.status);
        return r.json();
      })
      .then(function (dict) {
        I.dicts[l] = dict;
        I.current = l;
        return dict;
      })
      .catch(function (e) {
        // A missing/corrupt dictionary must not leave the popup blank: fall
        // back to English/keys instead of rejecting the init promise.
        console.warn("Tag Inspector: i18n dictionary failed to load", l, e);
        I.dicts[l] = I.dicts[l] || {};
        I.current = l;
        return I.dicts[l];
      });
  };

  /** Translate a key. Falls back to English, then to the key itself. */
  I.t = function (key, fallback) {
    var dict = I.dicts[I.current] || {};
    if (dict[key] !== undefined) return dict[key];
    var en = I.dicts.en || {};
    if (en[key] !== undefined) return en[key];
    return fallback !== undefined ? fallback : key;
  };

  /** Apply translations to all elements with data-i18n="key" attributes. */
  I.apply = function (root) {
    root = root || document;
    var els = root.querySelectorAll("[data-i18n]");
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      var key = el.getAttribute("data-i18n");
      var val = I.t(key, key);
      el.textContent = val;
    }
    var attrEls = root.querySelectorAll("[data-i18n-attr]");
    for (var j = 0; j < attrEls.length; j++) {
      var el2 = attrEls[j];
      var spec = el2.getAttribute("data-i18n-attr");
      // format: attrName:key;attrName2:key2
      spec.split(";").forEach(function (pair) {
        var parts = pair.split(":");
        if (parts.length === 2) {
          el2.setAttribute(parts[0].trim(), I.t(parts[1].trim(), parts[1].trim()));
        }
      });
    }
  };

  I.setLanguage = function (lang) {
    return I.load(lang).then(function () {
      I.apply(document);
    });
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = TI;
  }
})(typeof globalThis !== "undefined" ? globalThis : typeof self !== "undefined" ? self : this);
