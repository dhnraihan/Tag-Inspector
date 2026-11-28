/*
 * CI policy tests — structural guarantees required for AMO review.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");

function walk(dir, files = []) {
  const entries = readdirSync(dir);
  for (const e of entries) {
    const p = join(dir, e);
    const st = statSync(p);
    if (st.isDirectory()) {
      if (e === "node_modules" || e === "web-ext-artifacts" || e === ".git") continue;
      walk(p, files);
    } else if (/\.(js|mjs|html)$/.test(e)) {
      files.push(p);
    }
  }
  return files;
}

const SOURCE_DIRS = ["lib", "content", "popup", "options", "devtools", "test"];
// The policy test file itself contains the patterns it scans for — exclude it.
const SELF = join(ROOT, "test", "policy.test.js");
const allFiles = SOURCE_DIRS.flatMap((d) => walk(join(ROOT, d))).concat([
  join(ROOT, "background.js")
]).filter((f) => f !== SELF);

describe("security policy (AMO)", () => {
  it("never uses innerHTML / outerHTML / insertAdjacentHTML / document.write", () => {
    const offenders = [];
    for (const f of allFiles) {
      const src = readFileSync(f, "utf8");
      const violations = src.match(
        /\.innerHTML|\.outerHTML|insertAdjacentHTML|document\.write(?:ln)?\(/
      );
      if (violations) offenders.push(f);
    }
    expect(offenders).toEqual([]);
  });

  it("never uses eval / new Function", () => {
    const offenders = [];
    for (const f of allFiles) {
      const src = readFileSync(f, "utf8");
      if (/(?:^|[^.\w])eval\(|new\s+Function\(/.test(src)) offenders.push(f);
    }
    expect(offenders).toEqual([]);
  });

  it("makes no network calls from extension code (fetch/XHR/WebSocket)", () => {
    // i18n.js fetches a same-origin extension resource (allowed: CSP 'self');
    // everything else must be network-free.
    const allowed = /lib[\\/]i18n\.js$/;
    const offenders = [];
    for (const f of allFiles) {
      if (allowed.test(f)) continue;
      const src = readFileSync(f, "utf8");
      if (/\bfetch\(|XMLHttpRequest|new\s+WebSocket/.test(src)) offenders.push(f);
    }
    expect(offenders).toEqual([]);
  });

  it("manifest declares data_collection_permissions required none", () => {
    const manifest = JSON.parse(readFileSync(join(ROOT, "manifest.json"), "utf8"));
    expect(
      manifest.browser_specific_settings.gecko.data_collection_permissions.required
    ).toEqual(["none"]);
    expect(manifest.permissions.sort()).toEqual(["activeTab", "storage", "webRequest"]);
  });
});
