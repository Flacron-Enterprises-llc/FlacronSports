# Implementation log

## 2026-11-29: audit and P0 fixes

Branch `audit/p0-remediation`, on top of `57a1fe1`. **Not committed or deployed yet.** Findings referred to by ID are in `docs/QA_FINDINGS.md`.

### Changes

| Finding | Files | Change |
|---|---|---|
| QA-01 | `lib/sports/cricketdata.ts`, `lib/sports/service.ts` | CricketData is read page by page (25 rows, at most 4 pages) in one job run. `runsPerDay` fits the runs into the daily allowance, the source's `hitsToday` stops a sweep at the reserve, and the run result reports `pages` and `complete` |
| QA-02 | `components/dashboard/app-shell.tsx` | `TimeZoneCookie` moved from the no-plan frame to `AppShell`, so every signed-in member sends their zone |
| QA-03, QA-04 | `lib/sports/local-feed.ts` (new), `app/[locale]/app/page.tsx`, `app/[locale]/app/my-teams/page.tsx`, `components/dashboard/dashboard-home.tsx` | Dashboard and My Teams build the member's local day, send only the games they draw as slim cards, and get day counts and trending from the server |
| QA-04 | `app/[locale]/app/scores/page.tsx` | Uses the same `localDayFeed` instead of its own copy of the logic |
| QA-05 | `lib/video/facets.ts` | Competition keys treat "League" and "1." alike; the filter keeps the fixtures' spelling |
| QA-06 | `app/[locale]/app/live/page.tsx` (new) | `/app/live` redirects to the Live tab of Scores |
| QA-07 | `lib/sports/adapters/shared.ts`, `lib/sports/adapters/cricket.ts` | `plausibleSeason` drops a season years away from the game |
| QA-15 | `tests/community.test.ts` | Clock held at the fixture's week in one date-dependent test |
| Docs | `docs/*.md`, `README.md`, `.env.example` | Audit, QA findings, provider matrix, architecture, streaming policy, this log; README setup and docs index; missing env names (`API_ORIGIN`, `BACKEND_ONLY`, `ANTHROPIC_API_KEY`, `ASSISTANT_MODEL`, `COMMUNITY_ENABLED`, `JOBS_ENABLED`) |

### Tests added

- `tests/cricketdata.test.ts`: page count from row count, runs per day, a three-page sweep at offsets 0, 25 and 50 with the key kept out of the result, a sweep stopped at the reserve, and `plausibleSeason`.
- `tests/video-clips.test.ts`: three competition-key assertions.

### Checks run

| Check | Result |
|---|---|
| `npx tsc --noEmit` | Pass |
| `npx vitest run` | 1,960 of 1,960 pass (58 files). Before the QA-15 fix one test failed, with or without these changes |
| `npx next lint` | Not run: ESLint is not configured in this project (`next lint` opens its setup prompt) |
| `npx next build` | Pass (105 pages; compile, types and static generation clean) |
| Chrome, live site | Desktop only, before these fixes. Mobile and tablet not tested (`docs/QA_FINDINGS.md`) |

### After deploy, check live

1. `fs_tz` cookie appears for a paying member; Scores "Today" matches the member's date after midnight in UTC+5.
2. `/app` HTML size well under the 1.58 MB seen before.
3. The job run result for cricket shows `pages: 3, complete: true`, and the NZ v India Test (or the current Test) shows its state of play.
4. CricketData `hitsToday` stays under 95 for the day.
5. `/app/live` lands on the Live tab.

### Remaining

- QA-08 empty Statistics tab, QA-09 slow search, QA-10 soft 404, QA-11 "Unknown" venue, QA-12 zone flicker, QA-13 repeated requests.
- Admin-managed video channel registry and stream records (`docs/STREAMING_POLICY.md`).
- Mobile and tablet pass in a real browser or device.
- ESLint setup.
- Owner: CricketData plan, embed terms, channel list review, key rotation.

## 2026-11-29 (second pass): official live streams, deploys and more fixes

Owner asked for the rest of the plan, streaming included, using the existing keys (no rotation yet).

### Deployed

| Commit | Change |
|---|---|
| `7aa75d5` | First pass above (cricket pages, time zone, dashboard size, Watch duplicates, season guard) |
| `146f4f7` | Official live streams from approved YouTube channels; placeholder venues dropped |
| `f3a2917` | Search no longer waits on slow provider lookups; tour stops re-asking billing |
| `56d66c3` | Dashboard and My Teams read the member's follows correctly (the first pass fell back to the whole day) |
| `f60df51` | `/app/live` redirects in middleware with a real 307 |

Stack `flacron-sport` updated once, through a reviewed change set: new `YouTubeSecretArn` parameter, `ImageTag` set to the running image, `DesiredCount=1`. Only the task definition, service and scaling references changed.

### Live streams (streaming plan, option B)

