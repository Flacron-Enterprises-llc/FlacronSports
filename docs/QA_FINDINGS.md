# QA findings

Browser pass on 2026-11-28/29 (UTC+5 local time; the test account's saved zone is America/Los_Angeles).

## Setup and limits of this pass

- Browser: the owner's Chrome through the Claude in Chrome extension, signed in by the owner as a staff account (Premium features through the staff role).
- Viewport: desktop only. The window is maximized at 1366×607 with 80% zoom, so pages laid out at 1707×758.
- **Not tested in this pass: tablet (820×1180) and mobile (390×844, 360×800).** Chrome ignored the resize request on the maximized window, and the site refuses to load in a frame, which is correct. Earlier automated runs covered 18 member pages on mobile (`docs/QA_REPORT.md`); they predate this pass.
- Fixes in this branch are **not deployed**. "Retest" below means unit tests and a type check, not the live site, unless it says otherwise.

## Routes checked

| Route | Result |
|---|---|
| `/app` dashboard | Loads. 116 live, 1,448 fixtures. HTML 1.58 MB (QA-03) |
| `/app/scores`, `?status=live`, `?sport=tennis` | Loads. Tabs and counts correct. Tennis has no games on these dates and says so |
| `/app/match/tsdb-2494497` football, live | Hero with 90+3′, TV listings in 8 countries, tabs Overview, Live updates, Statistics, Participants, Chat |
| `/app/match/tsdb-2555884` basketball, live | Q4 clock, form, Statistics tab empty (QA-08), venue "Unknown" (QA-11) |
| `/app/match/tsdb-2623113` cricket Test | "Day 3 of 5", "Score not available", season 2017-2018 (QA-01, QA-07) |
| `/app/watch` | Clips play through the provider's player. Competition filter has duplicates (QA-05) |
| `/app/search?q=india` | Correct mixed results across NBA, NCAA, cricket and ice hockey after about 10 s (QA-09) |
| `/app/standings/4328` | Loads after the boot loader |
| 34 member routes fetched from the page | All 200. No error text. `/app/live`, `/app/nope` and an unknown match id also 200 (QA-06, QA-10) |

Console: no errors from the site. The one exception seen came from an ad-blocking extension in the browser.

Data check, 2026-11-28: of 1,448 games, none was marked live more than 4 hours after its start. Games the feed left at "2H" or "NS" long after kickoff are kept out of Live and filed under Other, which is correct.

## Findings

### QA-01 High: most current cricket never reached the site. Fixed

- Route: `/app/match/tsdb-2623113`, `/app/scores?sport=cricket`, desktop.
- Steps: open the New Zealand v India Test on 2026-11-28.
- Expected: score and state of play ("Day 2: Stumps, India trail by 240 runs").
- Actual: "Score not available", status Other. IL T20 games that had finished showed no result.
- Root cause: `lib/sports/cricketdata.ts` asked for `offset=0` only. The source pages 25 rows at a time and held 68 rows. Page 2 had IL T20, WBBL, CSA four-day games and Australia v England; page 3 had the NZ v India Test and the Plunket Shield.
- Fix: one job run now reads every page (at most 4) and counts each page against the daily allowance. The number of runs per day shrinks to fit (`runsPerDay`), and the source's own `hitsToday` count stops a sweep 5 calls before its limit. Matching to the first source was already right (±1 day, "Cricket" suffix ignored); it simply never saw these games.
- Retest: 4 new unit tests (pages from row count, runs per day, a 3-page sweep, stopping at the reserve). The NZ v India row from page 3 matches the first source's event by the existing rules. Live retest after deploy.

### QA-02 High: paying members' days were UTC days. Fixed

- Route: `/app/scores`, desktop, signed in with a plan.
- Steps: sign in, open Scores, look for the `fs_tz` cookie.
- Expected: the cookie holds the member's zone, and "Today" is the member's day.
- Actual: no `fs_tz` cookie, so the server used UTC. A member in Pakistan after midnight saw yesterday as Today.
- Root cause: `<TimeZoneCookie />` was mounted only inside `PlanFrame`, the frame for accounts without a plan.
- Fix: mounted once in `AppShell` for every signed-in frame.
- Retest: type check. Live retest after deploy: the cookie should appear on first load.

### QA-03 High: dashboard sent the whole day to the browser. Fixed

- Route: `/app`, `/app/my-teams`.
- Actual: 1.58 MB of HTML each. The page passed all 1,448 full event records to a client component to draw about 30 cards.
- Fix: `lib/sports/local-feed.ts`. The server reads the member's follows from the backend, keeps their games plus the leading 24 games of each section, strips venue, provider ids and video links, and sends the day's counts and trending list separately. If follows cannot be read, the page falls back to the full day as before. My Teams sends only followed games.
- Retest: type check and unit tests. Size to be measured live after deploy.

### QA-04 Medium: dashboard and Scores disagreed on what today is. Fixed

- Dashboard and My Teams called `getEvents()` for the UTC day, Scores built the member's local day. Both now use `localDayFeed`.

### QA-05 Medium: duplicate competitions in the Watch filter. Fixed

- Route: `/app/watch`, competition select.
- Actual: "CYPRUS: 1. Division" beside "Cypriot First Division", "ENGLAND: Championship" beside "English League Championship".
- Root cause: clips not tied to a game keep the clip feed's name, and `competitionKey` did not treat "League" or "1." alike.
- Fix: the key drops the word "league" and reads "1." to "4." as ordinals; the option keeps the fixtures' spelling. This also lets more clips link to their game.
- Retest: 3 new assertions in `tests/video-clips.test.ts`; all 187 video tests pass.

### QA-06 Medium: `/app/live` was not found. Fixed

- Now redirects to `/app/scores?status=live`, keeping a valid `sport`.

### QA-07 Low: wrong season on a cricket game. Fixed

- The feed files the 2026 NZ v India Test under "2017-2018". A season whose years are more than a year from the game's date is now left out (`plausibleSeason`).

### QA-08 Medium: Statistics tab with nothing in it. Open

- Basketball live game: the tab opens to "Team statistics are published for a few major games only, and this game has none."
- Cause: the detail is loaded only when a tab asks for it, to save provider calls, so the tab list cannot know in advance.
- Suggested fix: once the detail has loaded and has no statistics and no period table, drop the tab.

### QA-09 Medium: slow search. Open

- `/app/search?q=india` drew results after about 10 seconds. Measure on the backend before changing anything.

### QA-10 Low: soft 404. Open

- `/app/match/doesnotexist`, `/app/nope` show the not-found page with HTTP 200, because `loading.tsx` starts the stream before `notFound()` runs. Member pages are not indexed, so the impact is small.

### QA-11 Low: "Unknown" venue. Open

- `lib/sports/thesportsdb.ts` passes `strVenue` through as written. Treat "Unknown" and "TBD" as no venue.

### QA-12 Low: times change after load. Open

- Times first render in the browser's zone and switch to the saved zone once preferences load.

### QA-13 Low: repeated requests. Open

- One Scores load requested `/api/billing/status` three times and `/api/me/notifications` twice.

### QA-14 Unconfirmed: endless boot loader. Watch

- Once, `/app/scores?sport=tennis` stayed on "Loading your dashboard" for over 100 seconds, with no console error and no failed request. It came right after a test that replaced the page with frames. A reload worked and it did not recur. Not counted as a bug until seen again.

### QA-15 Medium: test that started failing by date. Fixed

- `tests/community.test.ts` "waits for a confirmed result" used a fixed 2026-11-05 fixture with the real clock, so from about 2026-11-13 the 7-day void rule applied and the test failed. The clock is now held at the fixture's week for that test.

## Second pass, 2026-11-29

| ID | Finding | State |
|---|---|---|
| QA-09 | Search waited about 10 s on provider lookups | Fixed in `f3a2917`: answers cached 10 minutes, lookups cut off at 4 s with the partial note |
| QA-11 | "Unknown" venue shown | Fixed in `146f4f7` (`placeName`) |
| QA-13 | Billing status fetched again by the tour on every page | Fixed in `f3a2917` |
| QA-16 | `/app/live` showed an empty page after the first deploy: the page redirect arrived inside a 200 stream | Fixed in `f60df51` (middleware 307) |
| QA-17 | After the first deploy My Teams was still 1.49 MB: the follows were read from the wrong shape, so the full-day fallback ran | Fixed in `56d66c3`, with tests |
| QA-02 retest | `fs_tz` cookie present for the staff account on the live site | Pass |
| QA-01 retest | Job log: CricketData 3 pages, complete | Pass |

### Responsive check of public pages

Playwright with Chrome at 360×800, 390×844, 820×1180 and 1440×900 on 13 public pages, English and French: no page scrolls sideways, no broken images, no console errors. Inline text links in paragraphs and the footer are under 24 px tall, which WCAG allows for inline links. Screenshots are in the QA scratch folder, not the repository.

Member pages could not be checked at these sizes: the owner's Chrome window does not resize, and the separate test window needs the owner to sign in once.
