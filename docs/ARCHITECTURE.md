# Architecture

How sports data travels from a provider to a member's screen, and where each rule lives. Deployment detail is in `docs/DEPLOY_AND_ROLLBACK.md`, the data model in `docs/DATA_MODEL.md`.

## Runtime

```
Browser ──► Amplify (Next.js pages, server render)
              │  fs_member cookie = Firebase ID token
              ▼
          API Gateway ──► ECS backend (same Next.js app, BACKEND_ONLY=true, /api/* only)
                              │
                              ├─► Firestore (snapshots, accounts, plans, community)
                              ├─► TheSportsDB, CricketData, ScoreBat   (keys server-side)
                              └─► Stripe, SES
EventBridge, every 15 min ──► /api/jobs/tick (CRON_SECRET, lease)
```

Pages never call a provider. With `API_ORIGIN` set, a server render asks the backend as the member (`lib/member-fetch.ts`); the backend checks the token and the plan (401 / 402) before it reads data. Without `API_ORIGIN` (local work, tests) the service reads providers directly.

## Data flow

```
provider JSON
  → lib/sports/thesportsdb.ts          one request queue, rate-limit cooldown, timeouts
  → lib/sports/adapters/<sport>.ts      per-sport reading: status, score, details
  → SportEvent (lib/sports/types.ts)   normalized, UTC times, provider id kept
  → stored snapshot (gzip, Firestore)  visitors read this, not the provider
  → live overlay                        one live call for all sports, at most once a minute
  → CricketData merge                   cricket only, matched by sides and ±1 day
  → localDayFeed (lib/sports/local-feed.ts)   the member's own day from the UTC days it overlaps
  → page: Scores (full day, paged) / Dashboard, My Teams (cards only)
  → components/sports/*                 sport-specific cards, hero, tabs
```

### The event model

`SportEvent` holds sport, competition, participants, UTC start, a status from a fixed set (scheduled, live, finished, postponed, canceled, abandoned, interrupted, unknown), and a score that is a discriminated union by shape: `team`, `innings`, `sets`, `classification`, `none`. Sport facts live in `details`, also a union by `kind` (cricket, tennis, motorsport, combat, rugby, volleyball, basketball, american-football). The raw provider status is kept for operators. Users never see provider names or ids (D-025).

A game the feed never closed is `unknown`, shown under Other, never as Live.

### Per-sport adapters

Each sport reads the provider's fields its own way: football periods and clock, cricket innings text and formats, tennis sets, motorsport sessions and classification, combat cards and bouts, and so on. Adding a sport means a new adapter, a `details` kind, card and hero parts, and an entry in the enabled sports list. A sport with no source is not offered.

### Two cricket sources

TheSportsDB gives the cricket calendar. CricketData gives state of play and scores. The job sweeps every page of CricketData's current list, within the daily allowance:

- `runsPerDay(daily, pages)` turns the daily call budget into a number of runs, from the pages the last sweep needed.
- `budgetDecision` spaces runs through the day; a missed run is never made up in a burst.
- `afterAnswer` reads the source's own `hitsToday` and stops 5 calls before its limit.

A CricketData game fills the matching TheSportsDB event (same sides in either order, within a day). A game with no match is shown on its own.

## Freshness

| Data | Kept for |
|---|---|
| Live scores | 1 minute; shown as live only within 5 minutes of the last read |
| A stored day | 45 minutes, refreshed by the job |
| Results near today | 15 minutes |
| Match detail | 15 minutes, 1 minute while live and the detail tab is open |
| CricketData | one sweep per allowed run; live state usable for 3 hours, results kept 14 days |
| ScoreBat clips | 2 hours |

Requests for the same day share one build. Provider errors fall back to the last snapshot and the page says it is not current.

## Time zones

The browser writes its zone, or the member's saved zone, to the `fs_tz` cookie from `AppShell` (every signed-in frame). Server pages read it to build the member's day. Times are drawn in the browser by `LocalTime`.

## Video

`lib/video/catalog.ts` builds Watch: ScoreBat clips tied to games, YouTube highlights from approved channels, TV listings. `lib/video/viewing.ts` decides what a match page may play. See `docs/STREAMING_POLICY.md`.

## Where the plan wall is enforced

`lib/billing/require-plan.ts` on every data route. The page shell (`components/dashboard/app-shell.tsx`) only decides which frame to draw; it is not the wall.
