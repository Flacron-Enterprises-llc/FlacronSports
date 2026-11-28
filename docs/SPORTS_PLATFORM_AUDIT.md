# Sports platform audit

Date: 2026-11-29. Branch `audit/p0-remediation`. Live site checked: https://flacronsport.com (deployed commit `22c3d6d`).
Browser evidence and bug details: `docs/QA_FINDINGS.md`. Fixes and test runs: `docs/IMPLEMENTATION_LOG.md`.

This audit started from the existing product, not from a blank template. The platform was already a working multi-sport product. The work here was to find what is actually wrong with it, fix the defects with the most user impact, and write down the rest honestly.

## 1. Current architecture

| Layer | What is there |
|---|---|
| Framework | Next.js 15 (App Router), React 18, TypeScript, Tailwind, Radix UI. npm. |
| Pages | `app/[locale]` with English at `/` and French at `/fr`. Marketing in `(site)`, the product in `/app/*`, auth in `(auth)`. Rendered on AWS Amplify. |
| API | `app/api/*` route handlers. Served by an ECS container behind API Gateway (`BACKEND_ONLY=true`). Amplify pages call it with the member's Firebase token (`API_ORIGIN`, `lib/member-fetch.ts`). |
| Data store | Firestore through `lib/doc-db.ts`. Provider snapshots are stored gzip-compressed. Daily backups, 14 days. |
| Auth | Firebase Auth upgraded to Identity Platform, TOTP for staff. Every API route verifies the ID token (`lib/api-auth.ts`). |
| Plan wall | No free plan (D-034). Data routes answer 401 without a token and 402 without a plan. Staff roles pass. |
| Billing | Stripe, test mode. Webhook verified. |
| Email | Amazon SES. |
| Jobs | EventBridge `rate(15 minutes)` calls `/api/jobs/tick` with `CRON_SECRET`. Lease-protected. |
| Sports data | TheSportsDB Premium (all sports), CricketData (second cricket source). |
| Video | ScoreBat football clips, YouTube highlights from an approved channel list, TV listings. No live streams. |
| Monitoring | CloudWatch alarms (errors, webhook, jobs, feed, budget). `/api/health` reports the commit. |
| Tests | Vitest (58 files, ~1,960 tests), Playwright public suite with axe. |
| Mobile | Flutter app in `mobile/` calling the same API. |

## 2. Feature inventory

| Feature | State | Note |
|---|---|---|
| Sports covered | Working | 11 sports, each with its own adapter in `lib/sports/adapters/` |
| Live scores | Working | One live call for all sports, at most once a minute, laid over stored days |
| Fixtures and results | Working | Scores page by local day, status tabs, sport and competition filters |
| Live centre | Working, now with `/app/live` | The Live tab of Scores. `/app/live` was a not-found page; it now redirects there |
| Match centre | Working | Sport-specific hero, Overview, Live updates, Statistics, Participants, Chat |
| Cricket live state | **Broken, fixed** | The second source was read one page out of three. See QA-01 |
| Team, league, standings, cups, race schedule | Working | Calculated tables where the feed has none |
| Player pages and comparison | Working | Plus and Premium |
| Search | Working, slow | About 10 s cold for "india" (QA-09) |
| Favourites and My Teams | Working | Server limit per plan |
| Alerts | Partially working | 15-minute job, so a score alert can be 15 minutes late. No push notifications (no messaging key) |
| Video highlights | Working | ScoreBat clips and approved YouTube channels |
| Live streams | Missing by design | No broadcast rights. Nothing claims a stream. TV listings point to broadcasters |
| Admin | Partially working | Operations, coverage, moderation, billing health, audit log. No stream review queue; approved channels are a code list |
| Time zones | **Broken, fixed** | Paying members never sent their zone to the server. See QA-02 |
| Accounts, billing, plan wall | Working | Covered by earlier live checks (`docs/QA_REPORT.md`) |

## 3. Browser-tested routes

Chrome, desktop (1366×607 window at 80% zoom, so a 1707 px wide viewport), signed in as a staff account. Mobile sizes could not be tested in Chrome this session: the window is maximized and ignored resize requests, and the site correctly refuses to be framed. See `docs/QA_FINDINGS.md`.

Dashboard, Scores (all tabs, live tab, tennis), match pages for football (live), basketball (live), cricket (Test), Watch, Search, standings, plus a server fetch of 34 member routes for status, size and time.

## 4. Bugs found

