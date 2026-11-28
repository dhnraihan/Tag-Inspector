# Decision Log

Records non-obvious implementation decisions and open items.

## Architecture

- **D1 — Event page vs service worker:** Firefox MV3 uses `background.scripts`
  (event page). Chosen intentionally over `background.service_worker` for
  Firefox-only scope. State survives unloads via `storage.session`; all
  read-modify-write cycles serialize through one promise queue to prevent lost
  updates when Firefox wakes/kills the page.
- **D2 — `storage.session` as source of truth:** the storage copy is
  authoritative; every mutation writes through. There is no separate
  in-memory cache.
- **D3 — Broad webRequest listeners:** signatures generate narrow per-host
  URL filters, except GTM (any host, path-verified in the listener, narrowed to
  script/sub_frame/xhr types). A second `<all_urls>` listener handles
  `main_frame` (tab state reset).
- **D4 — MAIN-world probe communication:** probe posts to
  `window.postMessage` with `__tagInspectorProbe` marker; the isolated content
  script validates `event.source === window` and shape, then relays via
  `runtime.sendMessage`. No `browser.*` in the MAIN world (impossible there).
- **D5 — vendor names:** allowed in descriptions/UI text (spec permits naming
  vendors to say what is supported); extension name and badge stay brand-free.
- **D6 — legacy UA as informational:** `ua` is a full signature but flagged
  `legacy: true`; health check emits a deprecation warning rather than treating
  it like an active tag.
- **D7 — DevTools as pure subscriber:** panel never mutates state; it filters
  and pauses locally. Background remains the single source of truth over
  `runtime.connect` (`devtools-tag-inspector` port, `subscribe` handshake).
- **D8 — i18n at runtime:** `browser.i18n` cannot switch language at runtime,
  so `lib/i18n.js` loads `i18n/{en,bn}.json`; `_locales` still provides
  manifest name/description and `default_locale: "en"`.
- **D9 — dataLayer custom name:** probe reads `?l=<name>` from any
  `gtm.js` loader URL on the page (spec's custom dataLayer name support).
- **D10 — Listener registration is idempotent:** Firefox MV3 event pages
  re-run top-level code on wake, and `onInstalled`/`onStartup` can fire in the
  same lifecycle as that first evaluation. `registerWebRequest()` therefore
  guards on `BG.registered`; without the guard every request would be
  recorded two or three times.
- **D14 — Shared libs are declared, not imported:** `background.scripts`
  lists `lib/*.js` before `background.js`, so load order is part of the
  manifest instead of relying on `importScripts` (Firefox-only).
  `background.js` keeps a `typeof TI === "undefined"` fallback so it still
  works when launched without the packaged manifest. Content scripts load
  only the libs they use (`signatures.js`, `match.js`) to keep injection
  small.
- **D15 — Page identity comes from the network layer:** the `main_frame`
  `onBeforeRequest` reset writes a `page-info` observation (redacted URL +
  hostname). Popup header, Site Audit Mode keys and health checks all read
  it, so it must not be left to the content script (which does not run on
  every page type).
- **D17 — Settings are read through one sync point:** the options page writes
  `storage.local.settings` directly (so it works without the event page), and
  the background mirrors that key via `storage.onChanged` into `BG.settings`.
  Per-tag `enabledTags` is enforced at the detection edge
  (`BG.isTagEnabled` in `applyObs` and in the network loop), so disabling a
  tag stops recording immediately instead of only hiding it.
- **D16 — dataLayer transport:** the MAIN-world probe serializes the
  dataLayer (last 200 entries, depth 4, 200 chars) and posts it; the
  isolated script forwards it as a `datalayer` message and the background
  stores it in tab state via the normal observation path, so it is capped
  and redacted like every other value.
- **D20 — Accepted risk: the page controls the MAIN-world relay.** Any script
  running in the page can post a `__tagInspectorProbe` message with a fabricated
  globals list or dataLayer. Relaying is unavoidable for MAIN-world data (a
  content script cannot read page JS objects), so the payload is treated as
  untrusted *data*, never as instructions: shapes and lengths are validated,
  entries are deep-sanitized before storage, and the only consequence is a
  spoofed audit report on a hostile page — no data leaves the browser and no
  privilege is gained. Relayed messages are rate-limited (20/s) so a page
  cannot amplify them into unbounded storage writes or DOM scans. The probe
  also makes the extension detectable (`window.__tagInspectorProbe`), which is
  accepted for a local dev tool.
- **D11 — Audit Mode storage:** per-origin keys `audit:<hostname>` in
  `storage.local`, pages capped (default 50, oldest evicted). Opt-in per tab.
- **D12 — Redaction cannot be fully disabled for `ud[*]`:** Meta advanced
  matching (`ud[*]`) is always redacted (spec hard rule).
- **D13 — webRequest body capture:** `["requestBody"]` is requested only for
  the signatures that actually read a POST body (`needsBody`: GA4, legacy UA,
  TikTok) and never for the `<all_urls>` GTM listener (Firefox would copy the
  POST body of every request on every page). Decode = TextDecoder
  (fatal:false), 64 KB cap, `JSON.parse` in try/catch with a urlencoded-body
  fallback, formData flattened to pseudo-object. Raw bytes never stored.
- **D18 — Listeners are scoped to their own tags:** every webRequest listener
  receives the tag keys of the spec it was registered for and passes them to
  `matchAllNetwork(url, keys)`, so a request matched by the `<all_urls>` spec
  evaluates only GTM rules instead of all eleven signatures.
- **D19 — A failed write must not wedge the queue:** `mutateTab` chains with
  `then(run, run)` and stores a caught branch as the next queue tail, so one
  quota error cannot turn the chain into a permanently rejected promise (which
  silently dropped every later observation). Queues are per-tab. On a write
  error `state.makeRoom()` trims events (and the dataLayer snapshot) and the
  write is retried once; the retry is skipped if nothing shrank.

## Known limitations / open items (TODO(verify))

- **TikTok ID shape** (16–32 alnum) and `ttq.load` inline pattern — marked
  `TODO(verify)`; implemented defensively so a wrong pattern only affects the
  tiktok signature.
- **Twitter/X event param** (`events=`) semantics.
- **Hotjar hit hosts** beyond `*.hotjar.com` / `*.hotjar.io`.
- **Firefox tracking-protection error strings** — blocked-status classifier
  matches `NS_ERROR_TRACKING_URI`, `NS_ERROR_BLOCKED_BY_POLICY`,
  `NS_ERROR_BLOCKED_BY_CLIENT` (case-insensitive); exact current strings vary
  by Gecko version and blocker type.
- **Consent code bit order** — `gcs` decoded as `G1` + [ad][analytics]; vendor
  docs describe G100/G111 clearly but intermediate codes (G101/G110) mapping is
  inferred; the UI presents both fields from dataLayer commands as ground
  truth and the `gcs` decode as a secondary signal.
- **web-ext lint warnings:** 2 informational warnings remain because
  `data_collection_permissions` support landed in Firefox 140 (desktop) /
  142 (Android) while we intentionally set `strict_min_version: 128.0` per
  spec. Older Firefox ignores the key; lint reports 0 errors.
- **Popup "Rescan" on restricted pages:** silently no-ops (content scripts not
  injected there).

## Testing approach

- Pure logic (signatures/matching, state merge, redaction, export, health,
  decoders) lives in classic scripts with a guarded `module.exports`, imported
  directly by Vitest in Node.
- DOM/network behavior is covered by the fixture page + `MANUAL_TEST.md`
  (browser automation was not added to keep dev deps minimal per spec).
