# Changelog

All notable changes to Tag Inspector are documented here.
Format based on Keep a Changelog; versioning is SemVer.

## [Unreleased]

### Fixed
- Cross-tag misattribution on shared endpoints: `extractIdFromUrl` now
  enforces each signature's `idPattern`, the legacy UA matcher is anchored so
  it no longer claims GA4 `/g/collect`, and the shared `gtag/js` loader is
  attributed to GA4 or Google Ads by ID prefix (network and script layers).
  GTM-injected `G-`/`GTM-` container keys are classified again (`slice(0,3)`
  used to produce `"G-A"`/`"GTM"`).
- Options timeout setting no longer double-converts to 60 s; "strip query"
  checkbox no longer inverted; re-importing the same settings file works.
- Blocked-request events obey the per-tab event cap; quota recovery actually
  retries with a trimmed state (`makeRoom`); long beacon URLs still get their
  response status attached.
- DevTools pause / preserve-across-navigation / show-raw now work; popup no
  longer throws when exporting on a restricted page and updates live via
  `storage.session` changes; i18n load failures degrade to English/keys.

### Performance
- Observations mutate the storage copy instead of deep-cloning the whole tab
  state (~29× faster on a 240 KB state); queues are per-tab; completed
  responses only write/broadcast when a status actually changed.
- Request bodies are copied only for the signatures that read them (GA4, UA,
  TikTok); the `<all_urls>` GTM listener is limited to script-ish types;
  wildcard host patterns are compiled once; SPA rescans and page-supplied
  probe messages are throttled; DevTools rows are reused.

## [1.0.1] — 2026-11-29

### Security
- Content scripts can read only their own tab; `save-settings` and
  `clear-all-data` are rejected unless the sender URL is our own extension
  origin (works for extension pages opened in a tab too).
- CSV export neutralises spreadsheet formula injection: cells starting with
  `=`, `+`, `@` or a non-numeric `-` are prefixed with an apostrophe.
  Markdown table cells escape `|` and newlines.
- Audit hostnames are validated before they become `storage.local` keys.

### Fixed
- A failed per-tab write no longer poisons the serialization queue: one
  quota error used to silently stop every later update for the session.
  storage.session quota recovery trims the oldest events and retries once.
- Async message handlers always answer, so the popup can no longer hang on a
  rejected storage call; `rescan` validates its tab id.
- The MAIN-world probe no longer materialises huge array-likes via
  `Array.from`.

### Performance
- The `<all_urls>` GTM listener is scoped to its own signatures and no longer
  requests POST bodies (Firefox was copying every request body on every page).
- Badge repaints (200 ms), background broadcasts (120 ms) and DevTools panel
  renders are coalesced.
- Audit writes are serialized and skipped when the page/tag snapshot is
  unchanged.
- The content script de-duplicates findings, caches inline `<script>` text and
  budgets inline scanning to 2 MB per pass.

## [1.0.0] — 2026-11-29

### Added
- Detection of 11 marketing/analytics/tracking tag families (GTM, GA4,
  legacy Universal Analytics, Google Ads, Meta Pixel, TikTok Pixel, Hotjar,
  Microsoft Clarity, LinkedIn Insight, Pinterest Tag, X/Twitter Pixel,
  Microsoft Advertising UET) via three layers: network (webRequest), DOM scan,
  and JS globals (MAIN-world probe).
- Per-tag state model with installed/fired/blocked status, ID extraction,
  event decoding, and health checks.
- Toolbar badge (green/orange/red + count), popup with category grouping,
  search, ID/source chips, expandable events, dataLayer viewer, Consent Mode
  snapshot.
- DevTools panel with live request table, filters, detail pane with redaction
  + show-raw, pause/clear/preserve, JSON export.
- Exports: JSON, CSV, Markdown, copy-all-IDs; Site Audit Mode with page × tag
  matrix and per-site reports.
- Options page: per-tag toggles, theme, language (English/বাংলা), badge mode,
  timeouts/caps, redaction settings, settings export/import, clear-all-data.
- Privacy hardening: 100% local, strict CSP, no innerHTML (ESLint-enforced),
  untrusted-input validation, default redaction, URL query/fragment stripping.
- Vitest unit suite (144 tests: signatures, state, redaction, health, decoders,
  export, hardening, wiring, AMO policy), fixture page + local fixture server,
  manual test checklist, AMO submission notes.
