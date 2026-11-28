/*
 * State-merge logic tests — pure lib/state.js.
 */
import { describe, it, expect } from "vitest";
import TI from "../lib/signatures.js";
import "../lib/match.js";
import "../lib/state.js";

const S = TI.state;

describe("applyObservation", () => {
  it("creates tag state on first observation", () => {
    let tab = S.newTab();
    tab = S.applyObservation(tab, {
      type: "script-found",
      tag: "ga4",
      id: "G-TESTTEST00",
      t: 1000
    });
    expect(tab.tags.ga4.ids).toContain("G-TESTTEST00");
    expect(tab.tags.ga4.sources).toContain("script");
    expect(tab.tags.ga4.status).toBe("installed");
  });

  it("dedupes ids and caps at 50", () => {
    let tab = S.newTab();
    for (let i = 0; i < 60; i++) {
      tab = S.applyObservation(tab, { type: "dom-found", tag: "meta", id: "ID" + i, t: i });
    }
    // duplicates
    tab = S.applyObservation(tab, { type: "dom-found", tag: "meta", id: "ID0", t: 100 });
    expect(tab.tags.meta.ids.length).toBeLessThanOrEqual(S.MAX_IDS_PER_TAG);
    expect(tab.tags.meta.ids.filter((id) => id === "ID0").length).toBe(1);
  });

  it("network hit marks fired and records event", () => {
    let tab = S.newTab();
    tab = S.applyObservation(tab, { type: "script-found", tag: "ga4", t: 1000 });
    tab = S.applyObservation(tab, {
      type: "network-hit",
      tag: "ga4",
      id: "G-TESTTEST00",
      t: 2000,
      event: { name: "page_view", params: { en: "page_view" }, method: "GET", url: "https://x/g/collect", statusCode: 200, frameId: 0 }
    });
    expect(tab.tags.ga4.status).toBe("fired");
    expect(tab.tags.ga4.hits).toBe(1);
    expect(tab.tags.ga4.events[0].name).toBe("page_view");
    expect(tab.tags.ga4.sources).toContain("network");
  });

  it("network error marks blocked", () => {
    let tab = S.newTab();
    tab = S.applyObservation(tab, {
      type: "network-error",
      tag: "hotjar",
      url: "https://x.hotjar.com/c",
      error: "NS_ERROR_TRACKING_URI",
      t: 500
    });
    expect(tab.tags.hotjar.status).toBe("blocked");
    expect(tab.tags.hotjar.events[0].name).toBe("request-blocked");
  });

  it("event cap 500 per tab trims oldest", () => {
    let tab = S.newTab();
    for (let i = 0; i < 600; i++) {
      tab = S.applyObservation(tab, {
        type: "network-hit",
        tag: "ga4",
        t: i,
        event: { name: "e" + i, params: {}, method: "GET", url: "u" + i, statusCode: 200, frameId: 0 }
      });
    }
    const total = Object.values(tab.tags).reduce((n, t) => n + t.events.length, 0);
    expect(total).toBeLessThanOrEqual(S.MAX_EVENTS_PER_TAB);
    // oldest dropped
    const names = tab.tags.ga4.events.map((e) => e.name);
    expect(names).not.toContain("e0");
  });

  it("truncates long values to 200 chars", () => {
    let tab = S.newTab();
    const long = "x".repeat(500);
    tab = S.applyObservation(tab, {
      type: "network-hit",
      tag: "ga4",
      t: 1,
      event: { name: "ev", params: { ep: long }, method: "GET", url: "https://ok.com/a", statusCode: 200, frameId: 0 }
    });
    expect(tab.tags.ga4.events[0].params.ep.length).toBeLessThanOrEqual(S.MAX_VALUE_LEN + 1);
  });

  it("dataLayer snapshot capped at 200 entries", () => {
    let tab = S.newTab();
    const entries = [];
    for (let i = 0; i < 300; i++) entries.push({ event: "e" + i });
    tab = S.applyObservation(tab, { type: "datalayer", name: "customLayer", entries, t: 1 });
    expect(tab.dataLayer.name).toBe("customLayer");
    expect(tab.dataLayer.entries.length).toBe(200);
  });

  it("badge info: green when all fired, orange when installed, red when blocked", () => {
    let tab = S.newTab();
    tab = S.applyObservation(tab, { type: "script-found", tag: "ga4", t: 1 });
    expect(S.badgeInfo(tab).color).toBe("#ea580c");
    tab = S.applyObservation(tab, { type: "network-hit", tag: "ga4", t: 2, event: { name: "page_view", params: {}, method: "GET", url: "u", statusCode: 200, frameId: 0 } });
    expect(S.badgeInfo(tab).color).toBe("#16a34a");
    tab = S.applyObservation(tab, { type: "network-error", tag: "meta", url: "u", error: "NS_ERROR_TRACKING_URI", t: 3 });
    expect(S.badgeInfo(tab).color).toBe("#dc2626");
  });

  it("is idempotent against lost updates (serializable to/from JSON)", () => {
    let tab = S.newTab();
    tab = S.applyObservation(tab, { type: "script-found", tag: "gtm", id: "GTM-ABCD1234", t: 1 });
    const round = JSON.parse(JSON.stringify(tab));
    const again = S.applyObservation(round, { type: "dom-found", tag: "gtm", id: "GTM-ABCD1234", t: 2 });
    expect(again.tags.gtm.ids).toEqual(["GTM-ABCD1234"]);
    expect(again.tags.gtm.sources.sort()).toEqual(["dom", "script"]);
  });
});

describe("summary", () => {
  it("counts by status", () => {
    let tab = S.newTab();
    tab = S.applyObservation(tab, { type: "script-found", tag: "ga4", t: 1 });
    tab = S.applyObservation(tab, { type: "network-hit", tag: "meta", t: 2, event: { name: "PageView", params: {}, method: "GET", url: "u", statusCode: 200, frameId: 0 } });
    tab = S.applyObservation(tab, { type: "network-error", tag: "hotjar", url: "u", error: "NS_ERROR_BLOCKED_BY_CLIENT", t: 3 });
    const s = S.summary(tab);
    expect(s).toMatchObject({ total: 3, fired: 1, installed: 1, blocked: 1 });
  });
});

describe("blocked-hit event cap", () => {
  it("applies the global event cap to network-error events too", () => {
    let tab = S.newTab();
    for (let i = 0; i < 1200; i++) {
      tab = S.applyObservation(tab, {
        type: "network-error",
        tag: "meta",
        url: "https://www.facebook.com/tr/?id=1234567890",
        error: "NS_ERROR_TRACKING_URI",
        t: i
      });
    }
    expect(S._totalEvents(tab)).toBeLessThanOrEqual(S.MAX_EVENTS_PER_TAB);
  });
});