| ID | Severity | Summary | State |
|---|---|---|---|
| QA-01 | High | Cricket second source read only the first 25 of 68 rows: live Tests, four-day games, IL T20, WBBL and an Australia v England T20I never reached the site; NZ v India Test showed "Score not available" | Fixed |
| QA-02 | High | Time zone cookie set only for accounts without a plan, so every paying member's Scores day was the UTC day | Fixed |
| QA-03 | High | Dashboard and My Teams pages were about 1.58 MB of HTML each: the whole day (1,448 games) was sent to the browser | Fixed |
| QA-04 | Medium | Dashboard and My Teams used the UTC day while Scores used the member's day | Fixed |
| QA-05 | Medium | Watch competition filter listed one competition twice ("ENGLAND: Championship" and "English League Championship") | Fixed |
| QA-06 | Medium | `/app/live` was a not-found page | Fixed |
| QA-07 | Low | Cricket showed season "2017-2018" on a 2026 Test | Fixed |
| QA-08 | Medium | Statistics tab is offered before the page knows the game has statistics | Open |
| QA-09 | Medium | Search takes about 10 s on a cold server | Open |
| QA-10 | Low | Unknown match IDs and unknown `/app/*` paths return HTTP 200 with the not-found page | Open |
| QA-11 | Low | Venue shows the provider's literal "Unknown" | Open |
| QA-12 | Low | Times briefly show the browser's zone, then the saved zone, after load | Open |
| QA-13 | Low | `/api/billing/status` is requested three times and `/api/me/notifications` twice per page load | Open |
| QA-14 | Unconfirmed | Once, a Scores load stayed on "Loading your dashboard" for over 100 s. A reload worked and it did not happen again | Watch |
| QA-15 | Medium | A unit test fails from about 2026-11-13 on, because its fixture date became more than 7 days old | Fixed |

Reproduction steps and root causes are in `docs/QA_FINDINGS.md`.

## 5. Data provider limits

| Provider | Plan seen | Limit that matters |
|---|---|---|
| TheSportsDB | Premium | Rate limit shared through one queue. Statistics, lineups and timelines for a few major games only. No tennis on the checked dates |
| CricketData | Free, 100 hits a day (`info.hitsLimit` on 2026-11-28) | 25 rows a page. A full sweep is now 3 pages, so about 26 refreshes a day (one every 55 minutes) |
| ScoreBat | Starter, 5,000 credits a month | Polled every 2 hours |
| YouTube | No API key in use | Highlights come from the feed's video links, filtered by an approved channel list |

Details and costs: `docs/PROVIDER_MATRIX.md`.

## 6. Streaming limits

The site holds no broadcast rights and embeds no live stream. Highlights play only through YouTube's or ScoreBat's own player. TV listings say where a game airs. See `docs/STREAMING_POLICY.md`. Open owner questions: whether a paid wall around these embeds is allowed by YouTube and ScoreBat terms, and review of the approved channel list.

## 7. Performance and responsive issues

- Dashboard payload (fixed, QA-03). Scores is still about 380 KB of HTML for a full day.
- A hard load of any `/app` page shows a full-screen loader while auth and preferences load (about 2 to 4 s).
- Search is slow on a cold server (QA-09).
- Mobile layouts were checked by earlier automated runs (`docs/QA_REPORT.md`, 18 pages), not in this session.

## 8. Security

- Provider keys stay server-side. CricketData's key travels in its URL, so errors never log the URL; the paging change keeps that rule and the tests check it.
- The site refuses to be framed (seen when a same-origin iframe was refused).
- Admin APIs check roles on the server. Members are refused (earlier live check).
- Open from earlier work: rotate the TheSportsDB, API-Football, ScoreBat and Stripe keys that were shared in chat.

## 9. Recommended architecture

Keep the current shape. It already has per-sport adapters, a normalized event model, one shared provider queue, stored snapshots and a plan wall enforced on the server. The changes worth making next:

1. Move the approved video channel list from code to an admin-managed registry with review history (`docs/STREAMING_POLICY.md`).
2. Add a stream record type (live, external-live, highlight, replay) so a licensed live provider can be added without touching pages.
3. Send event cards, not full events, from every list page (done for Dashboard and My Teams).
4. Decide on a paid CricketData plan if cricket matters: the free plan's 100 calls a day caps live cricket at one refresh every 55 minutes.

## 10. Prioritized plan

| Priority | Work |
|---|---|
| Done now | QA-01 to QA-07, QA-15 |
| Next | QA-08 (hide empty Statistics), QA-09 (search speed), QA-10 (404 status) |
| Then | Admin channel registry and stream records; mobile pass on real devices |
| Owner | CricketData plan, embed terms, channel list review, key rotation |
