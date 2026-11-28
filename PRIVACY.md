# Privacy Policy — Tag Inspector

**Last updated:** 2026-11-29 (v1.0.1)

Tag Inspector processes everything **locally, in your browser**. It does not
collect, store remotely, or transmit any data.

## What the extension reads

- Network requests matching known marketing/analytics tag patterns (URL,
  method, status code; POST bodies are decoded **in memory only**, capped at
  64 KB, and reduced to a few decoded fields — raw bodies are never persisted).
- Page DOM: script/iframe/img URLs and inline script text that match tag
  patterns.
- JS globals on the page (`google_tag_manager`, `fbq`, …) and the page's
  `dataLayer` array (last 200 entries, size-capped).

## What is stored

- `storage.session` (cleared when the browser closes): per-tab detection state
  (tag IDs, statuses, capped event list, dataLayer snapshot, badge info).
- `storage.local`: your settings, and Site Audit Mode data (per-origin tag
  summaries, capped pages). Clear it any time from Options → "Clear all stored
  data" or the popup's per-site "Clear site audit".

## What is redacted

By default, values for keys such as `email`, `phone`, `cid`, `uid`,
`user_id`, `external_id`, Meta `ud[*]` (advanced matching) are replaced with
`[redacted]` in the DevTools detail pane and in every export. Page URLs —
including URL-valued params such as `dl`/`page_location` — are stripped of
query strings and fragments in exports. Redaction can be reviewed in Options
but cannot be used by the extension to send data anywhere — there is no
network access. The raw decoded values required by the DevTools "show raw"
toggle live only in in-memory `storage.session`, never on disk; the popup's
dataLayer viewer shows the page's own dataLayer snapshot as captured.

## What is never done

- No network requests by the extension itself (no telemetry, no analytics,
  no update pings beyond Firefox's normal add-on update mechanism handled by
  Mozilla).
- No remote code execution; no `eval`/`new Function`; all code ships in the
  signed package.
- No accounts, no identifiers, no tracking of you.

## Permissions

- `webRequest` + `<all_urls>` host permission: to observe tag requests on the
  pages you browse (read-only; the extension never blocks or modifies them).
- `storage`: local persistence described above.
- `activeTab`: to show the popup/devtools integration for the current tab.

`browser_specific_settings.gecko.data_collection_permissions.required` is set
to `["none"]` — the extension declares it collects no data, which is accurate.

## Contact

Open an issue on the project repository.
