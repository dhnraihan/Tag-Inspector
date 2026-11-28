# Tag Inspector

A privacy-first **Firefox** extension (Manifest V3) that detects marketing,
analytics, and tracking tags on any web page — completely locally. See which
tags are installed, what they fired, which IDs they use, how they were detected,
their Consent Mode state, and export audit reports (JSON / CSV / Markdown).

**No network requests. No telemetry. No remote code. Data collection: none.**

## Supported tags (v1)

| Category | Tags |
| --- | --- |
| Tag Managers | Google Tag Manager (incl. first-party loaders, custom dataLayer names) |
| Analytics | Google Analytics 4 (gtag.js + g/collect), Universal Analytics (legacy, informational) |
| Advertising | Google Ads, Meta Pixel, TikTok Pixel, LinkedIn Insight, Pinterest Tag, X/Twitter Pixel, Microsoft Advertising UET |
| Session Replay / Heatmaps | Hotjar, Microsoft Clarity |

Vendor names appear only to describe detection coverage; the extension name and
all UI avoid brand names. See `docs/SIGNATURES.md` for every pattern and how to
verify it in the Network tab.

## Features

- **Toolbar badge** — tag count; green = all fired, orange = installed-but-not-fired
  or warnings, red = blocked requests.
- **Popup** — per-tag cards grouped by category, ID chips (click to copy),
  detection-source chips (Script / DOM / Global / Network), hit counts,
  warnings, last events; dataLayer viewer (last 200 entries, JSON tree);
  Consent Mode snapshot; search + category filter; export menu; Audit Mode toggle.
- **DevTools panel** ("Tag Inspector") — live request table (time, tag, event,
  method, status), filters by tag/status/text, detail pane with decoded params
  (redacted by default, "show raw" with warning), pause / clear /
  preserve-across-navigation, JSON export.
- **Health checks** — same ID via multiple mechanisms, duplicate page-views
  within 2 s, multiple GTM containers, installed-but-not-fired, blocked
  requests, legacy UA, GA4 consent-denied signals.
- **Site Audit Mode** — aggregate tags across pages of one origin
  (page × tag matrix, site-level Markdown export, per-site clear).
- **Exports** — JSON, CSV, Markdown, "copy all IDs"; respects redaction settings.
- **Options** — per-tag enable/disable, theme (system/light/dark), language
  (auto/English/বাংলা), badge mode, not-fired timeout, event cap, redaction
  toggles, audit history size, settings export/import (strictly validated),
  clear-all-data.
- **Keyboard shortcut** — `Alt+Shift+T` opens the popup.

## Windows development setup

Requirements: Node.js LTS, npm, Firefox.

```powershell
git clone <repo> TagInspector
cd TagInspector
npm install

npm run start          # web-ext run — launches Firefox with the extension
npm run serve:fixtures # local fixture server → http://localhost:8765/test/fixtures/index.html
npm test               # vitest unit tests
npm run lint           # eslint
npm run lint:ext       # web-ext lint (AMO validation)
npm run build          # web-ext build → web-ext-artifacts/*.zip
npm run format         # prettier
```

All scripts are plain Node/web-ext invocations — no bash required.

`npm test` runs six suites: the pure libs (`signatures`, `state`, `redact`,
`health`), a
**wiring** suite (manifest and page script loading, i18n key coverage) and a
**policy** suite (no `innerHTML`, no `eval`, no network APIs).
`vitest.config.mjs` sets `resolve.preserveSymlinks` so the runner never shells
out to `net use` on Windows; no test needs a browser.

### Manual testing quickstart

1. `npm run start` (web-ext run)
2. `npm run serve:fixtures` (second terminal)
3. Open `http://localhost:8765/test/fixtures/index.html` in the launched Firefox.
4. Expected: badge shows the tag count; popup lists all 11 tags with correct IDs;
   buttons fire fake beacons → events appear; duplicate-init and consent warnings
   show under Health checks.
5. Full checklist: `MANUAL_TEST.md`.

## Architecture

Three independent detection layers merge into one per-tab state:

1. **Network** — background `webRequest` listeners with narrow URL filters
   generated from signatures; one broad `main_frame` listener resets tab state.
   POST bodies are decoded (64 KB cap, JSON) for TikTok/GA4-style payloads.
2. **DOM scan** — content script (top frame): `script/iframe/img[src]`, inline
   scripts (300 KB cap each), `<noscript>` text; MutationObserver (1 s debounce)
   + SPA navigation re-scan.
3. **JS globals** — MAIN-world probe (`world: "MAIN"`, document_start, all
   frames) at 0/1.5/4/10 s + load; results relayed via validated
   `window.postMessage` → content script → `runtime.sendMessage`.

Background is an **event page** (not a service worker). State lives in
`browser.storage.session` so it survives event-page unloads; every
read-modify-write runs through a serialized promise queue to prevent lost
updates. Details: `docs/ARCHITECTURE.md`.

## Permissions & justification

| Permission | Why |
| --- | --- |
| `webRequest` | Core feature: observe tag beacon/loader requests (read-only, no blocking) |
| `host_permissions: <all_urls>` | Tags can load from any host (incl. first-party loader domains); needed to detect/be list requests on any page |
| `storage` | Per-tab state (`storage.session`), settings + audit mode (`storage.local`) — all local |
| `activeTab` | Popup/devtools interaction with the current tab |

`data_collection_permissions.required = ["none"]` — the extension collects and
transmits nothing. No other permissions are requested. More detail:
`AMO-notes.md`.

## Adding a new tag (few steps)

1. Add one signature object in `lib/signatures.js`.
2. Optionally add a decoder in `lib/decoders.js`.
3. Add positive/negative tests in `test/signatures.test.js`.
4. Document in `docs/SIGNATURES.md`.

Everything else (badge, popup, devtools, exports, caps) picks it up automatically.

## Privacy

- 100% local processing; the extension makes zero network requests.
- Everything from pages is untrusted: strict shape validation, length caps,
  no `innerHTML` (ESLint-enforced), no eval/remote code.
- Sensitive values (`email`, `phone`, `ud[*]`, IDs, tokens, …) are redacted in
  UI and exports by default; page URLs are stripped of query/fragment in
  exports by default.
- See `PRIVACY.md`.

## AMO submission

1. `npm run build` → zip in `web-ext-artifacts/`.
2. Upload on [addons.mozilla.org](https://addons.mozilla.org/developers/) →
   Submit a New Add-on. Include source; `AMO-notes.md` contains the reviewer
   notes (permission justifications, data_collection statement, no-remote-code
   declaration).
3. `web-ext lint` must pass with zero errors (it does; see `AMO-notes.md` for
   the two known informational warnings).

## Project layout

```
manifest.json          MV3, Firefox-only, event-page background
background.js          detection core, state, badge, audit mode
lib/                   signatures, matching, state, decoders, redact,
                       export, health, i18n (all classic scripts under TI)
content/               content.js (DOM scan + relay), page-probe.js (MAIN world)
popup/ options/ devtools/   UI pages
i18n/ _locales/        runtime i18n + manifest locales (en, bn)
test/                  vitest unit tests + fixture page + fixture server
docs/                  SIGNATURES.md, ARCHITECTURE.md
```

## License

MIT — see `LICENSE`.
