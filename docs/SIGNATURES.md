# Tag Inspector — Signature Reference

Every detection pattern lives as data in `lib/signatures.js`. This document lists
each pattern and how to verify it manually in Firefox DevTools (Network tab).
Anything not yet verified against live traffic or official docs carries a
`TODO(verify)` comment in the source — treat those as best-effort starting points.

Detection uses three independent layers. A tag counts as:

- **installed** — seen via script/DOM/global but no tracking hit yet
- **fired** — at least one matching network request observed
- **blocked** — a matching request errored with a tracking-protection error

---

## 1. Google Tag Manager (`gtm`, Tag Managers)

| Layer | Pattern |
| --- | --- |
| Script | any host, path `/gtm.js` with `?id=GTM-XXXX` (first-party loaders supported); `/gtm-*.js`; noscript `/ns.html?id=GTM-XXXX` |
| Network | `/gtm.js` fetch (container load) |
| Global | `google_tag_manager` object; keys `GTM-*` / `G-*` / `AW-*` classified into gtm / ga4 / gads |
| Inline | `dataLayer` with a `gtm.start` event |

- ID: `GTM-[A-Z0-9]{4,10}` (from `id=` param or `google_tag_manager` keys)
- Custom dataLayer name: `?l=<name>` query param on the loader; the dataLayer
  viewer reads that name.
- **Verify:** Network tab → filter `gtm.js` → request URL should be
  `…/gtm.js?id=GTM-XXXXXXX`. Search page source for `GTM-`.

## 2. Google Analytics 4 (`ga4`, Analytics)

| Layer | Pattern |
| --- | --- |
| Script | `googletagmanager.com/gtag/js?id=G-…` |
| Network | `*/g/collect` on `google-analytics.com` (incl. regional subdomains) and `analytics.google.com` |
| Global | `gtag`, `google_tag_manager["G-…"]` |
| Inline | `gtag('config','G-…')` |

- ID: `G-[A-Z0-9]{4,10}` (from `tid` param or loader `id=`)
- Event name: `en` param; custom dims: `ep.*` / `epn.*`; page: `dl`
- Consent: `gcs` / `gcd` params (see Health → consent-denied)
- **Verify:** Network tab → filter `collect` → `…/g/collect?v=2&tid=G-…&en=…`.

## 2b. Universal Analytics — legacy (`ua`, Analytics)

Informational entry; the vendor deprecated the platform.

| Layer | Pattern |
| --- | --- |
| Script | `google-analytics.com/analytics.js` |
| Network | `/collect` or `/r/collect` with `tid=UA-…` |
| Global | `ga`, `GoogleAnalyticsObject` |
| Inline | `ga('create','UA-…')` |

- ID: `UA-\d{1,10}-\d{1,4}`
- **Verify:** filter `collect` → `tid=UA-…`.

## 3. Google Ads (`gads`, Advertising)

| Layer | Pattern |
| --- | --- |
| Script | `googletagmanager.com/gtag/js?id=AW-…` |
| Network | `googleadservices.com/pagead/conversion/…`, `google.com/pagead/1p-conversion/…`, `googleads.g.doubleclick.net/pagead/viewthroughconversion/…` |
| Global | `google_tag_manager["AW-…"]` |
| Inline | `gtag('config','AW-…')` |

- ID: `AW-\d{6,}` (path segment or `id=`)
- Conversion label: `label` param or path `AW-ID/LABEL`; also `value`, `currency_code`
- **Verify:** filter `conversion` → URL contains `AW-\d+/` and `label=`.

## 4. Meta Pixel (`meta`, Advertising)

| Layer | Pattern |
| --- | --- |
| Script | `connect.facebook.net/<locale>/fbevents.js` |
| Network | `facebook.com/tr/?id=…&ev=…` (incl. `noscript=1` image) |
| Global | `fbq`, `_fbq` |
| Inline | `fbq('init','<id>')` |

- ID: 10–20 digits
- Event: `ev` param; custom data `cd[*]`; advanced matching `ud[*]` — **always redacted**
- **Verify:** filter `tr` → `id=…&ev=PageView`.

## 5. TikTok Pixel (`tiktok`, Advertising)

