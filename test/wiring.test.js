/*
 * Wiring tests — the manifest and the extension pages must load every lib
 * the runtime actually uses. These bugs are invisible to unit tests over
 * lib/*.js (the code is correct, it is just never loaded).
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import TI from "../lib/signatures.js";

const ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const readJSON = (rel) => JSON.parse(read(rel));

const manifest = readJSON("manifest.json");

function scriptSrcs(html) {
  const out = [];
  const re = /<script[^>]*\ssrc="([^"]+)"/g;
  let m;
  while ((m = re.exec(html))) out.push(m[1]);
  return out;
}

function cssHrefs(html) {
  const out = [];
  const re = /<link[^>]*\shref="([^"]+)"/g;
  let m;
  while ((m = re.exec(html))) out.push(m[1]);
  return out;
}

describe("manifest wiring", () => {
  it("loads shared libs before background.js", () => {
    const scripts = manifest.background.scripts;
    expect(scripts[scripts.length - 1]).toBe("background.js");
    for (const lib of ["lib/signatures.js", "lib/match.js", "lib/state.js"]) {
      expect(scripts).toContain(lib);
      expect(scripts.indexOf(lib)).toBeLessThan(scripts.indexOf("background.js"));
    }
  });

  it("gives the isolated content script the matching engine", () => {
    const cs = manifest.content_scripts.find((c) => c.js.includes("content/content.js"));
    expect(cs).toBeTruthy();
    expect(cs.js).toContain("lib/signatures.js");
    // content.js calls TI.match.parseUrl / matchScriptRules.
    expect(cs.js).toContain("lib/match.js");
  });

  it("runs the MAIN-world probe at document_start in the top frame only", () => {
    const probe = manifest.content_scripts.find((c) => c.js.includes("content/page-probe.js"));
    expect(probe.world).toBe("MAIN");
    expect(probe.run_at).toBe("document_start");
    // The relay (content.js) only runs in the top frame, so probing iframes
    // would post messages nobody listens to.
    expect(probe.all_frames).toBe(false);
  });

  it("references only files that exist", () => {
    const refs = [];
    for (const cs of manifest.content_scripts) refs.push(...cs.js);
    refs.push(...manifest.background.scripts);
    refs.push(manifest.options_ui.page, manifest.action.default_popup, manifest.devtools_page);
    refs.push(...Object.values(manifest.icons), ...Object.values(manifest.action.default_icon));
    for (const rel of refs) {
      expect(fs.existsSync(path.join(ROOT, rel)), rel).toBe(true);
    }
  });
});

describe("extension page wiring", () => {
  const pages = ["popup/popup.html", "options/options.html", "devtools/panel.html", "devtools/devtools.html"];

  it("every referenced script and stylesheet exists", () => {
    for (const page of pages) {
      const html = read(page);
      const dir = path.dirname(page);
      for (const ref of [...scriptSrcs(html), ...cssHrefs(html)]) {
        const rel = path.posix.normalize(path.posix.join(dir, ref));
        expect(fs.existsSync(path.join(ROOT, rel)), page + " -> " + ref).toBe(true);
      }
    }
  });

  it("popup loads the libs it calls (health, export, i18n)", () => {
    const html = read("popup/popup.html");
    for (const lib of ["lib/health.js", "lib/export.js", "lib/i18n.js", "lib/match.js"]) {
      expect(html).toContain(lib);
    }
  });

  it("never uses inline scripts (CSP-safe)", () => {
    for (const page of pages) {
      const html = read(page);
      expect(html).not.toMatch(/<script(?![^>]*\ssrc=)[^>]*>[\s\S]*?<\/script>/);
    }
  });
});

describe("signature runtime contract", () => {
  it("has a decoder for every tag key", async () => {
    await import("../lib/decoders.js");
    for (const sig of TI.signatures) {
      const name = sig.decoder || sig.key;
      expect(typeof TI.decoders[name], "decoder for " + sig.key).toBe("function");
    }
  });

  it("has a unique key per signature", () => {
    const keys = TI.signatures.map((s) => s.key);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("i18n coverage", () => {
  const en = readJSON("i18n/en.json");
  const bn = readJSON("i18n/bn.json");
  const localeEn = readJSON("_locales/en/messages.json");

  const htmlKeys = [];
  for (const page of ["popup/popup.html", "options/options.html", "devtools/panel.html"]) {
    const html = read(page);
    const re = /data-i18n="([^"]+)"/g;
    let m;
    while ((m = re.exec(html))) htmlKeys.push(m[1]);
    const re2 = /data-i18n-attr="[^"]*?:([^";]+)/g;
    while ((m = re2.exec(html))) htmlKeys.push(m[1]);
  }

  const jsKeys = [];
  for (const file of ["popup/popup.js", "options/options.js", "devtools/panel.js"]) {
    const src = read(file);
    // Skip concatenated keys ("status" + …) — those are covered by `derived`.
    const re = /TI\.i18n\.t\("([^"]+)"(?!\s*\+)/g;
    let m;
    while ((m = re.exec(src))) jsKeys.push(m[1]);
  }

  // Keys assembled at runtime from a status/source name.
  const derived = [];
  for (const s of ["installed", "fired", "blocked"]) {
    derived.push("status" + s.charAt(0).toUpperCase() + s.slice(1));
  }
  for (const s of ["script", "dom", "global", "network"]) {
    derived.push("source" + s.charAt(0).toUpperCase() + s.slice(1));
  }

  // Health-check warnings are rendered through the same dictionary.
  const healthSrc = read("lib/health.js");
  const healthKeys = [];
  {
    const re = /messageKey: "([^"]+)"/g;
    let m;
    while ((m = re.exec(healthSrc))) healthKeys.push(m[1]);
  }

  const allKeys = [...new Set([...htmlKeys, ...jsKeys, ...derived, ...healthKeys])].sort();

  it("defines every key used by the UI in English", () => {
    const missing = allKeys.filter((k) => en[k] === undefined);
    expect(missing).toEqual([]);
  });

  it("defines every key used by the UI in Bengali", () => {
    const missing = allKeys.filter((k) => bn[k] === undefined);
    expect(missing).toEqual([]);
  });

  it("keeps the manifest placeholders in _locales", () => {
    expect(localeEn.extName).toBeTruthy();
    expect(localeEn.extDescription).toBeTruthy();
    expect(read("_locales/bn/messages.json")).toContain("extName");
  });
});
