/*
 * Tag Inspector — tag signature database.
 *
 * Everything here is pure data + pure functions, no browser APIs.
 * Each tag is described by ONE signature object. Adding a new tag later
 * means appending one more object to TI.signatures (plus an optional
 * decoder in lib/decoders.js). Nothing else needs to change.
 *
 * A signature has three independent detection layers:
 *   network: narrow URL matchers for beacon/hit endpoints (host patterns,
 *            path regex, query params carrying IDs and event names)
 *   script:  <script src> / iframe / img / noscript URL matchers for loaders
 *   global:   JS global names present on the page (checked by the MAIN-world
 *            probe, which also classifies google_tag_manager keys by prefix)
 *
 * Every regex is written defensively (no unbounded nested quantifiers, no
 * catastrophic backtracking) because it runs against untrusted page data.
 */
(function (global) {
  "use strict";

  var TI = global.TI || {};
  global.TI = TI;

  /* ------------------------------------------------------------------ */
  /* Shared helpers (pure)                                              */
  /* ------------------------------------------------------------------ */


  /* ------------------------------------------------------------------ */
  /* Signature list                                                     */
  /* ------------------------------------------------------------------ */

  TI.signatures = [
    /* ============================ 1. GTM ============================ */
    {
      key: "gtm",
      name: "Google Tag Manager",
      vendorNote: "Tag manager (loads other tags)",
      category: "tag-manager",
      idPattern: /\bGTM-[A-Z0-9]{4,10}\b/,
      idFromScript: ["query", "id=GTM"], // generic: look for id=… in URL
      script: [
        // Loader script on ANY host (first-party loaders exist) — the path
        // shape is the real signal.
        { host: "*", pathRegex: /\/gtm\.js(\?|$)/ },
        // <noscript> iframe fallback (also matched as DOM plain text).
        { host: "*", pathRegex: /\/ns\.html(\?|$)/, kind: "noscript" },
        { host: "*", pathRegex: /\/gtm-[^/?#]*\.js(\?|$)/ }
      ],
      network: [
        // Container fetch: gtm.js?id=GTM-XXXX (&l=<custom dataLayer name>)
        {
          host: ["*"],
          path: /\/gtm\.js$/,
          params: { id: "GTM" },
          extract: { idParam: "id" },
          kind: "load"
        }
      ],
      global: ["google_tag_manager"],
      globalKeys: { "GTM-": "gtm", "G-": "ga4", "AW-": "gads" },
      customDataLayerParam: "l",
      docs: "Filter Network tab by `gtm.js` or search `GTM-`."
    },

    /* ============================ 2. GA4 ============================ */
    {
      key: "ga4",
      name: "Google Analytics 4",
      vendorNote: "Analytics",
      category: "analytics",
      idPattern: /\bG-[A-Z0-9]{4,10}\b/,
      needsBody: true, // GA4 sends POST (beacon/batch) hits as urlencoded bodies
      script: [
        { host: ["googletagmanager.com", "www.googletagmanager.com"], pathRegex: /\/gtag\/js(\?|$)/, queryRegex: /(?:^|&)id=G-[A-Z0-9]{4,10}(?:&|$)/ }
      ],
      network: [
        // GA4 collect endpoint (regional subdomains included via suffix match)
        {
          hostSuffix: ["google-analytics.com", "analytics.google.com"],
          path: /\/g\/collect$/,
          extract: { idParam: "tid", eventParam: "en", pageParam: "dl", consentParam: "gcs" },
          kind: "hit"
        },
        // gtag.js loader with id=G-… (distinguished from the AW- loader that
        // shares this endpoint)
        {
          hostSuffix: ["googletagmanager.com"],
          path: /\/gtag\/js$/,
          queryRegex: /(?:^|&)id=G-[A-Z0-9]{4,10}(?:&|$)/,
          extract: { idParam: "id" },
          kind: "load"
        }
      ],
      global: ["gtag", "google_tag_manager"],
      globalKeys: { "G-": "ga4" },
      inline: [
        // gtag('config','G-XXXX')
        /gtag\s*\(\s*['"]config['"]\s*,\s*['"](G-[A-Z0-9]{4,10})['"]/,
        // gtag('js', new Date()) is not ID-bearing, so ignored
      ],
      consent: true, // participates in consent-mode snapshot
      docs: "Filter Network tab by `g/collect`."
    },

    /* ====================== 2b. Legacy UA (info) ==================== */
    {
      key: "ua",
      name: "Universal Analytics (legacy)",
      vendorNote: "Analytics (deprecated by the vendor)",
      category: "analytics",
      legacy: true,
      idPattern: /\bUA-\d{1,10}-\d{1,4}\b/,
      needsBody: true, // legacy /r/collect POST hits carry the hit in the body
      script: [
        { host: ["google-analytics.com", "www.google-analytics.com"], pathRegex: /\/analytics\.js(\?|$)/ }
      ],
      network: [
        // Legacy /collect (GET) or /r/collect (POST) hits
        {
          hostSuffix: ["google-analytics.com"],
          // Anchored: /g/collect belongs to GA4, not the legacy endpoint.
          path: /^\/(r\/)?collect$/,
          extract: { idParam: "tid", eventParam: "ea", pageParam: "dl" },
          kind: "hit"
        },
        { host: ["google-analytics.com"], path: /\/analytics\.js$/, extract: {}, kind: "load" }
      ],
      global: ["ga", "GoogleAnalyticsObject"],
      globalKeys: {},
      inline: [
        /ga\s*\(\s*['"]create['"]\s*,\s*['"](UA-\d{1,10}-\d{1,4})['"]/,
        /gtag\s*\(\s*['"]config['"]\s*,\s*['"](UA-\d{1,10}-\d{1,4})['"]/
      ],
      docs: "Filter Network tab by `collect` with tid=UA-…"
    },

    /* ============================ 3. GADS =========================== */
    {
      key: "gads",
      name: "Google Ads",
      vendorNote: "Advertising / conversion",
      category: "advertising",
      idPattern: /\bAW-\d{6,}\b/,
      script: [
        { host: ["googletagmanager.com", "www.googletagmanager.com"], pathRegex: /\/gtag\/js(\?|$)/, queryRegex: /(?:^|&)id=AW-\d{6,}(?:&|$)/ }
      ],
      network: [
        // Conversion
        {
          hostSuffix: ["googleadservices.com", "google.com", "www.google.com"],
          path: /\/pagead\/(1p-)?conversion(\/|$)/,
          extract: {
            idFromUrl: /\b(AW-\d{6,})\b/,
            idParam: "id",
            labelParam: "label",
            valueParam: "value",
            currencyParam: "currency_code"
          },
          kind: "hit"
        },
        // View-through conversion (doubleclick)
        {
          hostSuffix: ["googleads.g.doubleclick.net", "doubleclick.net"],
          path: /\/pagead\/viewthroughconversion(\/|$)/,
          extract: {
            idFromUrl: /\b(AW-\d{6,})\b/,
            idParam: "id",
            labelParam: "label",
            valueParam: "value",
            currencyParam: "currency_code"
          },
          kind: "hit"
        },
        // gtag.js loader with id=AW-…
        {
          hostSuffix: ["googletagmanager.com"],
          path: /\/gtag\/js$/,
          queryRegex: /(?:^|&)id=AW-\d{6,}(?:&|$)/,
          extract: { idParam: "id" },
          kind: "load"
        }
      ],
      global: ["google_tag_manager"],
      globalKeys: { "AW-": "gads" },
      inline: [
        /gtag\s*\(\s*['"]config['"]\s*,\s*['"](AW-\d{6,})['"]/
      ],
      docs: "Filter Network tab by `conversion` or `viewthroughconversion`."
    },

    /* ============================ 4. META =========================== */
    {
      key: "meta",
      name: "Meta Pixel",
      vendorNote: "Advertising / tracking pixel",
      category: "advertising",
      idPattern: /\b\d{10,20}\b/,
      script: [
        { host: ["connect.facebook.net", "*.facebook.net"], pathRegex: /\/([a-zA-Z_-]{2,5}\/)?fbevents\.js(\?|$)/ }
      ],
      network: [
        {
          hostSuffix: ["facebook.com", "facebook.net"],
          path: /\/tr\/?$/,
          extract: {
            idParam: "id",
            eventParam: "ev",
            noscriptParam: "noscript"
          },
          kind: "hit"
        }
      ],
      global: ["fbq", "_fbq"],
      globalKeys: {},
      inline: [
        /fbq\s*\(\s*['"]init['"]\s*,\s*['"](\d{10,20})['"]/
      ],
      docs: "Filter Network tab by `/tr` and look at `id` and `ev` params."
    },

    /* =========================== 5. TIKTOK ========================== */
    {
      key: "tiktok",
      name: "TikTok Pixel",
      vendorNote: "Advertising / tracking pixel",
      category: "advertising",
      idPattern: /\b[A-Z0-9]{16,32}\b/, // TODO(verify): real codes observed vary
      needsBody: true, // pixel events are POSTed as JSON
      script: [
        { host: ["analytics.tiktok.com"], pathRegex: /\/i(18n)?\/pixel\/events\.js(\?|$)/, idParam: "sdkid" }
      ],
      network: [
        // Pixel events — data is in the POST body (decoded separately).
        {
          host: ["analytics.tiktok.com"],
          path: /\/api\/v\d+\/pixel$/,
          extract: { idParams: ["sdkid"] },
          kind: "hit"
        },
        // Loader fetch (also caught as a network script request).
        {
          host: ["analytics.tiktok.com"],
          path: /\/i(18n)?\/pixel\/events\.js$/,
          extract: { idParams: ["sdkid"] },
          kind: "load"
        }
      ],
      global: ["ttq", "TiktokAnalyticsObject"],
      globalKeys: {},
      inline: [
        /ttq\s*\.\s*load\s*\(\s*['"]([A-Za-z0-9]{16,32})['"]\s*\)/ // TODO(verify)
      ],
      docs: "Filter Network tab by `api/v2/pixel` (POST body carries event name) and `pixel/events.js`."
    },

    /* ============================ 6. HOTJAR ========================= */
    {
      key: "hotjar",
      name: "Hotjar",
      vendorNote: "Session replay / heatmaps",
      category: "session-replay",
      idPattern: /\b\d{5,9}\b/,
      script: [
        { host: ["static.hotjar.com"], pathRegex: /\/c\/hotjar-(\d{5,9})\.js(\?|$)/ }
      ],
      network: [
        { hostSuffix: ["hotjar.com", "hotjar.io"], path: /./, extract: { idFromUrl: /hotjar-(\d{5,9})/ }, kind: "hit" }
      ],
      global: ["hj"],
      globalKeys: {},
      inline: [
        /_hjSettings\s*=\s*\{[^}]*hjid\s*:\s*(\d{5,9})/
      ],
      docs: "Filter Network tab by `hotjar` — script `hotjar-<id>.js` carries the site ID."
    },

    /* =========================== 7. CLARITY ========================= */
    {
      key: "clarity",
      name: "Microsoft Clarity",
      vendorNote: "Session replay / heatmaps",
      category: "session-replay",
      idPattern: /\b[A-Za-z0-9]{8,32}\b/,
      script: [
        { host: ["clarity.ms", "*.clarity.ms"], pathRegex: /\/tag\/([A-Za-z0-9_-]{4,32})(\?|$)/ }
      ],
      network: [
        { hostSuffix: ["clarity.ms"], path: /\/collect$/, extract: {}, kind: "hit" }
      ],
      global: ["clarity"],
      globalKeys: {},
      inline: [],
      docs: "Filter Network tab by `clarity.ms/collect` — script path `/tag/<id>` carries the project ID."
    },

    /* ========================== 8. LINKEDIN ========================= */
    {
      key: "linkedin",
      name: "LinkedIn Insight Tag",
      vendorNote: "Advertising",
      category: "advertising",
      idPattern: /\b\d{6,12}\b/,
      script: [
        { host: ["snap.licdn.com"], pathRegex: /\/li\.lms-analytics\/insight\.min\.js(\?|$)/ }
      ],
      network: [
        {
          hostSuffix: ["px.ads.linkedin.com", "linkedin.com"],
          path: /\/collect\/?$/,
          extract: { idParam: "pid" },
          kind: "hit"
        }
      ],
      global: [],
      globalKeys: {},
      inline: [
        /_linkedin_partner_id\s*=\s*['"]?(\d{6,12})['"]?/
      ],
      docs: "Filter Network tab by `px.ads.linkedin.com/collect` — `pid` param is the partner ID."
    },

    /* ========================== 9. PINTEREST ======================== */
    {
      key: "pinterest",
      name: "Pinterest Tag",
      vendorNote: "Advertising",
      category: "advertising",
      idPattern: /\b\d{9,20}\b/,
      script: [
        { host: ["s.pinimg.com"], pathRegex: /\/ct\/core\.js(\?|$)/ }
      ],
      network: [
        {
          hostSuffix: ["ct.pinterest.com"],
          path: /\/v3\/(\?|$)|\/user\/(\?|$)/,
          extract: { idParam: "tid" },
          kind: "hit"
        }
      ],
      global: ["pintrk"],
      globalKeys: {},
      inline: [
        /pintrk\s*\(\s*['"]load['"]\s*,\s*['"](\d{9,20})['"]/
      ],
      docs: "Filter Network tab by `ct.pinterest.com/v3` — `tid` param is the tag ID."
    },

    /* =========================== 10. TWITTER ======================== */
    {
      key: "twitter",
      name: "X / Twitter Pixel",
      vendorNote: "Advertising",
      category: "advertising",
      idPattern: /\b[A-Za-z0-9]{5,20}\b/, // txn_id like 'o8abcd'; TODO(verify)
      script: [
        { host: ["static.ads-twitter.com"], pathRegex: /\/uwt\.js(\?|$)/ }
      ],
      network: [
        {
          hostSuffix: ["t.co", "analytics.twitter.com", "x.com"],
          path: /\/i\/adsct(\?|$)/,
          extract: { idParams: ["txn_id", "p_id"] },
          kind: "hit"
        }
      ],
      global: ["twq"],
      globalKeys: {},
      inline: [
        /twq\s*\(\s*['"]config['"]\s*,\s*['"]([A-Za-z0-9_-]{4,20})['"]/
      ],
      docs: "Filter Network tab by `adsct` — `txn_id` is the pixel ID."
    },

    /* ============================ 11. BING ========================== */
    {
      key: "bing",
      name: "Microsoft Advertising UET",
      vendorNote: "Advertising",
      category: "advertising",
      idPattern: /\b\d{6,12}\b/,
      script: [
        { host: ["bat.bing.com"], pathRegex: /\/bat\.js(\?|$)/ }
      ],
      network: [
        {
          hostSuffix: ["bat.bing.com", "bat.bing.net"],
          path: /\/(p\/)?action\/\d*$/,
          extract: { idParam: "ti" },
          kind: "hit"
        }
      ],
      global: ["uetq", "UET"],
      globalKeys: {},
      inline: [
        // var uet = new UET({ ti: '12345678', ... })
        /new\s+UET\s*\(\s*\{[^}]{0,400}?ti\s*:\s*['"]?(\d{6,12})['"]?/
      ],
      docs: "Filter Network tab by `bat.bing.com/action` — `ti` param is the UET tag ID."
    }
  ];

  /* ------------------------------------------------------------------ */
  /* Lookup helpers                                                     */
  /* ------------------------------------------------------------------ */

  TI.sigByKey = function (key) {
    for (var i = 0; i < TI.signatures.length; i++) {
      if (TI.signatures[i].key === key) return TI.signatures[i];
    }
    return null;
  };

  /** Signature `decoder` field default per tag (see lib/decoders.js). */
  TI.sigDecoder = function (key) {
    var sig = TI.sigByKey(key);
    return sig && sig.decoder ? sig.decoder : key; // decoder name == tag key
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = TI;
  }
})(typeof globalThis !== "undefined" ? globalThis : typeof self !== "undefined" ? self : this);