| Layer | Pattern |
| --- | --- |
| Script | `analytics.tiktok.com/i/pixel/events.js?sdkid=…` and `/i18n/pixel/events.js` |
| Network | `analytics.tiktok.com/api/v2/pixel` (POST body carries events) |
| Global | `ttq`, `TiktokAnalyticsObject`; pixel codes may be keys of `ttq._i` — TODO(verify) |
| Inline | `ttq.load('<code>')` — TODO(verify) |

- ID: 16–32 alnum chars (`sdkid`) — TODO(verify)
- Event: decoded from POST JSON body `{events:[{event,properties}]}`
- **Verify:** filter `pixel` → POST to `api/v2/pixel`, check the payload tab.

## 6. Hotjar (`hotjar`, Session Replay / Heatmaps)

| Layer | Pattern |
| --- | --- |
| Script | `static.hotjar.com/c/hotjar-<id>.js` |
| Network | any `*.hotjar.com` / `*.hotjar.io` traffic |
| Global | `hj`, `_hjSettings.hjid` |
| Inline | `_hjSettings={hjid:…}` |

- ID: numeric 5–9 digits (from script path or `hjid`)
- Event label: generic "session/recording traffic seen"
- **Verify:** filter `hotjar` → `hotjar-<id>.js?sv=…`.

## 7. Microsoft Clarity (`clarity`, Session Replay / Heatmaps)

| Layer | Pattern |
| --- | --- |
| Script | `clarity.ms/tag/<id>` |
| Network | `*.clarity.ms/collect` |
| Global | `clarity` |

- ID: from the script path `/tag/<id>`
- **Verify:** filter `clarity` → script `clarity.ms/tag/<id>`, hit `…/collect`.

## 8. LinkedIn Insight Tag (`linkedin`, Advertising)

| Layer | Pattern |
| --- | --- |
| Script | `snap.licdn.com/li.lms-analytics/insight.min.js` |
| Network | `px.ads.linkedin.com/collect?pid=…` (also `conversionId`) |
| Global | `_linkedin_partner_id`, `_linkedin_data_partner_ids` (obfuscated names possible), `lintrk` |
| Inline | `_linkedin_partner_id = '…'` |

- ID: partner id, 6–12 digits
- **Verify:** filter `collect` → `pid=…`.

## 9. Pinterest Tag (`pinterest`, Advertising)

| Layer | Pattern |
| --- | --- |
| Script | `s.pinimg.com/ct/core.js` |
| Network | `ct.pinterest.com/v3/?tid=…&event=…` (also `/user/`) |
| Global | `pintrk` |
| Inline | `pintrk('load','<tid>')` |

- ID: `tid`, 9–20 digits
- Event: `event` param
- **Verify:** filter `ct.pinterest.com` → `tid=…&event=…`.

## 10. X / Twitter Pixel (`twitter`, Advertising)

| Layer | Pattern |
| --- | --- |
| Script | `static.ads-twitter.com/uwt.js` |
| Network | `t.co/i/adsct`, `analytics.twitter.com/i/adsct` (x.com variants watched) |
| Global | `twq` |
| Inline | `twq('config','<id>')` |

- ID: `txn_id` / `p_id` param or `twq('config',…)`
- Event: `events` param — TODO(verify)
- **Verify:** filter `adsct` → `txn_id=…`.

## 11. Microsoft Advertising UET (`bing`, Advertising)

| Layer | Pattern |
| --- | --- |
| Script | `bat.bing.com/bat.js` |
| Network | `bat.bing.com/action/0?ti=…&evt=…`, `/p/action/<id>`, mirror `bat.bing.net` |
| Global | `uetq`, `UET` |
| Inline | `new UET({ti:'…'})` |

- ID: `ti`, 6–12 digits
- Event: `evt` / `ea` / `ec` / `el` / `ev` params
- **Verify:** filter `action/0` → `ti=…`.

---

## False-positive discipline

- Matching is host + path + param based; a wrong pattern can only ever mislabel
  or miss **its own tag**, never break others (each signature is independent).
- Host suffix matching is anchored right (`evil.io` cannot impersonate
  `google-analytics.com`).
- `TODO(verify)` marks: TikTok ID shape/inline patterns, Twitter event param,
  Hotjar hit-host specifics, exact Firefox tracking-protection error strings.