- YouTube Data API v3 enabled on the `flacronsport` Google Cloud project. A key restricted to that API is in Secrets Manager as `flacron-sport/production/youtube` and reaches ECS as `YOUTUBE_API_KEY`.
- `lib/video/youtube-live.ts`: rules. `lib/video/live-streams.ts`: storage, match page and Watch access, play check. `lib/video/channels.ts`: the approved channel list, now shared.
- The 15-minute job reads half the approved channels each run (each about every 30 minutes) and keeps streams that are live or scheduled. About 5,000 of 10,000 free quota units a day.
- Shown by rule only when: the channel id is approved, embedding is allowed, the video is public and live or scheduled, the title names both sides of one game, and the stream starts between 2 hours before and 90 minutes after kick-off. Anything else waits in Admin → Live streams, where staff can tie a stream to a game or reject one (audited).
- Match page: "Official live stream" player above the tabs, muted start, channel named, YouTube region rules applied before play. Watch: official streams lead the Live section.

### Verified live

- CricketData sweep: `pages: 3, complete: true, matches: 68` in the job log.
- `fs_tz` cookie set for a paying member.
- YouTube job, 2026-11-29 00:04 UTC: 83 of 84 approved channels resolved (`laligaeasports` no longer exists under that handle), 42 streams read, 4 live, 2 shown on games, 10 waiting for review. Shown: Six Nations' own channel streaming Scotland v Argentina and France v South Africa (Nations Championship).
- Match page shows "Official live stream · Starts …". From Pakistan it says the broadcaster does not allow the stream in this country, from YouTube's own region list, and offers no play button.
- `/app/live` answers 307 to the Live tab.
- Team page Upcoming: one provider call failed during a deploy and the section was missing; the page said the list may be incomplete. Now falls back to the provider's second version (`3008074`).
- Later commits: `5da84dd` lease released on deploy, `9679695` job log lists waiting streams, `3008074` times in the member's zone from first paint, `86c33a8` short club names in stream titles.

### Still open

- Member pages on mobile and tablet: needs the owner to sign in once in the test browser window (`docs/QA_FINDINGS.md`).
- QA-08 (Statistics tab before data is known), QA-10 (soft 404), QA-12 (time flicker).
- "Watch on official broadcaster" links: TV listings give channel names only, not watch pages; a verified list per competition and country is needed from the owner.

## Third pass (2026-11-29): more official live streams

