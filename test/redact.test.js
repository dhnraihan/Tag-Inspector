/*
 * Redaction + export + health + decoder tests.
 */
import { describe, it, expect } from "vitest";
import TI from "../lib/signatures.js";
import "../lib/match.js";
import "../lib/state.js";
import "../lib/redact.js";
import "../lib/export.js";
import "../lib/health.js";
import "../lib/decoders.js";

describe("redaction", () => {
  const R = TI.redact;

  it("flags sensitive keys", () => {
    expect(R.isSensitiveKey("email")).toBe(true);
    expect(R.isSensitiveKey("user_id")).toBe(true);
    expect(R.isSensitiveKey("ud[fn]")).toBe(true);
    expect(R.isSensitiveKey("em")).toBe(true);
    expect(R.isSensitiveKey("page")).toBe(false);
    expect(R.isSensitiveKey("event")).toBe(false);
  });

  it("redacts sensitive values but keeps keys", () => {
    const out = R.redactParams({ email: "a@b.com", ep: { user_id: "42" }, en: "page_view" });
    expect(out.email).toBe("[redacted]");
    expect(out.ep.user_id).toBe("[redacted]");
    expect(out.en).toBe("page_view");
  });

  it("always redacts ud[*] (Meta advanced matching)", () => {
    const out = R.redactParams({ "ud[ph]": "+15551234567", "ud[fn]": "Jane" });
    expect(out["ud[ph]"]).toBe("[redacted]");
    expect(out["ud[fn]"]).toBe("[redacted]");
  });

  it("can be disabled explicitly", () => {
    const out = R.redactParams({ email: "a@b.com" }, { enabled: false });
    expect(out.email).toBe("a@b.com");
  });

  it("strips query and fragment from page URL by default", () => {
    expect(R.redactUrl("https://ex.com/p?utm_source=x#top")).toBe("https://ex.com/p");
    expect(R.redactUrl("https://ex.com/p?utm_source=x#top", { keepQuery: true })).toBe(
      "https://ex.com/p?utm_source=x#top"
    );
  });

  it("redactTagState returns a copy and redacts events", () => {
    const tagState = {
      key: "meta",
      ids: ["123"],
      sources: ["network"],
      status: "fired",
      hits: 1,
      firstSeen: 1,
      lastSeen: 2,
      warnings: [],
      events: [{ t: 3, name: "PageView", params: { em: "x@y.z" }, method: "GET", url: "https://f.com/tr/?id=1", statusCode: 200, frameId: 0 }]
    };
    const out = R.redactTagState(tagState);
    expect(out.events[0].params.em).toBe("[redacted]");
    expect(out.events[0].url).toBe("https://f.com/tr/");
    expect(tagState.events[0].params.em).toBe("x@y.z"); // not mutated
  });
});

