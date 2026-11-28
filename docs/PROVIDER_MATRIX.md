# Provider matrix

What each source gives FlacronSport, what it costs and where it stops. Checked against the providers' own answers where a date is given. Costs marked Unknown have not been confirmed from a bill or contract (`docs/COST_ASSUMPTIONS.md`). No provider was added or switched in this pass.

## Sports data

| | TheSportsDB | CricketData (cricapi.com) | API-Football |
|---|---|---|---|
| Used for | Every sport: fixtures, results, live scores, match detail, standings, teams, players, TV listings | Cricket only: state of play and scores the first source lacks | Not used |
| Plan | Premium (checked 2026-11-06) | Free: 100 hits a day (`info.hitsLimit`, 2026-11-28) | Free, 100 requests a day, ended 2026-11-19 (checked 2026-11-06) |
| Key | `THESPORTSDB_API_KEY`, server only | `CRICKETDATA_API_KEY`, server only. Travels in the URL, so URLs are never logged | `.env.local` only, not wired |
| Who calls it | ECS backend through one queue; visitors read stored snapshots | The 15-minute job only | Nobody |
| Refresh | Live scores at most once a minute; stored days, detail and entrants 15–45 minutes | One full sweep per allowed run. With 68 rows (3 pages) that is about 26 runs a day, one every 55 minutes | — |
| Cost | Unknown | $0 on the free plan | $0 |
| Live data | Yes, for games the provider covers live | Yes, state of play text and innings | — |
| Stats, lineups, timeline | Football and a few major games in other sports | No | — |
| Gaps seen | No tennis on 2026-11-06 to 08 or 2026-11-28. Cricket scores often missing. Some dates wrong (NZ v India Test filed a day early). Some seasons wrong ("2017-2018" on a 2026 Test) | 25 rows a page; the free plan caps refreshes | — |
| Attribution | Shown to users as "Verified match data" (D-025). Commercial terms to be confirmed by the owner | Commercial terms to be confirmed | — |

### Coverage by sport (TheSportsDB, 2026-11-28, UTC day)

| Sport | Games | Live at 19:40 UTC | Notes |
|---|---|---|---|
| Football | 1,054 | 43 | 286 games the feed never closed are filed under Other, not Live |
| Basketball | 123 | 32 | Quarter scores where the feed gives them |
| Ice hockey | 146 | 12 | |
| American football | 54 | 27 | |
| Volleyball | 25 | 1 | |
| Baseball | 13 | 0 | |
| Rugby | 12 | 0 | |
| Motorsport | 10 | 0 | Sessions, no live timing |
| Cricket | 8 | 0 | Before the paging fix. CricketData adds many more (QA-01) |
| Combat sports | 3 | 0 | Cards and results only |
| Tennis | 0 | 0 | Off-season and/or not covered. The site says nothing is scheduled; it does not invent games |

Sports listed in the brief with no source at all: badminton, table tennis. They are not offered.

## Video

| | ScoreBat | YouTube (through the feed's links) | TV listings |
|---|---|---|---|
| Gives | Football goal clips and highlights, tied to games | Official highlights from approved channels | Which broadcaster shows a game, by country |
| Plan | Starter, 5,000 credits a month (token live 2026-11-06) | YouTube Data API v3, free 10,000 units a day; key `flacron-sport/production/youtube` (2026-11-29). Used for live stream discovery; highlights still use the free oEmbed check | Part of TheSportsDB |
| Refresh | Every 2 hours, about 1,800 credits a month | With the event | With the event |
| Embedding | ScoreBat's own embed | YouTube's own player, only for channels on the approved list | No video; names only |
| Cost | Spec lists $69 a month; our invoice unconfirmed | $0 | Included |
| Open | Commercial terms and whether a paid wall around the embed is allowed | Same question; channel list needs owner review | — |

## Upgrade paths worth pricing

1. **CricketData paid plan.** The free plan's 100 hits limit live cricket to one refresh about every 55 minutes. A paid plan would let the job refresh every 15 minutes.
2. **A tennis source.** TheSportsDB returned no tennis in any checked window. Tennis needs a dedicated feed for live point scores.
3. **A licensed live video partner.** None exists. Any partner must come with written embed rights; see `docs/STREAMING_POLICY.md`.

No new paid dependency was added in this pass.
