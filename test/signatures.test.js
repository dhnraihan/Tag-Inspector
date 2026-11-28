/*
 * Signature matching tests — positive and negative fixtures for all 11 tags.
 */
import { describe, it, expect } from "vitest";
import TI from "../lib/signatures.js";
import "../lib/match.js";

const M = TI.match;

function parse(url) {
  return M.parseUrl(url);
}

describe("parseUrl", () => {
  it("parses scheme/host/path/query", () => {
    const p = parse("https://www.google-analytics.com/g/collect?v=2&tid=G-ABC12345");
    expect(p.host).toBe("www.google-analytics.com");
    expect(p.path).toBe("/g/collect");
    expect(p.query).toBe("v=2&tid=G-ABC12345");
  });

  it("strips ports and userinfo", () => {
    const p = parse("https://user:pw@example.com:8080/x?y=1");
    expect(p.host).toBe("example.com");
  });

  it("rejects garbage", () => {
    expect(parse("")).toBe(null);
    expect(parse(null)).toBe(null);
  });
});

describe("host matching", () => {
  it("wildcard *", () => {
    expect(M.hostMatchesAny(["*"], "anything.example")).toBe(true);
  });
  it("exact and subdomain", () => {
    expect(M.hostMatchesAny(["googletagmanager.com"], "googletagmanager.com")).toBe(true);
    expect(M.hostMatchesAny(["googletagmanager.com"], "www.googletagmanager.com")).toBe(false);
  });
  it("hostSuffix includes subdomains", () => {
    expect(M.hostInSuffixes(["google-analytics.com"], "region1.google-analytics.com")).toBe(true);
    expect(M.hostInSuffixes(["google-analytics.com"], "google-analytics.com.evil.io")).toBe(false);
  });
});

describe("GTM", () => {
  const gtm = TI.signatures.find((s) => s.key === "gtm");
  it("matches gtm.js loader on any host with id param", () => {
    const p = parse("https://www.example.com/gtm.js?id=GTM-ABC1234&gtm_auth=x");
    const id = M.extractIdFromUrl(gtm, p, M.parseQuery(p.query));
    expect(id).toBe("GTM-ABC1234");
  });
  it("matches first-party loader on arbitrary host", () => {
    const hit = M.matchNetwork(gtm, parse("https://metrics.corp-site.io/gtm.js?id=GTM-KL1MNO9"));
    expect(hit).not.toBeNull();
  });
  it("matches custom dataLayer param presence", () => {
    const p = parse("https://x.com/gtm.js?id=GTM-PQRS12&l=customLayer");
    const q = M.parseQuery(p.query);
    expect(q.l).toBe("customLayer");
  });
  it("does NOT match unrelated js", () => {
    expect(M.matchNetwork(gtm, parse("https://cdn.example.com/site.js?id=GTM-ABC1234"))).toBeNull();
  });
});

describe("GA4", () => {
  const ga4 = TI.signatures.find((s) => s.key === "ga4");
  it("matches gtag.js loader", () => {
    const p = parse("https://www.googletagmanager.com/gtag/js?id=G-TESTTEST00&cx=c");
    const hit = M.matchNetwork(ga4, p);
    expect(hit).not.toBeNull();
    expect(M.extractIdFromUrl(ga4, p, hit.query)).toBe("G-TESTTEST00");
  });
  it("matches g/collect on regional hosts", () => {
    const p = parse("https://region1.google-analytics.com/g/collect?v=2&tid=G-XYZ98765&en=page_view&dl=https%3A%2F%2Fex.com");
    const hit = M.matchNetwork(ga4, p);
    expect(hit).not.toBeNull();
    expect(M.extractIdFromUrl(ga4, p, hit.query)).toBe("G-XYZ98765");
  });
  it("matches analytics.google.com collect", () => {
    const p = parse("https://analytics.google.com/g/collect?v=2&tid=G-QWERTY01");
    expect(M.matchNetwork(ga4, p)).not.toBeNull();
  });
  it("negative: g/collect on a lookalike host is not matched", () => {
    const p = parse("https://google-analytics.com.evil.io/g/collect?tid=G-EVIL0001");
    expect(M.matchNetwork(ga4, p)).toBeNull();
  });
});

