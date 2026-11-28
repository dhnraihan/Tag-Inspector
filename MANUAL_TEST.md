# Manual Test Checklist — Tag Inspector

Run `npm run start` (web-ext run, launches a fresh Firefox profile) and
`npm run serve:fixtures` (fixture server at `http://localhost:8765`).

## 1. Fixture page — core detection

- [ ] Open `http://localhost:8765/test/fixtures/index.html`
- [ ] Badge appears with the number of detected tags (11 or 12 incl. legacy UA
      — reload if less; some loaders need a moment)
- [ ] Badge color: orange while something is installed-not-fired; green once
      everything with beacons has fired (use the buttons); red if a hit errors
- [ ] Popup → all 11 tags listed, grouped: Tag Managers / Analytics /
      Advertising / Session Replay
- [ ] Correct IDs: `GTM-TEST1234`, `G-TESTTEST00`, `AW-987654321`,
      `123456789012345`, `TESTSDKID1234567890`, `1234567`, clarity id,
      `1122334`, `2612345678901`, `o8test99`, `87654321`
- [ ] Detection-source chips: GTM shows Script+DOM+Global; Meta shows
      Script+Global+Network (after firing a beacon); Clarity shows Script+Network
- [ ] Status pills: "installed" before firing, "fired" after the buttons
- [ ] Click an ID chip → toast "Copied", clipboard contains the ID
- [ ] Card expand → last 5 events with names (e.g. `page_view`, `PageView`,
      `AddToCart`)

## 2. Event decoding

- [ ] Click "Fire fake GA4 collect" → GA4 card gets event `user_engagement`
      with `ep.engagement_time`
- [ ] Click "Fire fake Meta /tr" → event `AddToCart`, `cd[value]` visible,
      `ud[em]` shown as `[redacted]`
- [ ] Click "Fire fake Bing action" → event `user`, action `Click`

## 3. Health checks

- [ ] Meta has duplicate-init (two `fbq('init')` calls) → warning appears
- [ ] Click "Fire 2x page_view within 2s" → duplicate-page-view warning
- [ ] GTM noscript iframe is present → GTM detected via DOM source too
- [ ] dataLayer viewer shows consent default + update commands and
      `gtm.js`/`page_view` entries
- [ ] Consent Mode snapshot: `ad_storage` granted (after update), entries
      reflect default denied → update granted

## 4. Real sites

- [ ] Open any site with GA4 (e.g. a news site) → badge counts tags, GA4 shows
      `fired` with real events from `g/collect`
- [ ] Verify a site using GTM first-party loading (`gtm.js` on the site's own
      domain) is detected

## 5. ETP Strict / content blockers

- [ ] Firefox Settings → Privacy → Strict
- [ ] Reload a tracked site → some tags become "installed" only, or "blocked"
      (badge red) — check the warnings text mentions tracking protection
- [ ] (Optional) Install uBlock Origin → repeat → blocked status again

## 6. SPA navigation

- [ ] Open any SPA (e.g. a site with client-side routing)
- [ ] Navigate a client route → DOM re-scan fires; URL in popup updates;
      tags injected by the route appear
- [ ] Use the fixture "Simulate SPA route change" button → no duplicate GTM
      entries beyond caps

## 7. iframes

- [ ] Open a page embedding a third-party iframe (e.g. YouTube embed)
- [ ] Requests made inside the iframe are still recorded by the network layer
      and carry a `frameId` ≠ 0 in the panel detail pane (the MAIN-world globals
      probe runs in the top frame only)

## 8. Private window

- [ ] Open a tracked site in a private window → detection works; nothing
      persists after the window closes (storage.session is per-session)

## 9. Restricted pages

- [ ] Open `about:blank`, `about:config`, and an addons.mozilla.org page
- [ ] Popup shows the "restricted page" message instead of tag list; badge
      does not error

## 10. DevTools panel

- [ ] DevTools (F12) → "Tag Inspector" tab
- [ ] Request table populates live while browsing the fixture page
- [ ] Filters: by tag, by status (200 / ≥400 / blocked), by text — all work
- [ ] Click a row → detail pane shows decoded params; `ud[em]` redacted
- [ ] "Show raw" → warning appears, unredacted value visible
- [ ] Pause → new events accumulate only after Resume; Clear empties;
      Preserve-across-navigation keeps rows over a reload
- [ ] Export → JSON file downloads

## 11. Popup exports

- [ ] Export JSON / CSV / Markdown → files download; Markdown contains the
      page × tag table; CSV opens in Excel (CRLF line endings, quoted cells)
- [ ] "Copy all IDs" → clipboard has one ID per line
- [ ] Page URL in exports has no query string or fragment (default); enable
      "strip query" off in Options → re-export → query present

## 12. Site Audit Mode

- [ ] Toggle Audit Mode in the popup footer
- [ ] Visit 3+ pages on the same origin (or fixture + fixture?route=x)
- [ ] Popup → Site audit section shows page × tag matrix
- [ ] "Export site audit" downloads Markdown with per-page tag lists
- [ ] "Clear site audit" empties it

## 13. Options

- [ ] Disable a tag (e.g. Hotjar) → after reload it no longer appears
- [ ] Disable a tag and fire its beacon without reloading the extension →
      nothing new is recorded (settings are synced live from storage)
- [ ] Theme dark / light / system all render correctly (check both schemes)
- [ ] Language বাংলা → popup UI switches to Bangla; English back to auto
- [ ] In Bangla, health-check warnings are translated too (not raw keys)
- [ ] Badge mode "Hidden" → badge text empty
- [ ] Not-fired timeout 1 s → more "installed but not fired" warnings on slow
      pages (expected)
- [ ] Export settings → JSON file; modify a value; import → values applied;
      importing a malformed file shows "Invalid settings file."
- [ ] Clear all data → session state and audit data gone

## 14. Keyboard shortcut

- [ ] `Alt+Shift+T` opens the popup

## 15. Perf sanity

- [ ] Popup opens instantly (< ~200 ms) from cached state
- [ ] Network tab of a heavy page shows no extension-origin requests at all