- **YouTube quota.** Uploads are now read from each channel's public RSS feed, which costs no quota. The Data API is asked only about videos not seen before, or still live or scheduled. Ordinary uploads are remembered (`plain`, last 4,000) and never read again. Six channels a run are also read through `playlistItems` as a check on the feed, and up to ten channels whose feed fails fall back to it. A run costs a few units instead of about 50, so every channel is read on every run, not every second one.
- **Channel list.** Added 50 federation, league and promoter channels that stream live on YouTube, across cricket, basketball, volleyball, rugby, ice hockey, baseball, football, American football, combat sports and motorsport. Each handle was checked against YouTube's channel search (name, verified badge, audience) before it was added. Guessed handles are unsafe: `@bcci` is a small unrelated channel and `@englandcricket` does not exist.
- **ScoreBat live streams.** The Starter plan includes `video-api/v3/live-streams/` (the endpoint's own error says so), but only the highlights feed was being read. The job now reads the stream list every two hours, the same turn as the feed, to keep monthly credits free for viewing. It treats every video on the list as a stream and joins each to its game. It is shown only inside the existing `streamOpen` window. The job log records the list's shape (row count, field names, sample title) without addresses, because those carry the token.
- **Other platforms (researched, not integrated).**
  - Twitch: a few official leagues (Kings League) stream there. It needs a Twitch developer app (Client ID and Secret) from the owner.
  - Kick: mostly esports.
  - Not usable: FIFA+ (merged into DAZN), Red Bull TV, ICC.tv, Dailymotion, Vimeo and Facebook. They offer no public embed or discovery API, or an unusable one.

### Third pass, continued: accuracy fixes found in live testing (2026-11-29)

- **Plan chip.** A paid plan picked on an earlier visit stayed in `localStorage`, so a plain "Get started" and the sign-in page both showed it. Now sign-up keeps a plan only when the link carries one, and sign-in never shows a plan or goes to checkout.
- **Cricket innings against the wrong side.** CricketData labels one side's innings with its own name and the other side's with both names (`"Andaman Admirals,Bihar Rising Inning 1"`), in either order. All both-names labels went to the first side named. A live four-day match therefore showed Warriors with four innings and Dolphins with none.
  - Such innings now go to the side that has not batted that innings number.
  - When more than one split fits, the one agreeing with the stated lead, deficit or target wins. This also detects an enforced follow-on.
  - The job log lists innings labels that do not split cleanly (`oddInnings`).
- **Four-day games shown as Tests.** CricketData types every two-innings match `test`. Domestic series (Four-Day, Sheffield Shield, Ranji Trophy and others) are now first-class, scheduled for four days.
- **Stream matching.**
  - A multi-day match's daily stream ties to the match on any of its days while it is unfinished.
  - A game listed on each of the three days the job reads counts once.
  - A game known only by its date matches on that date.
  - Build-up, preview, press, reaction and weigh-in shows wait for admin review instead of showing as "Official live stream".
- **Stale warning.** Live cricket and motorsport warn after 15 minutes without an update, not 5, because their feeds move in larger steps.
- **Race schedule.** The feed named 2027 the current Formula 1 season while 2026's last two races were still to run. The schedule now shows the season whose next session comes first. The feed's "Qualifing" is spelled correctly.
- **Member page speed.** Every member page prefetched the dozen pages in the menu on load, and each prefetch rendered on the server. On the page being opened, about ten API calls then took around five seconds each. Menu links now load their page on hover, touch or focus.

## 2026-11-29 — football streams, cricket refresh, billing

- Football live streams: 15 more official channels (CazéTV, Saudi Pro League, K League, Thai League, AIFF, WSL, Liga F, DAZN Women's Football, CBS W Golazo, CONMEBOL Libertadores, Lega B, Kings League Spain/Italy/World, Baller League UK). Each was checked in YouTube's channel search for name, verified badge and audience. First tick: 145 channels read, 0 failed.
- Portuguese and Spanish pre-match and post-match shows (pré-jogo, pós-jogo, previa, rueda de prensa…) are not tied to the game.
- The ScoreBat live-stream log now says how many streams are tied to a game. ScoreBat's lawful live streams are mostly smaller leagues (Bahrain, Armenia, Iraq, Azerbaijan on 2026-11-29). Top leagues have no lawful free stream, so the site shows their TV listings.
- Cricket: a run is counted once the source answers, so ticks stopped by deploys no longer use up the daily share. When the labels contradict the stated deficit, the deficit decides which side a follow-on belongs to (Boland v Knights). The free plan allows about 20 four-page runs a day, so scores update roughly every 72 minutes. A paid CricketData plan is the fix for faster updates.
- Billing: staff see the plan their access includes instead of "No plan".

## 2026-12-18 — Twitch streams live

- Twitch app "FlacronSport Live" created by the owner (2FA required). Credentials are in Secrets Manager `flacron-sport/production/twitch` ({client_id, client_secret}) and reach ECS through stack parameter `TwitchSecretArn` (change set on 2026-12-18; ImageTag cf0347c).
- 15 official channels checked against Twitch's user list (name, description, partner status). The first tick resolved all 15.
- The ScoreBat live list on the same tick held 64 streams, 42 of them tied to a game.

## 2026-12-23 — Azure web mirror, Twitch/Reddit footer, web-only deploys

- Web mirror on Azure Container Apps (`ca-flacronsports-web-prod`, RG `rg-flacronsports-prod`), deployed by `deploy-multicloud.yml` after every successful `Deploy backend` run (docs/MULTICLOUD.md). Merge `db87ec8` (PR #3) set it up; merge `d107876` (PR #4) auto-ran deploy-multicloud 51413275845 and the mirror served `d107876` in `/deploy-version.json`, noindex, canonical on flacronsport.com.
- IBM Code Engine mirror: code and bootstrap are in place, job gated by `IBM_ENABLED`; not created yet because the IBM CLI login had expired.
- Footer socials gained Twitch and Reddit (PR #4), live on flacronsport.com and the Azure mirror.
- Web-only pushes skip the ECS build and rollout (`changes` job in `deploy.yml`): PR #4 ran `deploy` = skipped, Amplify + mirrors deployed. Browser tests now also run after web-only pushes.
- Firebase authorized domains and the Growth Engine app's allowed domains include the Azure mirror host.

## 2026-12-24 — IBM Code Engine mirror live

- `infra/ibm/bootstrap.sh` ran (RG `FlacronSports`, CE project `flacronsports-prod`, app `flacronsports-web`, ICR namespace `flacronsports` with retention newest 3, pull secret `icr-flacronsports-pull-global`, service IDs `flacronsports-puller` / `flacronsports-deployer`; deployer key stored as `ibm-production` secret `IBM_CLOUD_API_KEY`). Fixed the namespace check in the script (a literal newline in `tr -d` made a re-run try to create the namespace again).
- `ibm-production` variables set, repository variable `IBM_ENABLED=true`. Manual run 51475423164 (target ibm) deployed `369569a`: `/deploy-version.json` matched, noindex, canonical on flacronsport.com, Twitch and Reddit in the footer.
- Firebase authorized domains (project `flacronsport`) and the Growth Engine app's allowed domains include the IBM host (GE tracking probe from that origin passes the domain check).