describe("Legacy UA", () => {
  const ua = TI.signatures.find((s) => s.key === "ua");
  it("matches legacy /collect with UA id", () => {
    const p = parse("https://www.google-analytics.com/collect?v=1&tid=UA-12345-6&t=pageview");
    const hit = M.matchNetwork(ua, p);
    expect(hit).not.toBeNull();
    expect(M.extractIdFromUrl(ua, p, hit.query)).toBe("UA-12345-6");
  });
  it("matches r/collect POST variant", () => {
    const p = parse("https://www.google-analytics.com/r/collect?v=1&tid=UA-99999-1");
    expect(M.matchNetwork(ua, p)).not.toBeNull();
  });
});

describe("Google Ads", () => {
  const gads = TI.signatures.find((s) => s.key === "gads");
  it("matches conversion on googleadservices", () => {
    const p = parse("https://www.googleadservices.com/pagead/conversion/AW-123456789/?label=LABEL1&value=100&currency_code=USD");
    const hit = M.matchNetwork(gads, p);
    expect(hit).not.toBeNull();
    const id = M.extractIdFromUrl(gads, p, hit.query);
    expect(id).toMatch(/^AW-\d+$/);
  });
  it("matches 1p-conversion", () => {
    const p = parse("https://google.com/pagead/1p-conversion/AW-987654321/?label=BUY");
    expect(M.matchNetwork(gads, p)).not.toBeNull();
  });
  it("matches viewthroughconversion", () => {
    const p = parse("https://googleads.g.doubleclick.net/pagead/viewthroughconversion/AW-111222333/");
    expect(M.matchNetwork(gads, p)).not.toBeNull();
  });
  it("negative: conversion on foreign host", () => {
    const p = parse("https://evil.example.com/pagead/conversion/AW-123456789/");
    expect(M.matchNetwork(gads, p)).toBeNull();
  });
});

describe("Meta Pixel", () => {
  const meta = TI.signatures.find((s) => s.key === "meta");
  it("matches /tr hit with id and ev", () => {
    const p = parse("https://www.facebook.com/tr/?id=123456789012345&ev=PageView&cd[value]=9");
    const hit = M.matchNetwork(meta, p);
    expect(hit).not.toBeNull();
    expect(M.extractIdFromUrl(meta, p, hit.query)).toBe("123456789012345");
  });
  it("matches fbevents.js loader", () => {
    const p = parse("https://connect.facebook.net/en_US/fbevents.js");
    expect(M.matchScriptRules(meta, p)).not.toBeNull();
  });
  it("negative: /tr on non-facebook host", () => {
    expect(M.matchNetwork(meta, parse("https://facebook-tracker.example.com/tr/?id=1"))).toBeNull();
  });
});

describe("TikTok", () => {
  const tiktok = TI.signatures.find((s) => s.key === "tiktok");
  it("matches pixel events.js loader with sdkid", () => {
    const p = parse("https://analytics.tiktok.com/i/pixel/events.js?sdkid=ABC123DEF456GHI789&ln=en");
    const hit = M.matchNetwork(tiktok, p);
    expect(hit).not.toBeNull();
    expect(hit.query.sdkid).toBe("ABC123DEF456GHI789");
  });
  it("matches i18n pixel variant", () => {
    const p = parse("https://analytics.tiktok.com/i18n/pixel/events.js?sdkid=ABCD1234EFGH5678IJKL");
    expect(M.matchNetwork(tiktok, p)).not.toBeNull();
  });
  it("matches /api/v2/pixel POST endpoint", () => {
    const p = parse("https://analytics.tiktok.com/api/v2/pixel");
    expect(M.matchNetwork(tiktok, p)).not.toBeNull();
  });
});

