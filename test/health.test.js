/*
 * Health-check tests — pure lib/health.js.
 */
import { describe, it, expect } from "vitest";
import TI from "../lib/signatures.js";
import "../lib/health.js";

const H = TI.health;

function tag(over) {
  return Object.assign(
    { key: "ga4", ids: [], sources: ["network"], status: "fired", hits: 1, firstSeen: 0, lastSeen: 0, events: [], warnings: [] },
    over
  );
}

function tabWith(tags) {
  const tab = { hostname: "example.com", url: "https://example.com/", tags: {}, dataLayer: { entries: [] } };
  for (const t of tags) tab.tags[t.key] = t;
  return tab;
}

const codes = (checks) => checks.map((c) => c.code);

describe("decodeConsentCode", () => {
  it("decodes G100 as fully denied and G111 as fully granted", () => {
    expect(H.decodeConsentCode("G100")).toEqual({ ad_storage: "denied", analytics_storage: "denied" });
    expect(H.decodeConsentCode("G111")).toEqual({ ad_storage: "granted", analytics_storage: "granted" });
  });

  it("rejects malformed codes", () => {
    for (const bad of ["", "G10", "G1000", "X100", "G1xx", null, undefined, 100]) {
      expect(H.decodeConsentCode(bad)).toBeNull();
    }
  });
});

describe("runAll", () => {
  it("is silent when health checks are disabled", () => {
    const tab = tabWith([tag({ status: "blocked" })]);
    expect(H.runAll(tab, { healthChecksEnabled: false })).toEqual([]);
  });

  it("handles missing or empty tabs", () => {
    expect(H.runAll(null, {})).toEqual([]);
    expect(H.runAll({ tags: {} }, {})).toEqual([]);
  });

  it("flags blocked tags", () => {
    const checks = H.runAll(tabWith([tag({ status: "blocked" })]), {});
    expect(codes(checks)).toContain("blocked-request");
    expect(checks[0].messageKey).toBe("healthBlockedRequest");
  });

  it("flags installed tags that never fired within the timeout", () => {
    const stale = tabWith([tag({ status: "installed", firstSeen: Date.now() - 60000 })]);
    expect(codes(H.runAll(stale, { notFiredTimeoutMs: 5000 }))).toContain("not-fired");

    const fresh = tabWith([tag({ status: "installed", firstSeen: Date.now() - 100 })]);
    expect(codes(H.runAll(fresh, { notFiredTimeoutMs: 5000 }))).not.toContain("not-fired");
  });

  it("flags duplicate page views within two seconds", () => {
    const t = tag({
      events: [
        { t: 1000, name: "page_view", params: {} },
        { t: 1500, name: "page_view", params: {} }
      ]
    });
    expect(codes(H.runAll(tabWith([t]), {}))).toContain("duplicate-pageview");
  });

  it("does not flag page views further apart", () => {
    const t = tag({
      events: [
        { t: 1000, name: "page_view", params: {} },
        { t: 9000, name: "page_view", params: {} }
      ]
    });
    expect(codes(H.runAll(tabWith([t]), {}))).not.toContain("duplicate-pageview");
  });

  it("flags legacy Universal Analytics", () => {
    const checks = H.runAll(tabWith([tag({ key: "ua" })]), {});
    expect(codes(checks)).toContain("legacy-ua");
  });

  it("flags denied Consent Mode storage on GA4 hits", () => {
    const t = tag({ events: [{ t: 1, name: "page_view", params: { gcs: "G100" } }] });
    expect(codes(H.runAll(tabWith([t]), {}))).toContain("consent-denied");

    const granted = tag({ events: [{ t: 1, name: "page_view", params: { gcs: "G111" } }] });
    expect(codes(H.runAll(tabWith([granted]), {}))).not.toContain("consent-denied");
  });

  it("reports multiple GTM containers and multiple IDs", () => {
    const gtm = tag({ key: "gtm", ids: ["GTM-AAA111", "GTM-BBB222"], sources: ["script"] });
    const checks = H.runAll(tabWith([gtm]), {});
    expect(codes(checks)).toContain("multi-gtm");
    expect(codes(checks)).toContain("multi-id");
  });

  it("flags detection through several mechanisms", () => {
    const t = tag({ sources: ["script", "dom", "network"] });
    expect(codes(H.runAll(tabWith([t]), {}))).toContain("multi-mechanism");
  });
});

describe("attach", () => {
  it("copies the tab and attaches translatable warnings", () => {
    const tab = tabWith([tag({ status: "blocked" })]);
    const checks = H.runAll(tab, {});
    const enriched = H.attach(tab, checks);
    expect(enriched).not.toBe(tab);
    expect(enriched.tags.ga4.warnings).toEqual(["healthBlockedRequest"]);
    // input untouched
    expect(tab.tags.ga4.warnings).toEqual([]);
  });

  it("clears stale warnings and tolerates unknown tag keys", () => {
    const tab = tabWith([tag({ warnings: ["old"] })]);
    const enriched = H.attach(tab, [{ tagKey: "nope", message: "x" }]);
    expect(enriched.tags.ga4.warnings).toEqual([]);
  });
});
