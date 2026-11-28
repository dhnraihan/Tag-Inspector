/*
 * Decoder tests — pure lib/decoders.js. Realistic beacon shapes, plus the
 * promise that decoded params never leak raw personal data.
 */
import { describe, it, expect } from "vitest";
import TI from "../lib/decoders.js";

const D = TI.decoders;

describe("ga4", () => {
  it("decodes a g/collect page_view", () => {
    const out = D.ga4({
      v: "2",
      tid: "G-TESTTEST00",
      en: "purchase",
      "ep.currency": "BDT",
      "epn.value": "42.5",
      dl: "https://shop.example/checkout",
      gcs: "G111"
    });
    expect(out.name).toBe("purchase");
    expect(out.params["ep.currency"]).toBe("BDT");
    expect(out.params.page_location).toBe("https://shop.example/checkout");
    expect(out.params.gcs).toBe("G111");
  });

  it("falls back to page_view and accepts a JSON body", () => {
    expect(D.ga4({}, null).name).toBe("page_view");
    expect(D.ga4({}, { en: "scroll" }).name).toBe("scroll");
  });
});

describe("meta", () => {
  it("flattens custom data and never keeps user data", () => {
    const out = D.meta({ ev: "AddToCart", "cd[value]": "9.99", "ud[em]": "a@b.com", dl: "https://x.test/" });
    expect(out.name).toBe("AddToCart");
    expect(out.params["cd[value]"]).toBe("9.99");
    expect(out.params["ud[em]"]).toBe("[redacted]");
    expect(JSON.stringify(out)).not.toContain("a@b.com");
  });

  it("defaults to PageView", () => {
    expect(D.meta({}).name).toBe("PageView");
  });
});

describe("tiktok", () => {
  it("reads the event array from the POST body", () => {
    const out = D.tiktok({}, {
      pixel_code: "TESTSDKID1234567890",
      events: [{ event: "CompletePayment", properties: { value: 12, currency: "USD" } }]
    });
    expect(out.name).toBe("CompletePayment");
    expect(out.params.value).toBe("12");
    expect(out.params.currency).toBe("USD");
    expect(out.params.pixel_code).toBe("TESTSDKID1234567890");
  });

  it("falls back to a query event and tolerates junk bodies", () => {
    expect(D.tiktok({ event: "ViewContent" }, null).name).toBe("ViewContent");
    expect(D.tiktok({}, { events: [] }).name).toBe("");
    expect(D.tiktok({}, "not-an-object").name).toBe("");
  });
});

describe("pinterest / linkedin / bing / twitter / gads", () => {
  it("pinterest numbers and keeps commerce fields", () => {
    const out = D.pinterest({ event: "checkout", value: "12.50", currency: "USD", order_id: "o1" });
    expect(out.name).toBe("checkout");
    expect(out.params.value).toBe(12.5);
    expect(out.params.order_id).toBe("o1");
  });

  it("linkedin reports conversions and redacts the visitor id", () => {
    const out = D.linkedin({ pid: "1122334", conversionId: "999", li_fat_id: "abc" });
    expect(out.name).toBe("conversion");
    expect(out.params.conversion).toBe("999");
    expect(out.params.li_fat_id).toBe("[redacted]");
    expect(D.linkedin({ pid: "1" }).name).toBe("collect");
  });

  it("bing maps view and custom events", () => {
    expect(D.bing({ evt: "view" }).name).toBe("page_view");
    const custom = D.bing({ ea: "Click", ec: "cat", el: "label", ev: "5" });
    expect(custom.name).toBe("custom");
    expect(custom.params.action).toBe("Click");
    expect(custom.params.value).toBe("5");
  });

  it("twitter uses the event payload when present", () => {
    expect(D.twitter({ events: "tw-abc", txn_id: "tw-1" }).name).toBe("tw-abc");
    expect(D.twitter({ txn_id: "tw-1" }).name).toBe("pageview");
    expect(D.twitter({}).name).toBe("adsct");
  });

  it("google ads names conversions after their label", () => {
    const out = D.gads({ label: "abcDEF", value: "9.50", currency_code: "USD" });
    expect(out.name).toBe("conversion abcDEF");
    expect(out.params.value).toBe(9.5);
    expect(D.gads({}).name).toBe("conversion");
  });
});

describe("generic / hotjar / clarity / gtm / ua", () => {
  it("generic copies at most 40 parameters", () => {
    const query = {};
    for (let i = 0; i < 60; i++) query["k" + i] = String(i);
    const out = D.generic(query);
    expect(out.name).toBe("request");
    expect(Object.keys(out.params).length).toBe(40);
  });

  it("session-replay decoders stay descriptive and tiny", () => {
    expect(D.hotjar({ _hjDomain: "x.test" }).params.host).toBe("x.test");
    expect(D.clarity({}).name).toMatch(/session/);
    expect(Object.keys(D.clarity({}).params)).toEqual([]);
  });

  it("gtm exposes container and dataLayer name", () => {
    const out = D.gtm({ id: "GTM-TEST1234", l: "myLayer" });
    expect(out.name).toBe("container-load");
    expect(out.params.container).toBe("GTM-TEST1234");
    expect(out.params.dataLayerName).toBe("myLayer");
  });

  it("universal analytics maps hit type and event fields", () => {
    const out = D.ua({ t: "event", ea: "play", ec: "video", dl: "https://x.test/" });
    expect(out.name).toBe("event");
    expect(out.params.hitType).toBe("event");
    expect(out.params.action).toBe("play");
    expect(D.ua({}).name).toBe("pageview");
  });

  it("every decoder returns a serialisable { name, params }", () => {
    for (const key of Object.keys(D)) {
      const out = D[key]({ en: "x", ev: "y", event: "z" }, { events: [{ event: "e", properties: { a: 1 } }] });
      expect(typeof out.name).toBe("string");
      expect(out.params && typeof out.params === "object").toBe(true);
      expect(() => JSON.stringify(out)).not.toThrow();
    }
  });
});

describe("POST body decoding", () => {
  it("decodes a urlencoded GA4 body (event name + params)", () => {
    const out = D.ga4({}, { v: "2", en: "scroll", dl: "https://ex.com/p?q=1", "ep.percent": "50" });
    expect(out.name).toBe("scroll");
    expect(out.params.event).toBe("scroll");
    expect(out.params["ep.percent"]).toBe("50");
  });

  it("decodes a urlencoded legacy UA body", () => {
    const out = D.ua({}, { v: "1", t: "event", ea: "click", ec: "cta" });
    expect(out.name).toBe("event");
    expect(out.params.action).toBe("click");
    expect(out.params.category).toBe("cta");
  });

  it("lets URL query win over the body", () => {
    const out = D.ga4({ en: "purchase" }, { en: "scroll" });
    expect(out.name).toBe("purchase");
  });
});