describe("Hotjar", () => {
  const hotjar = TI.signatures.find((s) => s.key === "hotjar");
  it("matches hotjar script", () => {
    const p = parse("https://static.hotjar.com/c/hotjar-123456.js?sv=11");
    expect(M.matchScriptRules(hotjar, p)).not.toBeNull();
    expect(M.extractIdFromScriptUrl(hotjar, p)).toBe("123456");
  });
  it("negative: hotjar.io lookalike", () => {
    const p = parse("https://static.hotjar.com.evil.io/c/hotjar-123456.js");
    expect(M.matchScriptRules(hotjar, p)).toBeNull();
  });
});

describe("Clarity", () => {
  const clarity = TI.signatures.find((s) => s.key === "clarity");
  it("matches /tag/<id> script", () => {
    const p = parse("https://www.clarity.ms/tag/ab12cd34ef");
    const rule = M.matchScriptRules(clarity, p);
    expect(rule).not.toBeNull();
    expect(M.extractIdFromScriptUrl(clarity, p)).toBe("ab12cd34ef");
  });
  it("matches /collect hit", () => {
    const p = parse("https://h.clarity.ms/collect");
    expect(M.matchNetwork(clarity, p)).not.toBeNull();
  });
});

describe("LinkedIn", () => {
  const li = TI.signatures.find((s) => s.key === "linkedin");
  it("matches insight loader", () => {
    const p = parse("https://snap.licdn.com/li.lms-analytics/insight.min.js");
    expect(M.matchScriptRules(li, p)).not.toBeNull();
  });
  it("matches px collect with pid", () => {
    const p = parse("https://px.ads.linkedin.com/collect/?pid=1234567&fmt=json");
    const hit = M.matchNetwork(li, p);
    expect(hit).not.toBeNull();
    expect(hit.query.pid).toBe("1234567");
  });
});

describe("Pinterest", () => {
  const pin = TI.signatures.find((s) => s.key === "pinterest");
  it("matches core.js loader", () => {
    const p = parse("https://s.pinimg.com/ct/core.js");
    expect(M.matchScriptRules(pin, p)).not.toBeNull();
  });
  it("matches v3 hit with tid and event", () => {
    const p = parse("https://ct.pinterest.com/v3/?tid=2612345678901&event=pagevisit");
    const hit = M.matchNetwork(pin, p);
    expect(hit).not.toBeNull();
    expect(hit.query.tid).toBe("2612345678901");
    expect(hit.query.event).toBe("pagevisit");
  });
});

describe("Twitter/X", () => {
  const tw = TI.signatures.find((s) => s.key === "twitter");
  it("matches uwt.js loader", () => {
    const p = parse("https://static.ads-twitter.com/uwt.js");
    expect(M.matchScriptRules(tw, p)).not.toBeNull();
  });
  it("matches t.co/i/adsct", () => {
    const p = parse("https://t.co/i/adsct?txn_id=o8abcd&events=[]");
    const hit = M.matchNetwork(tw, p);
    expect(hit).not.toBeNull();
    expect(hit.query.txn_id).toBe("o8abcd");
  });
  it("matches analytics.twitter.com/i/adsct", () => {
    expect(M.matchNetwork(tw, parse("https://analytics.twitter.com/i/adsct?txn_id=o8abcd"))).not.toBeNull();
  });
});

