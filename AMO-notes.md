# AMO Submission Notes — Tag Inspector

**Extension ID:** `tag-inspector@raihan.xyz`
**Manifest:** MV3, `strict_min_version: "128.0"`, Firefox-only (event page background).

## Reviewer summary

Tag Inspector detects marketing/analytics/tracking tags on the pages the user
browses and shows them locally. It performs **no network activity of its own**,
contains **no remote code**, and declares
`data_collection_permissions.required = ["none"]`.

## Permission justifications (minimal set)

| Permission | Justification |
| --- | --- |
| `webRequest` | Core detection feature. Listens (observe-only, never blocking) to requests matching known tag patterns (e.g. `google-analytics.com/g/collect`, `facebook.com/tr/`). Uses narrow URL filters per signature, a `main_frame` listener for per-tab state resets, and a path-verified any-host listener for first-party GTM loaders. |
| `host_permissions: ["<all_urls>"]` | Tags may be loaded from arbitrary hosts, including **first-party loader domains** (GTMs `gtm.js` can be served from the site's own domain). Restricting hosts would silently miss tags. Content scripts use the same match patterns. |
| `storage` | `storage.session` for per-tab detection state (event-page lifecycle); `storage.local` for user settings and opt-in Site Audit Mode. All local, all user-clearable. |
| `activeTab` | Allows the popup to request a re-scan of the current tab via `tabs.sendMessage` when the user clicks "Rescan". |

No optional permissions. No native messaging. No tabs/listen permissions beyond
the above.

## Data collection statement

The extension collects **nothing** and sends **nothing** anywhere. All
processing and persistence is local (`storage.session` / `storage.local`).
`data_collection_permissions` is set accordingly (`required: ["none"]`).

## Remote code declaration

- No remote code. All JS ships inside the package.
- No `eval` / `new Function` / `Function` constructor (ESLint `no-eval`,
  `no-implied-eval`, `no-new-func` enforced at CI level).
- No `innerHTML` / `insertAdjacentHTML` / `document.write` (ESLint
  restricted-properties rule + CI grep test).
- CSP for extension pages is strict: `script-src 'self'; object-src 'self';
  connect-src 'self'; img-src 'self' data:; style-src 'self'; base-uri 'self';
  form-action 'none'; frame-src 'none'`.

## Content scripts & messaging hygiene

- Two content scripts: an isolated-world DOM scanner (top frame) and a
  MAIN-world probe (top frame, document_start). The probe cannot access
  `browser.*`; it communicates via `window.postMessage`, and the isolated
  script validates `event.source === window`, message shape, and lengths
  before relaying to the background.
- Background validates every `runtime.onMessage` payload (type, shape, caps).

## Lint status

`web-ext lint` → **0 errors, 0 notices**. Two *warnings* are expected and
correct:

- `KEY_FIREFOX_UNSUPPORTED_BY_MIN_VERSION` /
  `KEY_FIREFOX_ANDROID_UNSUPPORTED_BY_MIN_VERSION` — because
  `data_collection_permissions` (mandated by AMO for accurate data collection
  disclosures) is only supported from Firefox 140/142, while we intentionally
  declare `strict_min_version: 128.0` for broad compatibility. The key is
  simply ignored by older Firefox versions; no functional impact.

## Source review tips

- `lib/signatures.js` — all vendor patterns as declarative data (also see
  `docs/SIGNATURES.md`).
- `lib/redact.js` — redaction applied before storage/display/export.
- `background.js` — webRequest wiring, serialized state queue, badge.
- `test/` — Vitest units for matching, state merge, redaction, exports,
  health, decoders.

## Build

`npm run build` (web-ext 8/10+) produces `web-ext-artifacts/tag_inspector-1.0.1.zip`
from the manifest, icons, and source files (dev tooling, tests and docs are
excluded via `web-ext-config.cjs`).
