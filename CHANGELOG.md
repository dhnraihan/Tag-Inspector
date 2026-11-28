# Changelog

All notable changes to Tag Inspector are documented here.
Format based on Keep a Changelog; versioning is SemVer.

## [1.0.0] — 2025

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
- Vitest unit suite (137 tests: signatures, state, redaction, health, decoders,
  export, wiring, AMO policy), fixture page + local fixture server, manual
  test checklist, AMO submission notes.