describe("export", () => {
  const X = TI.export;

  function sampleTab() {
    let tab = TI.state.newTab();
    tab = TI.state.applyObservation(tab, { type: "page-info", url: "https://shop.example.com/products?utm=x", hostname: "shop.example.com", t: 1 });
    tab = TI.state.applyObservation(tab, { type: "script-found", tag: "ga4", id: "G-TESTTEST00", t: 2 });
    tab = TI.state.applyObservation(tab, {
      type: "network-hit",
      tag: "ga4",
      t: 3,
      event: { name: "page_view", params: { en: "page_view" }, method: "GET", url: "https://region1.google-analytics.com/g/collect?v=2", statusCode: 200, frameId: 0 }
    });
    return tab;
  }

  it("buildReport sorts by category and redacts", () => {
    const report = X.buildReport(sampleTab());
    expect(report.page.url).toBe("https://shop.example.com/products");
    expect(report.summary.total).toBe(1);
    expect(report.tags[0].category).toBe("analytics");
  });

  it("toJSON is valid JSON", () => {
    const report = X.buildReport(sampleTab());
    expect(JSON.parse(X.toJSON(report)).tags.length).toBe(1);
  });

  it("toCSV has header and rows", () => {
    const report = X.buildReport(sampleTab());
    const csv = X.toCSV(report);
    const lines = csv.split("\r\n");
    expect(lines[0]).toContain("tag_key");
    expect(lines.length).toBeGreaterThanOrEqual(3); // header + tag + event
  });

  it("toCSV escapes commas and quotes", () => {
    const report = {
      page: { url: "https://x.com/a,b", scannedAt: "now" },
      summary: { total: 1 },
      tags: [{ key: "k", name: 'He said "hi", ok', category: "analytics", status: "fired", ids: [], sources: [], hits: 0, warnings: [], events: [] }]
    };
    const csv = X.toCSV(report);
    expect(csv).toContain('"He said ""hi"", ok"');
  });

  it("toMarkdown includes tag table", () => {
    const report = X.buildReport(sampleTab());
    const md = X.toMarkdown(report);
    expect(md).toContain("# Tag Inspector — Page Audit");
    expect(md).toContain("Google Analytics 4");
    expect(md).toContain("fired");
  });

  it("allIds collects unique IDs across tags", () => {
    let tab = sampleTab();
    tab = TI.state.applyObservation(tab, { type: "script-found", tag: "gtm", id: "GTM-ABCD1234", t: 4 });
    tab = TI.state.applyObservation(tab, { type: "script-found", tag: "meta", id: "123", t: 5 });
    tab = TI.state.applyObservation(tab, { type: "script-found", tag: "meta", id: "123", t: 6 });
    const ids = X.allIds(tab);
    expect(ids).toEqual(["G-TESTTEST00", "GTM-ABCD1234", "123"]);
  });
});

describe("health", () => {
  const H = TI.health;

  it("decodes consent code G100 as denied / G111 as granted", () => {
    expect(H.decodeConsentCode("G100")).toMatchObject({ ad_storage: "denied", analytics_storage: "denied" });
    expect(H.decodeConsentCode("G111")).toMatchObject({ ad_storage: "granted", analytics_storage: "granted" });
    expect(H.decodeConsentCode("GXX")).toBe(null);
  });

  it("flags installed-but-not-fired after timeout", () => {
    let tab = TI.state.newTab();
    tab = TI.state.applyObservation(tab, { type: "script-found", tag: "ga4", t: 1 });
    // manipulate timestamps
    tab.tags.ga4.firstSeen = Date.now() - 10000;
    const checks = H.runAll(tab, { notFiredTimeoutMs: 5000 });
    expect(checks.some((c) => c.tagKey === "ga4" && c.code === "not-fired")).toBe(true);
  });

  it("flags blocked tags", () => {
    let tab = TI.state.newTab();
    tab = TI.state.applyObservation(tab, { type: "network-error", tag: "hotjar", url: "u", error: "NS_ERROR_TRACKING_URI", t: 1 });
    expect(H.runAll(tab, {}).some((c) => c.code === "blocked-request")).toBe(true);
  });

  it("flags legacy UA", () => {
    let tab = TI.state.newTab();
    tab = TI.state.applyObservation(tab, { type: "network-hit", tag: "ua", t: 1, event: { name: "pageview", params: {}, method: "GET", url: "u", statusCode: 200, frameId: 0 } });
    expect(H.runAll(tab, {}).some((c) => c.code === "legacy-ua")).toBe(true);
  });

  it("flags duplicate page-view within 2s", () => {
    let tab = TI.state.newTab();
    tab = TI.state.applyObservation(tab, { type: "network-hit", tag: "ga4", t: 1000, event: { name: "page_view", params: {}, method: "GET", url: "u1", statusCode: 200, frameId: 0 } });
    tab = TI.state.applyObservation(tab, { type: "network-hit", tag: "ga4", t: 1500, event: { name: "page_view", params: {}, method: "GET", url: "u2", statusCode: 200, frameId: 0 } });
    expect(H.runAll(tab, {}).some((c) => c.code === "duplicate-pageview")).toBe(true);
  });

  it("flags multiple GTM containers", () => {
    let tab = TI.state.newTab();
    tab = TI.state.applyObservation(tab, { type: "script-found", tag: "gtm", id: "GTM-AAA1111", t: 1 });
    tab = TI.state.applyObservation(tab, { type: "script-found", tag: "gtm", id: "GTM-BBB2222", t: 2 });
    expect(H.runAll(tab, {}).some((c) => c.code === "multi-gtm")).toBe(true);
  });

  it("attach groups warnings into tag states without mutating input", () => {
    let tab = TI.state.newTab();
    tab = TI.state.applyObservation(tab, { type: "network-error", tag: "hotjar", url: "u", error: "NS_ERROR_TRACKING_URI", t: 1 });
    const checks = H.runAll(tab, {});
    const enriched = H.attach(tab, checks);
    expect(enriched.tags.hotjar.warnings.length).toBeGreaterThan(0);
    expect(tab.tags.hotjar.warnings).toEqual([]);
  });
});

