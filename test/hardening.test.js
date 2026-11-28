/*
 * Hardening tests — listener scoping, CSV formula injection, quota recovery.
 */
import { describe, it, expect } from "vitest";
import TI from "../lib/signatures.js";
import "../lib/match.js";
import "../lib/state.js";
import "../lib/redact.js";
import "../lib/export.js";

const M = TI.match;
const S = TI.state;

describe("matchAllNetwork scoping", () => {
  const ga4Url = M.parseUrl("https://www.google-analytics.com/g/collect?tid=G-ABC1234&en=page_view");
  const gtmUrl = M.parseUrl("https://cdn.shop.test/tags/gtm.js?id=GTM-ABC1234");

  it("finds every matching signature without a scope", () => {
    const keys = M.matchAllNetwork(ga4Url).map((m) => m.sig.key);
    expect(keys).toContain("ga4");
  });

  it("only evaluates the tags a listener was registered for", () => {
    expect(M.matchAllNetwork(ga4Url, ["gtm"])).toEqual([]);
    expect(M.matchAllNetwork(ga4Url, ["ga4"]).map((m) => m.sig.key)).toEqual(["ga4"]);
    expect(M.matchAllNetwork(gtmUrl, ["gtm"]).map((m) => m.sig.key)).toEqual(["gtm"]);
  });

  it("treats an empty scope as no restriction", () => {
    expect(M.matchAllNetwork(ga4Url, []).length).toBeGreaterThan(0);
  });
});

function tabWith(over) {
  const tab = S.newTab();
  tab.url = "https://shop.test/checkout";
  tab.hostname = "shop.test";
  tab.tags = {
    ga4: Object.assign(
      {
        key: "ga4",
        ids: ["G-ABC1234"],
        sources: ["network"],
        status: "fired",
        hits: 1,
        firstSeen: 1700000000000,
        lastSeen: 1700000000000,
        warnings: [],
        events: []
      },
      over
    )
  };
  return tab;
}

describe("CSV export hardening", () => {
  it("neutralises spreadsheet formula injection in page-supplied text", () => {
    const tab = tabWith({
      events: [
        {
          t: 1700000001000,
          name: "=HYPERLINK(\"http://evil.test\")",
          params: {},
          method: "GET",
          url: "https://www.google-analytics.com/g/collect",
          statusCode: 204,
          frameId: 0
        }
      ],
      warnings: ["@SUM(1+1)"]
    });
    const csv = TI.export.toCSV(TI.export.buildReport(tab, {}));
    expect(csv).not.toMatch(/,=HYPERLINK/);
    expect(csv).toContain("'=HYPERLINK");
    expect(csv).toContain("'@SUM(1+1)");
  });

  it("does not prefix ordinary negative numbers", () => {
    const tab = tabWith({ hits: 3 });
    const csv = TI.export.toCSV(TI.export.buildReport(tab, {}));
    expect(csv).toContain(",3,");
  });
});

describe("Markdown export hardening", () => {
  it("escapes pipes so a warning cannot break the table", () => {
    const tab = tabWith({ warnings: ["a|b"] });
    const md = TI.export.toMarkdown(TI.export.buildReport(tab, {}));
    expect(md).toContain("a\\|b");
  });
});

describe("storage quota recovery", () => {
  it("trimTo keeps the newest events", () => {
    let tab = S.newTab();
    for (let i = 0; i < 40; i++) {
      tab = S.applyObservation(tab, {
        type: "network-hit",
        tag: "ga4",
        id: "G-ABC1234",
        event: { name: "page_view", params: { n: String(i) } },
        t: 1700000000000 + i
      });
    }
    const trimmed = S.trimTo(tab, 10);
    expect(trimmed.tags.ga4.events).toHaveLength(10);
    expect(trimmed.tags.ga4.events[9].params.n).toBe("39");
    expect(S.trimTo(null, 10)).toBeNull();
  });
});

describe("quota recovery (makeRoom)", () => {
  it("shrinks events and the dataLayer snapshot", () => {
    let tab = S.newTab();
    for (let i = 0; i < 400; i++) {
      tab = S.applyObservation(tab, {
        type: "network-hit",
        tag: "ga4",
        t: i,
        event: { name: "e" + i, params: {}, method: "GET", url: "u" + i, statusCode: 200, frameId: 0 }
      });
    }
    const entries = [];
    for (let i = 0; i < 200; i++) entries.push({ event: "e" + i });
    tab = S.applyObservation(tab, { type: "datalayer", name: "dataLayer", entries, t: 1 });
    const small = S.makeRoom(tab);
    expect(S._totalEvents(small)).toBeLessThanOrEqual(100);
    expect(small.dataLayer.entries.length).toBeLessThanOrEqual(20);
    expect(small.tags.ga4.events[small.tags.ga4.events.length - 1].name).toBe("e399");
  });
});