describe("Bing UET", () => {
  const bing = TI.signatures.find((s) => s.key === "bing");
  it("matches bat.js loader", () => {
    const p = parse("https://bat.bing.com/bat.js");
    expect(M.matchScriptRules(bing, p)).not.toBeNull();
  });
  it("matches action/0 hit with ti", () => {
    const p = parse("https://bat.bing.com/action/0?ti=12345678&evt=pageLoad&ea=click");
    const hit = M.matchNetwork(bing, p);
    expect(hit).not.toBeNull();
    expect(hit.query.ti).toBe("12345678");
  });
  it("matches bat.bing.net mirror", () => {
    expect(M.matchNetwork(bing, parse("https://bat.bing.net/action/0?ti=12345678"))).not.toBeNull();
  });
  it("matches /p/action/<id>", () => {
    expect(M.matchNetwork(bing, parse("https://bat.bing.com/p/action/12345678"))).not.toBeNull();
  });
});

describe("buildWebRequestSpecs", () => {
  it("produces one spec per URL family and never throws", () => {
    const specs = M.buildWebRequestSpecs();
    expect(specs.length).toBeGreaterThan(0);
    specs.forEach((s) => {
      expect(Array.isArray(s.urls)).toBe(true);
      expect(Array.isArray(s.tags)).toBe(true);
      s.tags.forEach((tag) => expect(typeof tag).toBe("string"));
      expect(typeof s.needsBody).toBe("boolean");
    });
  });
});

describe("cross-tag attribution", () => {
  function ids(url) {
    const p = parse(url);
    return M.matchAllNetwork(p).map((m) => ({ tag: m.sig.key, id: M.extractIdFromUrl(m.sig, p, m.query) }));
  }

  it("GA4 gtag loader is not attributed to Google Ads", () => {
    const hits = ids("https://www.googletagmanager.com/gtag/js?id=G-ABC12345");
    expect(hits.map((h) => h.tag)).toEqual(["ga4"]);
    expect(hits[0].id).toBe("G-ABC12345");
  });

  it("Google Ads gtag loader is not attributed to GA4", () => {
    const hits = ids("https://www.googletagmanager.com/gtag/js?id=AW-123456789");
    expect(hits.map((h) => h.tag)).toEqual(["gads"]);
    expect(hits[0].id).toBe("AW-123456789");
  });

  it("GA4 /g/collect is not mistaken for legacy UA", () => {
    const hits = ids("https://www.google-analytics.com/g/collect?v=2&tid=G-ABC12345&en=page_view");
    expect(hits.map((h) => h.tag)).toEqual(["ga4"]);
  });

  it("legacy UA /collect still matches only UA", () => {
    const hits = ids("https://www.google-analytics.com/collect?v=1&tid=UA-12345-6&t=pageview");
    expect(hits.map((h) => h.tag)).toEqual(["ua"]);
  });

  it("extractIdFromUrl enforces the tag idPattern", () => {
    const gads = TI.signatures.find((s) => s.key === "gads");
    const p = parse("https://www.googletagmanager.com/gtag/js?id=G-ABC12345");
    expect(M.extractIdFromUrl(gads, p, M.parseQuery(p.query))).toBeNull();
  });
});

describe("loader script layer", () => {
  it("matches www.googletagmanager.com gtag loaders by ID prefix", () => {
    const ga4 = TI.signatures.find((s) => s.key === "ga4");
    const gads = TI.signatures.find((s) => s.key === "gads");
    const g = parse("https://www.googletagmanager.com/gtag/js?id=G-ABC12345");
    const aw = parse("https://www.googletagmanager.com/gtag/js?id=AW-123456789");
    expect(M.matchScriptRules(ga4, g)).not.toBeNull();
    expect(M.matchScriptRules(gads, g)).toBeNull();
    expect(M.matchScriptRules(gads, aw)).not.toBeNull();
    expect(M.matchScriptRules(ga4, aw)).toBeNull();
    expect(M.extractIdFromScriptUrl(ga4, g)).toBe("G-ABC12345");
  });

  it("matches the legacy analytics.js loader on www.google-analytics.com", () => {
    const ua = TI.signatures.find((s) => s.key === "ua");
    expect(M.matchScriptRules(ua, parse("https://www.google-analytics.com/analytics.js"))).not.toBeNull();
  });
});