describe("decoders", () => {
  const D = TI.decoders;

  it("ga4 extracts en, ep.*, dl, gcs", () => {
    const out = D.ga4({ en: "click", "ep.link_url": "https://x", dl: "https://p", gcs: "G100" });
    expect(out.name).toBe("click");
    expect(out.params["ep.link_url"]).toBe("https://x");
    expect(out.params.gcs).toBe("G100");
  });

  it("meta extracts ev and cd[*, redacts ud[*]", () => {
    const out = D.meta({ ev: "AddToCart", "cd[value]": "9.99", "ud[em]": "x@y.z" });
    expect(out.name).toBe("AddToCart");
    expect(out.params["cd[value]"]).toBe("9.99");
    expect(out.params["ud[em]"]).toBe("[redacted]");
  });

  it("tiktok reads POST body", () => {
    const out = D.tiktok({}, { events: [{ event: "PlaceAnOrder", properties: { currency: "USD" } }], pixel_code: "ABC" });
    expect(out.name).toBe("PlaceAnOrder");
    expect(out.params.currency).toBe("USD");
    expect(out.params.pixel_code).toBe("ABC");
  });

  it("bing maps evt/ea/ec/el/ev", () => {
    const out = D.bing({ evt: "user", ea: "Click", ec: "Nav", el: "Header", ev: "5" });
    expect(out.name).toBe("user");
    expect(out.params).toMatchObject({ action: "Click", category: "Nav", label: "Header", value: "5" });
  });

  it("gads extracts label/value/currency", () => {
    const out = D.gads({ label: "BUY-XYZ", value: "100", currency_code: "EUR" });
    expect(out.name).toContain("BUY-XYZ");
    expect(out.params.currency).toBe("EUR");
  });

  it("ua maps hit type", () => {
    const out = D.ua({ t: "event", ea: "play", ec: "video" });
    expect(out.name).toBe("event");
    expect(out.params.action).toBe("play");
  });
});

describe("URL-valued params", () => {
  const R = TI.redact;

  it("strips the query string from dl / page_location", () => {
    const out = R.redactParams({
      dl: "https://shop.test/p?utm_source=x&email=a%40b.c#top",
      page_location: "https://shop.test/y?secret=1"
    });
    expect(out.dl).toBe("https://shop.test/p");
    expect(out.page_location).toBe("https://shop.test/y");
  });

  it("keeps the query when keepQuery is set", () => {
    const out = R.redactParams({ dl: "https://shop.test/p?q=1" }, { keepQuery: true });
    expect(out.dl).toBe("https://shop.test/p?q=1");
  });

  it("keeps raw params when redaction is explicitly disabled", () => {
    const out = R.redactParams({ dl: "https://shop.test/p?q=1" }, { enabled: false });
    expect(out.dl).toBe("https://shop.test/p?q=1");
  });
});
