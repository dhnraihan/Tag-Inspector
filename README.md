<div align="center">
  <img src="docs/banner.svg" alt="Tag Inspector — see every tag, locally" width="100%">
</div>

<div align="center">

![Firefox 128+](https://img.shields.io/badge/Firefox-128%2B-FF7139?logo=firefoxbrowser&logoColor=white)
![Manifest V3](https://img.shields.io/badge/Manifest-V3-3b82f6)
![Tests](https://img.shields.io/badge/tests-144%20passing-22c55e)
![web-ext lint](https://img.shields.io/badge/web--ext%20lint-0%20errors-22c55e)
![Data collection](https://img.shields.io/badge/data%20collection-none-22c55e)
![License](https://img.shields.io/badge/license-MIT-6b7280)

**A privacy-first Firefox extension that shows every marketing, analytics and
tracking tag on a page — and proves whether it actually fired.**

[Quick start](#quick-start) · [Features](#features) · [How it works](#how-it-works) ·
[Privacy](#privacy--permissions) · [Develop](#development) · [Manual test](MANUAL_TEST.md)

</div>

---

Most tag checkers stop at *"this script is on the page."* Tag Inspector answers the
questions you actually get asked in an audit:

- Which **IDs** are on this page — `GTM-…`, `G-…`, `AW-…`, pixel IDs — and where did each come from?
- Did the tag **fire**, or was it only installed? Did the request get **blocked** by tracking protection?
- Which **events** were sent, with what parameters, and under which **Consent Mode** state?
- What is in the **dataLayer**, and what is the whole **site** running across pages?

It does all of this **without a single network request** — no telemetry, no remote
code, no accounts, no "anonymous usage statistics". Data collection: **none**.

## Quick start

**From a build**

```powershell
git clone <repo> TagInspector
cd TagInspector
npm install
npm run build      # → web-ext-artifacts/tag_inspector-1.0.1.zip
```

Load it in Firefox: `about:debugging#/runtime/this-firefox` → **Load Temporary
Add-on…** → pick the zip (or `manifest.json`), or use `npm run start` to launch a
throw-away profile with the extension installed.

**Try it on the bundled fixture page**

```powershell
npm run start           # terminal 1 — Firefox with the extension
npm run serve:fixtures  # terminal 2 — http://localhost:8765/test/fixtures/index.html
```

The fixture page installs 11 tag families with real-looking IDs and lets you fire
fake beacons on demand — the fastest way to see every UI state.

## Features

| | |
| --- | --- |
| 🟢 **Toolbar badge** | Tag count at a glance: green = everything fired, orange = installed-but-not-fired or warnings, red = blocked requests, hidden mode available. |
| 🔎 **Popup** | Per-tag cards by category, ID chips (click to copy), detection-source chips (Script / DOM / Global / Network), hit counts, warnings, last events, search + filters. |
| 🧰 **DevTools panel** | Live request table with time, tag, event, method, status; filters; decoded parameters; redacted by default; pause / clear / preserve across navigation. |
| 📊 **dataLayer viewer** | Last 200 entries as a collapsible JSON tree (depth ≤ 4, circular-safe), refreshed on every probe and on **Rescan**. |
| 🍪 **Consent Mode snapshot** | `ad_storage`, `analytics_storage`, `ad_user_data`, `ad_personalization` — default vs. updated state. |
| 🩺 **Health checks** | Duplicate initialisation, double page-views, multiple containers, installed-but-never-fired, blocked requests, legacy UA, consent-denied hits. |
| 🗺️ **Site Audit Mode** | Visit pages of one origin and get a **page × tag matrix**, site-wide Markdown report, per-site clear, capped history (default 50 pages). |
| 📤 **Exports** | JSON, CSV (Excel-safe, CRLF), Markdown, "copy all IDs" — redaction and URL stripping applied by default. |
| ⚙️ **Options** | Per-tag on/off, theme (system/light/dark), language (English / বাংলা), badge mode, timeouts, caps, redaction, audit size, settings export/import, clear all data. |
| ⌨️ **Shortcut** | `Alt+Shift+T` opens the popup. |

### Health checks in detail

| Check | What it means |
| --- | --- |
| `blocked-request` | The beacon/loader was blocked — tracking protection, a content blocker, or a policy. |
| `not-fired` | Installed, but no hit within the configured timeout (consent, blocker, or broken config). |
| `duplicate-pageview` | Two page-view events within 2 s for the same tag. |
| `multi-mechanism` | The same tag was detected through several layers — possible double loading. |
| `multi-gtm` / `multi-id` | More than one container or more than one ID initialised for a tag. |
| `legacy-ua` | Universal Analytics is present and deprecated. |
| `consent-denied` | A GA4 hit carries a Consent Mode signal that denies storage. |

## Supported tags

| Category | Tag families |
| --- | --- |
| **Tag Managers** | Google Tag Manager — including first-party loaders and custom `dataLayer` names |
| **Analytics** | Google Analytics 4 (`gtag.js` + `g/collect`), Universal Analytics (legacy, informational) |
| **Advertising** | Google Ads, Meta Pixel, TikTok Pixel, LinkedIn Insight, Pinterest Tag, X/Twitter Pixel, Microsoft Advertising UET |
| **Session Replay / Heatmaps** | Hotjar, Microsoft Clarity |

Vendor names appear only to describe detection coverage — the extension name and
the whole UI avoid brand names. Every pattern, its source and how to verify it in
the Network tab live in [`docs/SIGNATURES.md`](docs/SIGNATURES.md).

## How it works

Three independent detection layers feed one per-tab state:

```mermaid
flowchart LR
  subgraph page["Web page"]
    dom["DOM scan<br/>script · iframe · img · noscript · inline"]
    probe["MAIN-world probe<br/>globals + dataLayer"]
  end
  dom --> cs["Content script<br/>(isolated world)"]
  probe -->|"postMessage (validated)"| cs
  cs -->|"runtime.sendMessage"| bg["Background event page"]
  net["webRequest layer<br/>onBeforeRequest · onCompleted · onErrorOccurred"] --> bg
  bg --> state[("storage.session<br/>per-tab state")]
  state --> badge["Badge"]
  state --> popup["Popup"]
  state --> dev["DevTools panel"]
  state --> rep["Exports · Site audit"]
```

| Layer | Where | What it catches |
| --- | --- | --- |
| **Network** | Background `webRequest`, narrow URL filters generated from signatures, POST bodies ≤ 64 KB | Beacons and loader requests — the proof that a tag *fired* |
| **DOM** | Content script, top frame: `script[src]`, `iframe[src]`, `img[src]`, `<noscript>`, inline scripts ≤ 300 KB; MutationObserver (1 s debounce) + SPA re-scan | Tags that are present but not (yet) sending anything |
| **JS globals** | MAIN world, `document_start`, all frames, probes at 0 / 1.5 / 4 / 10 s + `load` | Runtime APIs (`dataLayer`, `gtag`, pixel queues) — including tags injected after load |

**Status model:** `installed` (script/DOM/global only) → `fired` (at least one
network hit) → `blocked` (`NS_ERROR_TRACKING_URI`, `NS_ERROR_BLOCKED_BY_POLICY`,
`NS_ERROR_BLOCKED_BY_CLIENT`).

The background is an **event page**, not a service worker, so state lives in
`browser.storage.session` and every read-modify-write goes through a serialized
promise queue. Unloads never lose a hit; nothing is written to disk. More:
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Privacy & permissions

- **100% local.** No network requests from the extension, ever. Nothing is sent anywhere.
- **No telemetry, no analytics of its own, no accounts, no remote code.** `data_collection_permissions.required = ["none"]`.
- **Page data is untrusted:** strict shape validation, length caps, no `innerHTML` (ESLint-enforced), no `eval`.
- **Redacted by default:** emails, phone numbers, `ud[*]`, tokens and IDs are masked in the UI and in exports; page URLs lose their query string and fragment unless you opt out.
- **Strict CSP** on every extension page; no inline script, no remote styles or fonts.

| Permission | Why it is needed |
| --- | --- |
| `webRequest` | Observe tag loader/beacon requests — read-only, never modified or blocked. |
| `host_permissions: <all_urls>` | Tags load from arbitrary hosts, including first-party loader domains; the network layer must see them on any page you inspect. |
| `storage` | Per-tab state (`storage.session`) plus settings and site-audit history (`storage.local`) — all local. |
| `activeTab` | Let the popup and DevTools panel read the tab you are inspecting. |

Full policy: [`PRIVACY.md`](PRIVACY.md). Reviewer notes: [`AMO-notes.md`](AMO-notes.md).

## Development

Requirements: **Node.js LTS**, npm, Firefox. Everything runs on Windows, macOS and Linux.

| Command | What it does |
| --- | --- |
| `npm run start` | `web-ext run` — launches Firefox with the extension loaded |
| `npm run serve:fixtures` | Local fixture server → `http://localhost:8765/test/fixtures/index.html` |
| `npm test` | Vitest unit tests (no browser needed) |
| `npm run lint` | ESLint, flat config |
| `npm run lint:ext` | `web-ext lint` — AMO validation |
| `npm run build` | `web-ext build` → `web-ext-artifacts/*.zip` |
| `npm run format` | Prettier |

### Quality gates

| Gate | Current state |
| --- | --- |
| Unit tests | **144 passing** across 9 suites |
| ESLint | **0 errors** |
| `web-ext lint` | **0 errors**, 2 informational warnings (a `data_collection_permissions` vs. FF128 note; see `AMO-notes.md`) |
| Build | Clean zip, extension files only |

`npm test` covers the pure libraries (`signatures`, `state`, `redact`, `health`,
`decoders`, `export`),
a **wiring** suite (manifest and page script loading, i18n key coverage) and a
**policy** suite (no `innerHTML`, no `eval`, no network APIs). No DOM, no browser,
no flakiness — the suites run in well under a second.

> On locked-down Windows shells, esbuild/tinypool child processes can be blocked.
> If `npm test` fails with `spawn EPERM`, run
> `npx vitest run --configLoader native --pool=threads`.

### Manual testing

1. `npm run start` and `npm run serve:fixtures` (two terminals).
2. Open `http://localhost:8765/test/fixtures/index.html`.
3. Expect: badge shows the tag count, the popup lists all 11 families with the
   fixture IDs, the buttons fire fake beacons that appear as events, and the
   duplicate-init / consent warnings show up under Health checks.

The complete 15-section checklist — real sites, ETP Strict, SPA routing, iframes,
private windows, DevTools panel, exports, audit mode — is in
[`MANUAL_TEST.md`](MANUAL_TEST.md).

### Adding a new tag

1. Add one signature object in `lib/signatures.js`.
2. Optionally add a decoder in `lib/decoders.js`.
3. Add positive and negative tests in `test/signatures.test.js`.
4. Document the pattern in `docs/SIGNATURES.md`.

Badge, popup, DevTools, exports, health checks and caps pick it up automatically.
Patterns you are not sure about are marked `// TODO(verify)` instead of being
guessed silently.

## Project layout

```text
manifest.json     MV3, Firefox-only, event-page background
background.js     detection core: network layer, state queue, badge, audit mode
lib/              signatures, match, state, decoders, redact, export, health, i18n, UI helpers
content/          content.js (DOM scan + relay), page-probe.js (MAIN world)
popup/ options/ devtools/   UI pages
i18n/ _locales/   runtime dictionaries + manifest locales (en, bn)
test/             Vitest suites, fixture page, fixture server
docs/             SIGNATURES.md, ARCHITECTURE.md, banner
```

## Documentation

| Document | Contents |
| --- | --- |
| [`docs/SIGNATURES.md`](docs/SIGNATURES.md) | Every detection pattern, where it came from, how to verify it |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | Layer boundaries, state model, message flow, performance caps |
| [`DECISIONS.md`](DECISIONS.md) | Why MV3 event page, `storage.session`, MAIN-world probe, and the rest |
| [`MANUAL_TEST.md`](MANUAL_TEST.md) | 15-section release checklist |
| [`PRIVACY.md`](PRIVACY.md) · [`AMO-notes.md`](AMO-notes.md) | Data policy and AMO reviewer notes |
| [`CHANGELOG.md`](CHANGELOG.md) | Release history |

## AMO submission

1. `npm run build` → zip in `web-ext-artifacts/`.
2. Upload it on [addons.mozilla.org](https://addons.mozilla.org/developers/) → *Submit a New Add-on*.
3. Include the source and point reviewers at `AMO-notes.md` (permission justifications, `data_collection_permissions`, no-remote-code declaration).
4. `web-ext lint` must stay at zero errors — it does.

## License

MIT — see [`LICENSE`](LICENSE).
