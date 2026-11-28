/*
 * Tag Inspector — network hit decoders.
 *
 * Each decoder turns a raw request (URL query params + optional decoded POST
 * body) into { name, params }. Pure functions over already-capped strings.
 * Signatures reference decoders by key via `decoder: "<name>"`.
 */
(function (global) {
  "use strict";

  var TI = global.TI || {};
  global.TI = TI;
  TI.decoders = TI.decoders || {};
  var D = TI.decoders;

  /* ------------------------- helpers ------------------------- */

  function num(v) {
    var n = Number(v);
    return isNaN(n) ? v : n;
  }

  /* GA4: en (event), ep.* / epn.* params, dl (page), gcs (consent).
   * POST hits put the same fields in a urlencoded/JSON body, so the body is
   * merged under the URL query (the query wins if both are present). */
  D.ga4 = function (query, body) {
    var src = query;
    if (body && typeof body === "object" && !Array.isArray(body)) {
      src = Object.assign({}, body, query);
    }
    var params = {};
    var names = Object.keys(src);
    for (var i = 0; i < names.length; i++) {
      var k = names[i];
      if (k.indexOf("ep.") === 0 || k.indexOf("epn.") === 0) {
        params[k] = src[k];
      }
    }
    if (src.en) params.event = src.en;
    if (src.dl) params.page_location = src.dl;
    if (src.gcs) params.gcs = src.gcs;
    if (src.gcd) params.gcd = src.gcd;
    var name = src.en || "page_view";
    return { name: name, params: params };
  };

  /* Meta: ev (event), cd[*] custom data (flattened), ud[*] always redacted later. */
  D.meta = function (query) {
    var params = {};
    if (query.ev) params.ev = query.ev;
    var names = Object.keys(query);
    for (var i = 0; i < names.length; i++) {
      var k = names[i];
      if (k.indexOf("cd[") === 0) params[k] = query[k];
      else if (k.indexOf("ud[") === 0) params[k] = "[redacted]"; // never keep
      else if (k === "dl" || k === "dpo" || k === "dpr") params[k] = query[k];
    }
    return { name: query.ev || "PageView", params: params };
  };

  /* TikTok: POST body { events: [{ event, properties }] }, pixel code in body. */
  D.tiktok = function (query, body) {
    var out = { name: "", params: {} };
    if (body && typeof body === "object") {
      if (Array.isArray(body.events) && body.events.length) {
        out.name = body.events[0].event || "";
        var props = body.events[0].properties || {};
        var keys = Object.keys(props);
        for (var i = 0; i < keys.length && i < 32; i++) {
          out.params[keys[i]] = String(props[keys[i]]);
        }
      }
      if (body.pixel_code) out.params.pixel_code = body.pixel_code;
    }
    if (!out.name && query.event) out.name = query.event;
    return out;
  };

  /* Pinterest: tid=, event=, value/currency. */
  D.pinterest = function (query) {
    var params = {};
    if (query.event) params.event = query.event;
    if (query.value !== undefined) params.value = num(query.value);
    if (query.currency) params.currency = query.currency;
    if (query.order_id) params.order_id = query.order_id;
    if (query.product_ids) params.product_ids = query.product_ids;
    return { name: query.event || "pageview", params: params };
  };

  /* LinkedIn: pid (partner id), conversionId, ats? we show conversionId. */
  D.linkedin = function (query) {
    var params = {};
    if (query.pid) params.pid = query.pid;
    if (query.conversionId) params.conversion = query.conversionId;
    if (query.li_fat_id) params.li_fat_id = "[redacted]"; // visitor id: redact
    return { name: query.conversionId ? "conversion" : "collect", params: params };
  };

  /* Bing UET: ti (tag id), evt/ea/ec/el/ev, gc (category) etc. */
  D.bing = function (query) {
    var params = {};
    if (query.evt) params.evt = query.evt;
    if (query.ea) params.action = query.ea;
    if (query.ec) params.category = query.ec;
    if (query.el) params.label = query.el;
    if (query.ev !== undefined) params.value = query.ev;
    var name = query.evt === "view" ? "page_view" : query.evt || (query.ea ? "custom" : "view");
    return { name: name, params: params };
  };

  /* Twitter/X: txn_id (pixel), events=custom params. */
  D.twitter = function (query) {
    var params = {};
    if (query.txn_id) params.txn_id = query.txn_id;
    if (query.p_id) params.p_id = query.p_id;
    if (query.events) params.events = query.events;
    if (query.tw) params.tw = query.tw;
    return { name: params.events || (query.txn_id ? "pageview" : "adsct"), params: params };
  };

  /* Google Ads conversion: label, value, currency_code. */
  D.gads = function (query, _body, _url) {
    var params = {};
    if (query.label) params.label = query.label;
    if (query.value !== undefined) params.value = num(query.value);
    if (query.currency_code) params.currency = query.currency_code;
    if (query.transaction_id) params.transaction_id = query.transaction_id;
    return { name: params.label ? "conversion " + params.label : "conversion", params: params };
  };

  /* GA4 consent-only or debug endpoints: minimal. */
  D.generic = function (query) {
    var params = {};
    var keys = Object.keys(query);
    for (var i = 0; i < keys.length && i < 40; i++) {
      params[keys[i]] = query[keys[i]];
    }
    return { name: "request", params: params };
  };

  D.hotjar = function (query) {
    return { name: "session/recording traffic seen", params: { host: query._hjDomain || "" } };
  };
  D.clarity = function () {
    return { name: "session/recording traffic seen", params: {} };
  };
  D.gtm = function (query) {
    var params = {};
    if (query.id) params.container = query.id;
    if (query.l) params.dataLayerName = query.l;
    return { name: "container-load", params: params };
  };
  D.ua = function (query, body) {
    var src = query;
    if (body && typeof body === "object" && !Array.isArray(body)) {
      src = Object.assign({}, body, query);
    }
    var params = {};
    if (src.t) params.hitType = src.t;
    if (src.ea) params.action = src.ea;
    if (src.ec) params.category = src.ec;
    if (src.dl) params.page = src.dl;
    if (src.dp) params.path = src.dp;
    return { name: src.t || "pageview", params: params };
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = TI;
  }
})(typeof globalThis !== "undefined" ? globalThis : typeof self !== "undefined" ? self : this);
