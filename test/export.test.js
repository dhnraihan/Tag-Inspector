/*
 * Export tests — pure lib/export.js (JSON / CSV / Markdown / copy IDs).
 */
import { describe, it, expect } from "vitest";
import TI from "../lib/signatures.js";
import "../lib/state.js";
import "../lib/redact.js";
import "../lib/export.js";

const X = TI.export;
const QUOTE = String.fromCharCode(34);

function tag(key, over) {
  return Object.assign(
    {
      key,
      ids: [],
      sources: ["network"],
      status: "fired",
      hits: 1,
      firstSeen: 1700000000000,
      lastSeen: 1700000001000,
      warnings: [],
      events: []
    },
    over
  );
}

function sampleTab() {
  return {
    url: "https://shop.test/checkout?email=a@b.com#step2",
    hostname: "shop.test",
    tags: {
      clarity: tag("clarity", { status: "installed", hits: 0, ids: ["abc123def"] }),
      ga4: tag("ga4", {
        ids: ["G-TESTTEST00"],
        hits: 2,
        events: [
          { t: 1700000001000, name: "page_view", params: { en: "page_view", gcs: "G111" }, method: "GET", url: "https://www.google-analytics.com/g/collect?tid=G-TESTTEST00&en=page_view", statusCode: 204, frameId: 0 },
          { t: 1700000002000, name: "purchase", params: { "ud[em]": "a@b.com" }, method: "POST", url: "https://www.google-analytics.com/g/collect", statusCode: 204, frameId: 0 }
        ]
      }),
      meta: tag("meta", { ids: ["123456789012345"], status: "fired" }),
      gtm: tag("gtm", { ids: ["GTM-TEST1234"], sources: ["script", "dom", "global"] })
    }
  };
}

describe("buildReport", () => {
  it("strips query and fragment from the page URL by default", () => {
    const r = X.buildReport(sampleTab(), {});
    expect(r.page.url).toBe("https://shop.test/checkout");
    expect(r.page.hostname).toBe("shop.test");
    expect(r.generator).toBe("Tag Inspector");
  });

  it("keeps the full URL when query retention is enabled", () => {
    const r = X.buildReport(sampleTab(), { keepQuery: true });
    expect(r.page.url).toContain("?email=");
  });

  it("orders tags by category: manager, analytics, advertising, replay", () => {
    const r = X.buildReport(sampleTab(), {});
    expect(r.tags.map((t) => t.key)).toEqual(["gtm", "ga4", "meta", "clarity"]);
  });

  it("redacts sensitive event params and event URLs", () => {
    const r = X.buildReport(sampleTab(), {});
    const ga4 = r.tags.find((t) => t.key === "ga4");
    const purchase = ga4.events.find((e) => e.name === "purchase");
    expect(purchase.params["ud[em]"]).toBe("[redacted]");
    expect(JSON.stringify(r)).not.toContain("a@b.com");
    expect(ga4.events[0].url).toBe("https://www.google-analytics.com/g/collect");
  });

  it("summarises statuses", () => {
    const r = X.buildReport(sampleTab(), {});
    expect(r.summary).toEqual({ total: 4, fired: 3, installed: 1, blocked: 0, warnings: 0 });
  });

  it("survives an empty tab", () => {
    const r = X.buildReport({ url: "https://x.test/", hostname: "x.test", tags: {} }, {});
    expect(r.tags).toEqual([]);
    expect(X.toMarkdown(r)).toContain("_No tags detected._");
  });
});

describe("toJSON", () => {
  it("round-trips", () => {
    const json = X.toJSON(X.buildReport(sampleTab(), {}));
    const parsed = JSON.parse(json);
    expect(parsed.tags.length).toBe(4);
    expect(json).toContain(QUOTE + "generator" + QUOTE);
  });
});

describe("toCSV", () => {
  it("uses CRLF, a header row and one row per tag plus one per event", () => {
    const csv = X.toCSV(X.buildReport(sampleTab(), {}));
    const rows = csv.split("\r\n");
    expect(rows[0].startsWith("page_url,scanned_at,tag_key")).toBe(true);
    expect(rows.length).toBe(7);
    expect(csv).not.toContain("\n\n");
  });

  it("quotes cells containing commas", () => {
    const report = {
      page: { url: "https://x.test/", hostname: "x.test", scannedAt: "2024-01-01T00:00:00.000Z" },
      summary: { total: 1 },
      tags: [tag("ga4", { ids: ["G-1"], events: [{ t: 1700000000000, name: "weird, name", params: {}, method: "GET", statusCode: 200 }] })]
    };
    expect(X.toCSV(report)).toContain(QUOTE + "weird, name" + QUOTE);
  });

  it("doubles embedded quotes", () => {
    const name = "say " + QUOTE + "hi" + QUOTE;
    const report = {
      page: { url: "https://x.test/", hostname: "x.test", scannedAt: "2024-01-01T00:00:00.000Z" },
      summary: { total: 1 },
      tags: [tag("ga4", { ids: ["G-1"], events: [{ t: 1700000000000, name, params: {}, method: "GET", statusCode: 200 }] })]
    };
    expect(X.toCSV(report)).toContain(QUOTE + "say " + QUOTE + QUOTE + "hi" + QUOTE + QUOTE + QUOTE);
  });

  it("caps event rows at 50 per tag", () => {
    const events = [];
    for (let i = 0; i < 60; i++) events.push({ t: 1700000000000 + i, name: "e" + i, params: {}, method: "GET", statusCode: 200 });
    const report = X.buildReport({ url: "https://x.test/", hostname: "x.test", tags: { ga4: tag("ga4", { ids: ["G-1"], events }) } }, {});
    const rows = X.toCSV(report).split("\r\n");
    expect(rows.length).toBe(1 + 1 + 50);
  });
});

describe("toMarkdown", () => {
  it("produces a readable report grouped by category", () => {
    const md = X.toMarkdown(X.buildReport(sampleTab(), {}));
    expect(md.startsWith("# Tag Inspector — Page Audit")).toBe(true);
    expect(md).toContain("## tag-manager");
    expect(md).toContain("## analytics");
    expect(md).toContain("| Tag | Status | IDs | Sources | Hits | Warnings |");
    expect(md).toContain("GTM-TEST1234");
    expect(md).toContain("**Tags:** 4 (3 fired, 1 installed, 0 blocked)");
  });
});

describe("allIds", () => {
  it("flattens every ID once, in tag order", () => {
    expect(X.allIds(sampleTab())).toEqual(["abc123def", "G-TESTTEST00", "123456789012345", "GTM-TEST1234"]);
  });

  it("ignores tags without ids", () => {
    expect(X.allIds({ tags: {} })).toEqual([]);
  });
});
