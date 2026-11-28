# Tag Inspector — Architecture

## Overview

```
┌──────────────────────────────────────────────────────────────────┐
│  Page (untrusted)                                                │
│                                                                  │
│  MAIN-world probe (page-probe.js, document_start, top frame)     │
│    - JS globals (google_tag_manager, fbq, ttq, hj, clarity, …)   │
│    - dataLayer snapshot (circular-safe, depth ≤ 4, capped)       │
│    - pushState/replaceState hooks                                │
│          │  window.postMessage (same-origin only, shape-checked) │
│          ▼                                                       │
│  Isolated content script (content.js, top frame)                 │
│    - DOM scan: script/iframe/img[src], inline <script>,          │
│      <noscript> text; MutationObserver (1 s debounce)            │
│    - relay → browser.runtime.sendMessage                         │
└──────────────┬───────────────────────────────────────────────────┘
               │ runtime messages
┌──────────────▼───────────────────────────────────────────────────┐
│  Background event page (background.js) — SOURCE OF TRUTH         │
│    - webRequest listeners with NARROW URL filters per signature  │
│      (+ a main_frame reset listener and a GTM any-host loader   │
│      listener limited to script/xhr types)                       │
│    - POST body decode (TextDecoder, 64 KB cap, JSON.parse)       │
│    - onErrorOccurred → "blocked" status                          │
│    - state in browser.storage.session (survives event-page       │
│      unload); writes serialized through one queue per tab        │
│    - badge (green/orange/red), health checks, audit mode         │
│    - DevTools panel subscribes via runtime.connect               │
└──────┬───────────────┬───────────────────┬───────────────────────┘
       ▼               ▼                   ▼
     Popup         DevTools panel      Options page
  (storage read)  (live port feed)   (settings writes)
```

## The three detection layers

1. **Network** (background, `webRequest`): most reliable; catches tags injected
   by GTM. Listeners are registered per-URL-family (generated from signatures);
   the only broad listener is `main_frame`, used to reset per-tab state.
2. **DOM scan** (content script): loaders, noscript fallbacks, inline snippets,
   images. Re-scans on DOM mutations and SPA navigations.
3. **JS globals** (MAIN-world probe): the only way to see `google_tag_manager`
   keys, `fbq`, `ttq`, etc. Runs at document_start, probes at 0/1.5/4/10 s + load.

Results merge into one `TagState` per tag key (`lib/state.js`):
`ids`, `sources`, `status` (installed/fired/blocked), `hits`, `events`, `warnings`.

## Event-page lifecycle

Firefox unloads MV3 event pages when idle. Consequences handled here:

- Per-tab state lives in `browser.storage.session` (in-memory only if the page
  is alive). Key format: `tab:<tabId>`.
- **Lost-update protection:** every read-modify-write goes through one global
  promise queue (`BG.mutateTab`) — never read → modify → write outside it.
- `webRequest` listeners re-register on every `onInstalled`/`onStartup` and on
  first evaluation of the page (Firefox re-runs the script on wake).

## Security model

- Everything from pages is untrusted. postMessage handlers check
  `event.source === window` (or validate origin), message shape, and lengths.
- IDs/params are type-checked and length-capped before storage.
- No `innerHTML`/`insertAdjacentHTML` anywhere (ESLint enforces). UI is built
  with `createElement` + `textContent` only.
- Strict extension-pages CSP; no remote code, no eval, no network requests.
- Redaction (`lib/redact.js`) is applied at display/export time; the raw
  decoded values live only in memory (`storage.session`, in-memory in
  Firefox) and are never written to disk. URL-valued params (`dl`,
  `page_location`, …) are query-stripped along with the event URL, and raw
  request bytes are never stored beyond decoded, capped fields.

## Adding a new tag

1. Append one object to `TI.signatures` in `lib/signatures.js` (key, name,
   category, `idPattern`, and any of `script`/`network`/`global`/`inline`).
2. Optionally add a decoder in `lib/decoders.js` (name = tag key) for
   event-name/params extraction from hits.
3. Add tests to `test/signatures.test.js` (positive + negative).
4. Document the pattern + verification steps in `docs/SIGNATURES.md`.

Nothing else changes — the network filters, DOM scan, globals probe, popup,
devtools panel and exports pick the signature up automatically.
