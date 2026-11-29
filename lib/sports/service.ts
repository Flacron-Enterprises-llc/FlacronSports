import { createHash } from "node:crypto"
import { gunzipSync, gzipSync } from "node:zlib"
import { ApiError } from "@/lib/api-auth"
import { getAdminDb } from "@/lib/firebase-admin"
import { memberFetch, MemberAccessRequired } from "@/lib/member-fetch"
import { countMetric } from "@/lib/ops/metrics"
import { cricketFormat, multiDayLength } from "./adapters/cricket"
import { CRICKET_DATA_PREFIX, cricketDataEvent, fillFromCricketData, matchFor, mergeCricketData, readCricketDataMatch, sideInnings, usableMatches, type RawCricketMatch } from "./adapters/cricketdata"
import { afterAnswer, budgetDecision, dailyHits, fetchCurrentMatches, keepMatches, PAGE_ROWS, pagesFor, runsPerDay, type CricketBudget } from "./cricketdata"
import { footballHalves, legAggregate, mayHaveLegs } from "./adapters/football"
import { hockeyCardTimeline, hockeyPeriods, hockeyTimelineShort } from "./adapters/ice-hockey"
import { Breaker, CircuitOpenError, type BreakerStatus } from "./breaker"
import { calculatesTable, calculateTable, canHaveTable, type CalculatedTable, type CalculatedUnit } from "./calculated"
import { entrantsOf, INDIVIDUAL_SPORTS } from "./entrants"
import { activeLeagues, CALLS_PER_TICK, chooseLeagues, dayPath, fileRows, indexPath, LEAGUE_COLLECTED, leaguePaths, mergeRows, nextDates, RESULT_CALLS, RESULT_SPORTS, resultsWanted, WINDOW_PAST_DAYS, type CollectIndex, type CollectLeague, type GameDate } from "./collect"
import { coverageRules, eventAllowed, sportAllowed } from "./coverage"
import { CRICKET_KINDS } from "./score-filters"
import { normalizeLineups, normalizeStats, normalizeTimeline, type MatchDetail, type RawLineup, type RawStat, type RawTimeline } from "./detail"
import { advancedPlayer, isPlayerId, normalizeMoves, normalizePlayer, type PlayerAdvanced, type PlayerMove, type PlayerProfile, type RawFormerTeam, type RawPlayer } from "./player"
import { CUP_COMPETITIONS, knockoutRounds, previousSeason, RACE_SERIES, raceWeekends, type KnockoutRound, type RaceWeekend, type SeasonView } from "./seasons"
import { isCovered, normalizeEvent, PROVIDER_NAME, toUtc, type RawEvent, type RawResult } from "./thesportsdb"
import { SPORTS, type EventFeed, type SportDefinition, type SportEvent, type SportId } from "./types"

const BASE = "https://www.thesportsdb.com/api/v1/json"
const TIMEOUT_MS = 6000
const BACKEND_TIMEOUT_MS = 20_000
// Every provider call in this process shares one queue, so traffic and the scheduled
// job together stay under the rate limit. A visitor never waits long for a place.
const PROVIDER_GAP_MS = 3000
// The paid plan allows 100 calls a minute across the service, and this gap holds per
// task. Up to 3 tasks at 30 calls each leaves room for their live score polls. Raising
// MaxCapacity in flacron-sport.yml means widening this.
const PAID_PROVIDER_GAP_MS = 2000
const RATE_LIMIT_COOLDOWN_MS = 60_000
const VISITOR_MAX_WAIT_MS = 6000
const VISITOR_BUDGET_MS = 8000
const SNAPSHOT_FRESH_MS = 45 * 60_000
// Other days refresh in rotation, so their snapshots are older between visits.
const CALENDAR_FRESH_MS = 2 * 3_600_000
const REVALIDATE_SECONDS = 120
const LIVE_BASE = "https://www.thesportsdb.com/api/v2/json"
const V2_PATH = "v2/"
const LIVE_FRESH_MS = 60_000
const LIVE_LIMIT_MS = 5 * 60_000
const LIVE_TIMEOUT_MS = 4000
// Normalizing a busy day is real work on a small task, and every page view asks for it.
const BUILT_FEED_MS = 30_000

// "123" is the provider's public test key: a handful of events per query and no
// commercial licence. The feed is reported as limited until a paid key is set.
function apiKey(): { key: string; limited: boolean } {
  const key = process.env.THESPORTSDB_API_KEY
  return key ? { key, limited: false } : { key: "123", limited: true }
}

export const feedIsLimited = (): boolean => apiKey().limited

const feedBreaker = new Breaker("feed")
const liveBreaker = new Breaker("live")

export const providerStatus = (): BreakerStatus[] => [feedBreaker.status(), liveBreaker.status()]

/** How each sport's last scheduled refresh went. Empty until a job has run on this task. */
const sportStates = new Map<SportId, "ok" | "stale" | "unavailable">()
export const sportFeedStates = (): Partial<Record<SportId, string>> => Object.fromEntries(sportStates)

const FRESH_MS = REVALIDATE_SECONDS * 1000
const STALE_LIMIT_MS = 6 * 3_600_000
const PEEK_LIMIT_MS = 48 * 3_600_000

// Each entry can be a whole day's feed on a 512 MB task, and visitors choose some of the keys.
const MEMORY_MAX_ENTRIES = 300
const memory = new Map<string, { data: unknown; at: number }>()
const inFlight = new Map<string, Promise<unknown>>()
// When a path was really fetched. The memory cache's own time restarts on every read.
const savedAt = new Map<string, number>()
const builtFeeds = new Map<string, { feed: Promise<EventFeed>; at: number }>()

export function clearFeedCache(): void {
  memory.clear()
  inFlight.clear()
  savedAt.clear()
  builtFeeds.clear()
  liveScores = { rows: new Map(), at: 0, tried: 0 }
  feedBreaker.succeed()
  liveBreaker.succeed()
  sportStates.clear()
}

let nextCallAt = 0

async function takeTurn(maxWaitMs: number): Promise<void> {
  if (process.env.NODE_ENV !== "production") return
  const now = Date.now()
  const at = Math.max(now, nextCallAt)
  if (at - now > maxWaitMs) throw new Error("Provider queue is full")
  nextCallAt = at + (apiKey().limited ? PROVIDER_GAP_MS : PAID_PROVIDER_GAP_MS)
  if (at > now) await new Promise((resolve) => setTimeout(resolve, at - now))
}

/** A plain 404 is the provider answering, so only overload, server errors and silence count against it. */
function noteResult(breaker: Breaker, name: string, status: number | null): void {
  if (status === 429) countMetric(`${name}_rate_limited`)
  if (status === null || status === 429 || status >= 500) {
    breaker.fail(status === null ? "no_response" : `status_${status}`)
    countMetric(`${name}_failures`)
  } else {
    breaker.succeed()
  }
}

async function request<T>(path: string, background = false): Promise<T> {
  const running = inFlight.get(path)
  if (running) return running as Promise<T>

  const task = (async () => {
    // Checked first as well, so nobody queues for a call that will not be made.
    if (feedBreaker.status().state === "open") throw new CircuitOpenError("feed")
    await takeTurn(background ? Number.POSITIVE_INFINITY : VISITOR_MAX_WAIT_MS)
    feedBreaker.assertReady()
    countMetric("feed_calls")
    // Our own memory and snapshot caches do this job. Next's data cache would also log the
    // full URL, key included, whenever a busy day is too big for it.
    const second = path.startsWith(V2_PATH)
    const response = await fetch(second ? `${LIVE_BASE}/${path.slice(V2_PATH.length)}` : `${BASE}/${apiKey().key}/${path}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      ...(second ? { headers: { "X-API-KEY": apiKey().key } } : {}),
    }).catch((error: unknown) => {
      noteResult(feedBreaker, "feed", null)
      throw error
    })
    if (response.status === 429) nextCallAt = Math.max(nextCallAt, Date.now() + RATE_LIMIT_COOLDOWN_MS)
    noteResult(feedBreaker, "feed", response.status)
    if (!response.ok) throw new Error(`Provider responded ${response.status}`)
    // The table call answers with an empty body for every sport but football: nothing to show, not a failure.
    const body = await response.text()
    return (body ? JSON.parse(body) : {}) as T
  })().finally(() => inFlight.delete(path))

  inFlight.set(path, task)
  return task
}

interface Snapshot {
  data: unknown
  at: number
}

const snapshotDoc = (path: string) =>
  getAdminDb()?.collection("feed_snapshots").doc(createHash("sha1").update(path).digest("hex"))

export async function readSnapshot(path: string): Promise<Snapshot | null> {
  try {
    const doc = await snapshotDoc(path)?.get()
    if (!doc?.exists) return null
    const { body, packed, at } = doc.data() as { body?: string; packed?: Uint8Array; at: number }
    savedAt.set(path, at)
    return { data: JSON.parse(packed ? gunzipSync(packed).toString("utf8") : (body as string)), at }
  } catch {
    return null
  }
}

export async function writeSnapshot(path: string, data: unknown, at: number): Promise<void> {
  savedAt.set(path, at)
  // A busy football day is over 1 MB of JSON, the most one Firestore document can hold.
  const packed = gzipSync(JSON.stringify(data))
  await snapshotDoc(path)?.set({ packed, at }).catch((error: unknown) => {
    console.error("Snapshot not stored", error instanceof Error ? error.message : "unknown")
  })
}

/**
 * Visitors read the stored snapshot, and the scheduled job is what calls the
 * provider, so traffic cannot trip its rate limit. On any failure the last good
 * answer is kept and reported as stale, including after a restart.
 */
/** Oldest write goes first. Its stored time goes too, so neither map outgrows the cap. */
function remember(path: string, data: unknown, at: number): void {
  memory.delete(path)
  memory.set(path, { data, at })
  while (memory.size > MEMORY_MAX_ENTRIES) {
    const oldest = memory.keys().next().value as string
    memory.delete(oldest)
    savedAt.delete(oldest)
  }
}

async function load<T>(path: string, refresh = false, snapshotFreshMs = SNAPSHOT_FRESH_MS, storedOnly = false): Promise<{ data: T; stale: boolean }> {
  const cached = memory.get(path)
  const now = Date.now()
  if (!refresh && cached && now - cached.at < FRESH_MS) return { data: cached.data as T, stale: false }

  const snapshot = refresh ? null : await readSnapshot(path)
  if (snapshot && now - snapshot.at < snapshotFreshMs) {
    remember(path, snapshot.data, now)
    return { data: snapshot.data as T, stale: false }
  }
  // An older answer now beats a slow one. The scheduled job is what brings it up to date.
  if (snapshot && now - snapshot.at < STALE_LIMIT_MS) return { data: snapshot.data as T, stale: true }
  if (storedOnly) throw new ApiError(503, "provider_unavailable", "Sports data is temporarily unavailable")

  try {
    const data = await request<T>(path, refresh)
    remember(path, data, now)
    await writeSnapshot(path, data, now)
    return { data, stale: false }
  } catch {
    const fallback = cached && now - cached.at < STALE_LIMIT_MS ? cached : (snapshot ?? (await readSnapshot(path)))
    if (fallback && now - fallback.at < STALE_LIMIT_MS) return { data: fallback.data as T, stale: true }
    throw new ApiError(503, "provider_unavailable", "Sports data is temporarily unavailable")
  }
}

/** What is already stored, with no provider call. For views that must never spend the quota. */
async function peek<T>(path: string): Promise<T | null> {
  const now = Date.now()
  const cached = memory.get(path)
  if (cached && now - cached.at < FRESH_MS) return cached.data as T
  const snapshot = await readSnapshot(path)
  if (!snapshot || now - snapshot.at >= PEEK_LIMIT_MS) return (cached?.data as T | undefined) ?? null
  remember(path, snapshot.data, now)
  return snapshot.data as T
}

async function fetchJson<T>(path: string): Promise<T> {
  return (await load<T>(path)).data
}

/** A game filed by the league job. These stay good past the snapshot limits: a fixture list does not go off. */
async function collectedDay(sport: SportDefinition, date: string): Promise<RawEvent[]> {
  if (!LEAGUE_COLLECTED.has(sport.id)) return []
  const path = dayPath(sport, date)
  const cached = memory.get(path)
  if (cached && Date.now() - cached.at < FRESH_MS) return (cached.data as { events: RawEvent[] }).events
  const stored = await readSnapshot(path)
  const events = (stored?.data as { events?: RawEvent[] } | undefined)?.events ?? []
  remember(path, { events }, Date.now())
  return events
}

const DAY_FEED_DAYS = 31
const CRICKET_DATA_PATH = "cricketdata/currentMatches"
const CRICKET_BUDGET_PATH = "cricketdata/budget"

async function eventsForSport(sport: SportDefinition, date: string, refresh = false, storedOnly = false): Promise<{ events: SportEvent[]; stale: boolean }> {
  if (sport.id !== "cricket") return firstSourceEvents(sport, date, refresh, storedOnly)
  try {
    const result = await firstSourceEvents(sport, date, refresh, storedOnly)
    return { ...result, events: await withCricketData(sport, date, result.events) }
  } catch (error) {
    const events = await withCricketData(sport, date, []).catch(() => [])
    if (events.length === 0) throw error
    return { events, stale: true }
  }
}

const CRICKET_NEARBY_DAYS = [-4, -3, -2, -1, 1]

/** The stored cricket rows of a day, read only to keep one game from showing on two days. */
async function storedCricketDay(sport: SportDefinition, date: string): Promise<SportEvent[]> {
  const query = new URLSearchParams({ d: date, s: sport.providerKey as string })
  return rowsToEvents(mergeRows(await collectedDay(sport, date), (await peek<{ events: RawEvent[] | null }>(`eventsday.php?${query}`))?.events), sport)
}

/** Scores and state of play from the second source, laid over the day or added where the first source has no game. */
async function withCricketData(sport: SportDefinition, date: string, events: SportEvent[]): Promise<SportEvent[]> {
  const stored = await storedCricketData()
  if (!stored || stored.matches.length === 0) return events
  const matches = usableMatches(stored.matches, stored.at, Date.now())
  const days = CRICKET_NEARBY_DAYS.map((offset) => utcDate(new Date(Date.parse(`${date}T12:00:00Z`) + offset * 86_400_000)))
  const nearby = (await Promise.all(days.map((day) => storedCricketDay(sport, day).catch(() => [])))).flat()
  return mergeCricketData(events, nearby, matches, date, stored.at, utcDate())
}

interface CricketDataStore {
  matches: RawCricketMatch[]
  at: number
}

/** Written only by the scheduled job. Visitors read it and never call the source. */
async function storedCricketData(): Promise<CricketDataStore | null> {
  const cached = memory.get(CRICKET_DATA_PATH)
  if (cached && Date.now() - cached.at < FRESH_MS) return cached.data as CricketDataStore
  const snapshot = await readSnapshot(CRICKET_DATA_PATH)
  if (!snapshot) return (cached?.data as CricketDataStore | undefined) ?? null
  const data = { matches: (snapshot.data as { matches?: RawCricketMatch[] }).matches ?? [], at: snapshot.at }
  remember(CRICKET_DATA_PATH, data, Date.now())
  return data
}

/**
 * Called by the scheduled job only. One run sweeps every page of the current list, and the
 * day's runs shrink to fit the pages a sweep needs, so the daily allowance still holds.
 */
export async function refreshCricketData(now: Date = new Date(), fetcher: typeof fetch = fetch): Promise<Record<string, unknown>> {
  const key = process.env.CRICKETDATA_API_KEY?.trim()
  if (!key) return { skipped: "not_configured" }
  const saved = ((await readSnapshot(CRICKET_BUDGET_PATH))?.data ?? memory.get(CRICKET_BUDGET_PATH)?.data) as CricketBudget | undefined
  const decision = budgetDecision(saved, now, runsPerDay(dailyHits(), saved?.pages))
  if (!decision.call) {
    const { used, lastAt, day, hitsToday } = decision.budget
    return { skipped: decision.reason, used, runs: runsPerDay(dailyHits(), saved?.pages), day, lastAt: lastAt ? new Date(lastAt).toISOString() : null, hitsToday }
  }
  const saveBudget = async (budget: CricketBudget) => {
    remember(CRICKET_BUDGET_PATH, budget, now.getTime())
    await writeSnapshot(CRICKET_BUDGET_PATH, budget, now.getTime())
  }
  // The time is kept before the call, so a run that dies half way is never retried at once.
  // The run is counted once the source answers: a run stopped by a deploy before that spent
  // nothing, and counting it held the scores back for hours. The source's own count and its
  // reserve still cap the day if an answered run dies before it is saved.
  let budget: CricketBudget = { ...decision.budget, lastAt: now.getTime() }
  await saveBudget(budget)
  const first = await fetchCurrentMatches(key, fetcher)
  budget = afterAnswer({ ...budget, used: budget.used + 1 }, first.info, first.limitReached)
  await saveBudget(budget)
  if (!first.ok) return { refused: true, hitsToday: budget.hitsToday, hitsLimit: budget.hitsLimit }
  const pages = pagesFor(first.info?.totalRows)
  const answer = { matches: [...first.matches] }
  let complete = true
  for (let page = 1; page < pages; page++) {
    // The source's own count stops the sweep before the reserve is touched.
    if (budget.stopped) {
      complete = false
      break
    }
    const next = await fetchCurrentMatches(key, fetcher, page * PAGE_ROWS).catch(() => null)
    budget = afterAnswer(budget, next?.info, next?.limitReached ?? false)
    if (!next?.ok) {
      complete = false
      break
    }
    answer.matches.push(...next.matches.filter((match) => !answer.matches.some((seen) => seen.id === match.id)))
  }
  budget = { ...budget, pages }
  await saveBudget(budget)
  const previous = (await storedCricketData())?.matches ?? []
  const finished = (raw: RawCricketMatch) => {
    const status = readCricketDataMatch(raw)?.status
    return status === "finished" || status === "abandoned"
  }
  // A sweep cut short drops unfinished games on unread pages: their last state is no longer known.
  const data: CricketDataStore = { matches: keepMatches(previous, answer.matches, now, finished), at: now.getTime() }
  remember(CRICKET_DATA_PATH, data, now.getTime())
  await writeSnapshot(CRICKET_DATA_PATH, { matches: data.matches }, data.at)
  // For the job log: innings labels that do not split cleanly between the two sides, so a
  // score shown against the wrong side can be traced to what the source sent.
  const oddInnings = answer.matches.flatMap((match) => {
    const labels = (match.score ?? []).map((row) => row.inning ?? "")
    const teams = match.teams ?? []
    const counts = sideInnings(match, teams).map((list) => list.length)
    const odd = labels.some((label) => label.includes(",")) || counts.some((count) => count > 2) || (labels.length >= 2 && counts.includes(0))
    const rows = (match.score ?? []).map((row) => `${row.inning ?? ""}=${row.r ?? "?"}/${row.w ?? "?"}`)
    // Two-innings games first: they are where a misplaced innings is hardest to spot.
    return odd ? [{ many: labels.length > 2, line: `${teams.join(" v ")} [${match.status ?? ""}]: ${rows.join(" | ")}` }] : []
  }).sort((a, b) => Number(b.many) - Number(a.many)).slice(0, 25).map((item) => item.line)
  return { matches: answer.matches.length, pages, complete, stored: data.matches.length, hitsToday: budget.hitsToday, hitsLimit: budget.hitsLimit, stopped: budget.stopped, ...(oddInnings.length ? { oddInnings } : {}) }
}

async function firstSourceEvents(sport: SportDefinition, date: string, refresh = false, storedOnly = false): Promise<{ events: SportEvent[]; stale: boolean }> {
  const query = new URLSearchParams({ d: date, s: sport.providerKey as string })
  const nearToday = Math.abs(Date.parse(date) - Date.parse(utcDate())) <= 86_400_000
  const live = nearToday ? await liveRows() : NO_LIVE
  const collected = await collectedDay(sport, date)
  // Far ahead the league lists are all there is, and asking the day feed would spend a call per visit.
  if (LEAGUE_COLLECTED.has(sport.id) && Math.abs(Date.parse(date) - Date.parse(utcDate())) > DAY_FEED_DAYS * 86_400_000) return { events: rowsToEvents(collected, sport, live), stale: false }
  const running = await runningOn(sport, date, live).catch(() => [])
  try {
    const { data, stale } = await load<{ events: RawEvent[] | null }>(`eventsday.php?${query}`, refresh, nearToday ? SNAPSHOT_FRESH_MS : CALENDAR_FRESH_MS, storedOnly)
    // The sport is rechecked per record, so a stray row can never be filed under the wrong sport.
    return { events: [...rowsToEvents(mergeRows(collected, data.events), sport, live), ...running], stale }
  } catch (error) {
    if (collected.length === 0) throw error
    return { events: [...rowsToEvents(collected, sport, live), ...running], stale: true }
  }
}

function rowsToEvents(rows: RawEvent[] | null | undefined, sport: SportDefinition, live: LiveRows = NO_LIVE): SportEvent[] {
  return (rows ?? []).filter((raw) => (!raw.strSport || raw.strSport === sport.providerKey) && isCovered(raw, sport.id)).map((raw) => normalizeEvent(withLive(raw, live), sport.id))
}

interface RawLive {
  strHomeTeam?: string | null
  strAwayTeam?: string | null
  idEvent?: string | null
  intHomeScore?: string | number | null
  intAwayScore?: string | number | null
  strStatus?: string | null
  strProgress?: string | number | null
}

type LiveRows = Map<string, RawLive>

const NO_LIVE: LiveRows = new Map()
// The live feed carries one number per side, which only fits these sports' scores.
const NO_LIVE_OVERLAY = new Set(["Cricket", "Tennis", "Motorsport", "Fighting", "Golf"])

let liveScores: { rows: LiveRows; at: number; tried: number } = { rows: new Map(), at: 0, tried: 0 }
let liveLoading: Promise<void> | null = null

async function pollLiveScores(key: string): Promise<void> {
  liveBreaker.assertReady()
  countMetric("live_calls")
  const response = await fetch(`${LIVE_BASE}/livescore/all`, { headers: { "X-API-KEY": key }, cache: "no-store", signal: AbortSignal.timeout(LIVE_TIMEOUT_MS) }).catch((error: unknown) => {
    noteResult(liveBreaker, "live", null)
    throw error
  })
  noteResult(liveBreaker, "live", response.status)
  if (!response.ok) throw new Error(`Provider responded ${response.status}`)
  const { livescore } = (await response.json()) as { livescore?: RawLive[] | null }
  const rows: LiveRows = new Map()
  for (const row of livescore ?? []) if (row.idEvent) rows.set(row.idEvent, row)
  liveScores = { rows, at: Date.now(), tried: Date.now() }
}

/**
 * The fifteen minute job is far too slow for a game in progress, so this one call
 * runs at most once a minute however many people are watching. Failing leaves the
 * stored scores in place, and rows older than a few minutes are never presented as live.
 */
async function liveRows(): Promise<LiveRows> {
  const { key, limited } = apiKey()
  if (limited || process.env.API_ORIGIN) return NO_LIVE
  const now = Date.now()
  if (now - liveScores.tried >= LIVE_FRESH_MS) {
    liveScores.tried = now
    liveLoading ??= pollLiveScores(key).catch(() => undefined).finally(() => { liveLoading = null })
  }
  if (liveLoading) await liveLoading
  return Date.now() - liveScores.at < LIVE_LIMIT_MS ? liveScores.rows : NO_LIVE
}

/** The live feed's row for a game, when it says more than the stored one. */
function liveRowFor(raw: RawEvent, live: LiveRows): (RawLive & { strStatus: string }) | null {
  const row = live.get(raw.idEvent)
  const status = row?.strStatus?.trim()
  return !row || !status || status === "NS" || (raw.strSport && NO_LIVE_OVERLAY.has(raw.strSport)) ? null : { ...row, strStatus: status }
}

function withLive(raw: RawEvent, live: LiveRows): RawEvent {
  const row = liveRowFor(raw, live)
  if (!row) return raw
  const status = row.strStatus
  // The live feed names its sides, so its scores are placed by name, never by a title's order.
  const flipped = Boolean(row.strHomeTeam && row.strAwayTeam) && row.strHomeTeam === raw.strAwayTeam && row.strAwayTeam === raw.strHomeTeam
  const [home, away] = flipped ? [row.intAwayScore, row.intHomeScore] : [row.intHomeScore, row.intAwayScore]
  return {
    ...raw,
    fromLive: true,
    strStatus: status,
    intHomeScore: home ?? raw.intHomeScore,
    intAwayScore: away ?? raw.intAwayScore,
    strProgress: row.strProgress === null || row.strProgress === undefined ? null : String(row.strProgress),
  }
}

/** The stored day for every enabled sport. Spends no provider calls. */
export async function storedEvents(date: string, sport?: SportId): Promise<SportEvent[]> {
  const rules = await coverageRules()
  const sports = enabledSports().filter((item) => (!sport || item.id === sport) && sportAllowed(rules, item.id))
  const live = await liveRows()
  const days = await Promise.all(sports.map(async (item) => {
    const query = new URLSearchParams({ d: date, s: item.providerKey as string })
    const events = rowsToEvents(mergeRows(await collectedDay(item, date), (await peek<{ events: RawEvent[] | null }>(`eventsday.php?${query}`))?.events), item, live)
    return item.id === "cricket" ? withCricketData(item, date, events).catch(() => events) : events
  }))
  return days.flat().filter((event) => eventAllowed(rules, event))
}

/** How complete a stored day is, for pages that must say when it is old. Call after storedEvents. */
export function storedDayAge(date: string, sport?: SportId): { oldest: number | null; complete: boolean } {
  const times = enabledSports()
    .filter((item) => !sport || item.id === sport)
    .map((item) => savedAt.get(`eventsday.php?${new URLSearchParams({ d: date, s: item.providerKey as string })}`))
  const known = times.filter((at): at is number => at !== undefined)
  return { oldest: known.length > 0 ? Math.min(...known) : null, complete: known.length === times.length }
}

interface RawBroadcast {
  id?: string
  idEvent?: string | null
  strSport?: string | null
  strEvent?: string | null
  strChannel?: string | null
  strCountry?: string | null
  strLogo?: string | null
  strTimeStamp?: string | null
}

export interface Broadcast {
  id: string
  matchId: string | null
  eventName: string
  sportId: SportId
  channel: string
  country: string | null
  logoUrl: string | null
  startUTC: string | null
}

const tvPath = (date: string, sport: SportDefinition) => `eventstv.php?${new URLSearchParams({ d: date, s: sport.providerKey as string })}`

function toBroadcasts(rows: RawBroadcast[] | null | undefined, sport: SportDefinition): Broadcast[] {
  return (rows ?? []).flatMap((raw) => {
    if (!raw.strChannel || !raw.strEvent || (raw.strSport && raw.strSport !== sport.providerKey)) return []
    return [{
      id: raw.id ?? `${raw.idEvent}-${raw.strChannel}`,
      matchId: raw.idEvent ? `tsdb-${raw.idEvent}` : null,
      eventName: raw.strEvent,
      sportId: sport.id,
      channel: raw.strChannel,
      country: raw.strCountry || null,
      logoUrl: raw.strLogo || null,
      startUTC: toUtc(raw.strTimeStamp),
    }]
  })
}

async function storedIndex(sport: SportDefinition): Promise<CollectIndex> {
  return ((await readSnapshot(indexPath(sport)))?.data as CollectIndex | undefined) ?? (memory.get(indexPath(sport))?.data as CollectIndex | undefined) ?? {}
}

async function collectLeagues(): Promise<CollectLeague[]> {
  const competitions = await allCompetitions()
  return enabledSports()
    .filter((sport) => LEAGUE_COLLECTED.has(sport.id))
    .flatMap((sport) => competitions.filter((item) => item.sportId === sport.id && !item.name.startsWith("_") && isCovered({ idEvent: "", strLeague: item.name }, sport.id)).map((item) => ({ id: item.id, name: item.name, sportId: sport.id, providerKey: sport.providerKey as string })))
}

const collectStore = {
  readDay: async (path: string) => ((await readSnapshot(path))?.data as { events?: RawEvent[] } | undefined)?.events ?? (memory.get(path)?.data as { events?: RawEvent[] } | undefined)?.events ?? [],
  writeDay: async (path: string, rows: RawEvent[]) => {
    const now = Date.now()
    remember(path, { events: rows }, now)
    await writeSnapshot(path, { events: rows }, now)
  },
}

/** Called by the scheduled job only. Walks a share of the leagues and files their games by day. */
export async function collectLeagueEvents(tickMs: number, now: Date = new Date()): Promise<{ leagues: number; calls: number; events: number; stopped: boolean } | { skipped: string }> {
  // The public test key lists a handful of events per query, and this would only spend it.
  if (apiKey().limited) return { skipped: "feed_limited" }
  const sports = enabledSports().filter((sport) => LEAGUE_COLLECTED.has(sport.id))
  const indexes = new Map(await Promise.all(sports.map(async (sport) => [sport.id, await storedIndex(sport)] as const)))
  const chosen = chooseLeagues(await collectLeagues(), activeLeagues([...indexes.values()], now), now, tickMs)

  const rows = new Map<SportId, RawEvent[]>()
  let calls = 0
  let stopped = false
  for (const league of chosen) {
    for (const path of leaguePaths(league, now)) {
      // Nothing gets through while the breaker is open, and each try would only hold the job up.
      if (feedBreaker.status().state === "open") stopped = true
      if (stopped) break
      // A tennis tour adds a day read, so the count is checked per call, not per league.
      if (calls >= CALLS_PER_TICK - RESULT_CALLS) break
      calls += 1
      const found = await load<{ events?: RawEvent[] | null }>(path, true).catch(() => null)
      if (found && !found.stale) rows.set(league.sportId, [...(rows.get(league.sportId) ?? []), ...(found.data.events ?? [])])
    }
  }

  let events = 0
  for (const sport of sports) {
    const fresh = rows.get(sport.id)
    if (!fresh?.length) continue
    events += fresh.length
    const index = await fileRows(sport, fresh, indexes.get(sport.id) ?? {}, collectStore, now)
    remember(indexPath(sport), index, Date.now())
    await writeSnapshot(indexPath(sport), index, Date.now())
  }
  const results = stopped ? 0 : await collectResults(sports, now)
  return { leagues: chosen.length, calls: calls + results, events, stopped }
}

/** Many sessions and matches have no result text, so what just ended is asked for by event. */
async function collectResults(sports: SportDefinition[], now: Date): Promise<number> {
  let calls = 0
  for (const sport of sports.filter((item) => RESULT_SPORTS.has(item.id))) {
    // A week back, so a session the source fills days late is still collected.
    for (const offset of [0, 1, 2, 3, 4, 5, 6]) {
      const path = dayPath(sport, utcDate(new Date(now.getTime() - offset * 86_400_000)))
      const rows = await collectStore.readDay(path)
      const wanted = new Map(resultsWanted(rows, now).slice(0, Math.max(0, RESULT_CALLS - calls)).map((raw) => [raw.idEvent, raw]))
      if (wanted.size === 0) continue
      for (const raw of wanted.values()) {
        if (feedBreaker.status().state === "open") break
        calls += 1
        const found = await load<{ results?: RawResult[] | null }>(`eventresults.php?id=${raw.idEvent}`, true).catch(() => null)
        raw.resultsCheckedAt = now.getTime()
        if (found && Array.isArray(found.data.results)) raw.resultRows = found.data.results.map(({ idPlayer, strPlayer, intPosition, strDetail }) => ({ idPlayer, strPlayer, intPosition, strDetail }))
      }
      await collectStore.writeDay(path, rows.map((raw) => wanted.get(raw.idEvent) ?? raw))
    }
  }
  return calls
}

const RESULT_FRESH_MS = 15 * 60_000

/** Spent only on a page that needs it. A game still to come has nothing to ask for. */
async function eventResults(raw: RawEvent, sport: SportDefinition): Promise<RawEvent> {
  const start = Date.parse(`${raw.strTimestamp ?? ""}Z`)
  if (!RESULT_SPORTS.has(sport.id) || raw.resultRows?.length || !(start < Date.now())) return raw
  const found = await loadDetail<{ results?: RawResult[] | null }>(`eventresults.php?id=${raw.idEvent}`, RESULT_FRESH_MS).catch(() => null)
  return Array.isArray(found?.results) ? { ...raw, resultRows: found.results } : raw
}

const NEXT_DATES = 5
const STORED_DAYS_AHEAD = 7

/** Where a sport plays next, from what is already stored. Spends no provider calls. */
async function nextGameDates(sport: SportDefinition, date: string): Promise<GameDate[]> {
  const today = utcDate()
  const after = date >= today ? date : utcDate(new Date(Date.now() - 86_400_000))
  if (LEAGUE_COLLECTED.has(sport.id)) return nextDates(await storedIndex(sport), after, NEXT_DATES).filter((item) => item.date >= today)
  const days = Array.from({ length: STORED_DAYS_AHEAD }, (_, offset) => utcDate(new Date(Date.parse(`${after}T12:00:00Z`) + (offset + 1) * 86_400_000)))
  const found = await Promise.all(days.map(async (day) => ({ date: day, games: rowsToEvents((await peek<{ events: RawEvent[] | null }>(`eventsday.php?${new URLSearchParams({ d: day, s: sport.providerKey as string })}`))?.events, sport).length })))
  return found.filter((item) => item.games > 0).slice(0, NEXT_DATES)
}

/** Cricket's next dates per format. The stored index knows a game's league, and a league has one format. */
async function nextCricketDates(sport: SportDefinition, date: string): Promise<Record<string, GameDate[]>> {
  const names = new Map((await allCompetitions()).map((item) => [item.id, item.name]))
  const index = await storedIndex(sport)
  const after = date >= utcDate() ? date : utcDate(new Date(Date.now() - 86_400_000))
  return Object.fromEntries(CRICKET_KINDS.map((kind) => [kind, nextDates(index, after, NEXT_DATES, (league) => cricketFormat(names.get(league)) === kind)]))
}

/** A Test runs for days and the source files it under its first. Unfinished ones show on each day they are due. */
export function ongoingMatches(rows: RawEvent[], offset: number): RawEvent[] {
  return rows.filter((raw) => {
    const days = multiDayLength(raw.strLeague)
    return days !== null && offset < days && !raw.strResult?.trim() && !["FT", "AOT", "CANC", "POST", "ABD"].includes(raw.strStatus ?? "")
  })
}

async function runningOn(sport: SportDefinition, date: string, live: LiveRows): Promise<SportEvent[]> {
  if (sport.id !== "cricket") return []
  const days = await Promise.all([1, 2, 3, 4].map(async (offset) => ({ offset, rows: await collectedDay(sport, utcDate(new Date(Date.parse(`${date}T12:00:00Z`) - offset * 86_400_000))) })))
  return days.flatMap(({ offset, rows }) => rowsToEvents(ongoingMatches(rows, offset), sport, live).filter((event) => event.status !== "finished" && event.status !== "abandoned" && event.status !== "canceled").map((event) => (event.details?.kind === "cricket" ? { ...event, details: { ...event.details, matchDay: offset + 1 } } : event)))
}

/** The next dates a sport has games, for pages that name what comes next. */
export async function storedGameDates(sportId: SportId, date: string): Promise<GameDate[]> {
  const sport = enabledSports().find((item) => item.id === sportId)
  return sport ? nextGameDates(sport, date) : []
}

/** Called by the scheduled job only. */
export async function refreshBroadcasts(date: string, sportId: SportId): Promise<void> {
  const sport = enabledSports().find((item) => item.id === sportId)
  if (sport) await load(tvPath(date, sport), true)
}

export async function storedBroadcasts(date: string, sport?: SportId): Promise<Broadcast[]> {
  const sports = enabledSports().filter((item) => !sport || item.id === sport)
  const days = await Promise.all(sports.map(async (item) => toBroadcasts((await peek<{ tvevents: RawBroadcast[] | null }>(tvPath(date, item)))?.tvevents, item)))
  return days.flat()
}

export function enabledSports(): SportDefinition[] {
  return SPORTS.filter((sport) => sport.enabled && sport.providerKey)
}

export function utcDate(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10)
}

/** Set on Amplify. Keeping provider calls on one server is what keeps them under the rate limit. */
export async function fromBackend<T>(path: string): Promise<T | null> {
  const origin = process.env.API_ORIGIN
  if (!origin) return null
  const response = await memberFetch(`${origin}${path}`, { signal: AbortSignal.timeout(BACKEND_TIMEOUT_MS) })
  if (response.status === 404) return { event: null } as T
  if (!response.ok) throw new ApiError(503, "provider_unavailable", "Sports data is temporarily unavailable")
  return response.json() as Promise<T>
}

const whenWithheld = <T,>(result: T) => (error: unknown): T | null => (error instanceof MemberAccessRequired ? result : null)
// Carries no provider name, because this reaches the page of someone without a plan.
const withheldFeed = (fetchedAt: string) => ({ state: "withheld" as const, source: "", fetchedAt, limited: false })

/** Requests for the same day share one build, so a burst of visitors costs one pass over the feed. */
export async function getEvents(options: { date?: string; sport?: SportId; refresh?: boolean } = {}): Promise<EventFeed> {
  if (options.refresh || process.env.API_ORIGIN) {
    builtFeeds.clear()
    return buildEvents(options)
  }
  const key = `${options.date ?? utcDate()}:${options.sport ?? "all"}`
  const now = Date.now()
  const built = builtFeeds.get(key)
  if (built && now - built.at < BUILT_FEED_MS) return built.feed
  for (const [stored, entry] of builtFeeds) if (now - entry.at >= BUILT_FEED_MS) builtFeeds.delete(stored)
  const feed = buildEvents(options)
  builtFeeds.set(key, { feed, at: now })
  feed.catch(() => builtFeeds.delete(key))
  return feed
}

async function buildEvents(options: { date?: string; sport?: SportId; refresh?: boolean }): Promise<EventFeed> {
  const date = options.date ?? utcDate()
  const query = new URLSearchParams({ date, pageSize: "3000", ...(options.sport ? { sport: options.sport } : {}) })
  const rules = await coverageRules()
  const sports = enabledSports().filter((sport) => (!options.sport || sport.id === options.sport) && sportAllowed(rules, sport.id))
  const fetchedAt = new Date().toISOString()
  const base = { source: PROVIDER_NAME, fetchedAt, limited: apiKey().limited }
  // The frontend never calls the provider itself: its own retry would outlast the page timeout.
  if (process.env.API_ORIGIN && !options.refresh) {
    return (await fromBackend<EventFeed>(`/api/matches?${query}`).catch(whenWithheld({ ...withheldFeed(fetchedAt), events: [] }))) ?? { ...base, state: "unavailable", events: [] }
  }

  // One at a time: every sport at once is what trips the provider's rate limit.
  const succeeded: Awaited<ReturnType<typeof eventsForSport>>[] = []
  const deadline = Date.now() + VISITOR_BUDGET_MS
  for (const sport of sports) {
    const storedOnly = !options.refresh && Date.now() > deadline
    await eventsForSport(sport, date, options.refresh, storedOnly)
      .then((result) => {
        succeeded.push(result)
        if (options.refresh) sportStates.set(sport.id, result.stale ? "stale" : "ok")
      })
      .catch(() => {
        if (options.refresh) sportStates.set(sport.id, "unavailable")
      })
  }

  if (sports.length > 0 && succeeded.length === 0) return { ...base, state: "unavailable", events: [] }

  const seen = new Set<string>()
  const events = succeeded
    .flatMap((result) => result.events)
    .filter((event) => eventAllowed(rules, event) && !seen.has(event.id) && seen.add(event.id))
    .sort((a, b) => (a.scheduledStartUTC ?? "").localeCompare(b.scheduledStartUTC ?? ""))
  await withHockeyPeriods(events, Boolean(options.refresh))

  const complete = succeeded.length === sports.length && succeeded.every((result) => !result.stale)
  const chosen = options.sport && !options.refresh && !events.some((event) => event.status === "scheduled") ? sports.find((sport) => sport.id === options.sport) : undefined
  const cricket = options.sport === "cricket" && !options.refresh ? sports[0] : undefined
  return {
    ...base,
    state: complete ? "ok" : "stale",
    events,
    ...(chosen ? { nextDates: await nextGameDates(chosen, date).catch(() => []) } : {}),
    ...(cricket ? { nextByKind: await nextCricketDates(cricket, date).catch(() => ({})) } : {}),
  }
}

/** A rate-limited lookup can still be answered from a daily feed already in memory. */
async function lookupRaw(providerId: string): Promise<{ raw: RawEvent; at: number | null } | undefined> {
  const inMemory = (maxAgeMs: number) => {
    let newest: { raw: RawEvent; at: number } | undefined
    for (const [path, entry] of memory) {
      const at = savedAt.get(path) ?? entry.at
      if (Date.now() - at >= maxAgeMs || (newest && newest.at >= at)) continue
      const found = (entry.data as { events?: RawEvent[] | null }).events?.find((event) => event.idEvent === providerId)
      if (found) newest = { raw: found, at }
    }
    return newest
  }
  const known = inMemory(SNAPSHOT_FRESH_MS)
  if (known) return known
  const path = `lookupevent.php?id=${providerId}`
  try {
    const raw = (await fetchJson<{ events: RawEvent[] | null }>(path)).events?.[0]
    return raw ? { raw, at: savedAt.get(path) ?? null } : undefined
  } catch (error) {
    const fallback = inMemory(STALE_LIMIT_MS)
    if (fallback) return fallback
    throw error
  }
}

const MOVING_FRESH_MS = 90_000

function stillMoving({ status, scheduledStartUTC }: Pick<SportEvent, "status" | "scheduledStartUTC">): boolean {
  if (status === "scheduled") return scheduledStartUTC !== null && Date.parse(scheduledStartUTC) <= Date.now()
  return status === "live" || status === "interrupted"
}

/**
 * The live feed carries only some running games. The stored row for the rest can be most of
 * an hour old, far past what a live page accepts, so the page asks the source on the visit.
 * A failed read keeps the old row and its old time, which is when the page should warn.
 */
async function rereadMoving(found: { raw: RawEvent; at: number | null }, sport: SportDefinition, live: LiveRows): Promise<{ raw: RawEvent; at: number | null }> {
  const { raw, at } = found
  if (liveRowFor(raw, live) || (at !== null && Date.now() - at < MOVING_FRESH_MS) || !stillMoving(normalizeEvent(raw, sport.id))) return found
  const path = `lookupevent.php?id=${raw.idEvent}`
  const fresh = (await loadDetail<{ events: RawEvent[] | null }>(path, MOVING_FRESH_MS).catch(() => null))?.events?.[0]
  return fresh ? { raw: fresh, at: savedAt.get(path) ?? null } : found
}

/** Asked only in a cup's knockout rounds, since it reads the whole season. Left out if that read fails. */
async function withAggregate(event: SportEvent, raw: RawEvent): Promise<SportEvent> {
  const { id } = event.competition
  if (event.sportId !== "football" || !id || !raw.strSeason || !mayHaveLegs(raw.intRound) || !CUP_COMPETITIONS.some((cup) => cup.id === id)) return event
  if (event.score.kind !== "team" || (event.status !== "live" && event.status !== "finished")) return event
  const found = await seasonRows(id, raw.strSeason).catch(() => null)
  const aggregate = found && legAggregate({ ...raw, intHomeScore: event.score.home, intAwayScore: event.score.away }, found.rows)
  return aggregate ? { ...event, aggregate } : event
}

/** `anyCoverage` is for settlement: switching a competition off must not strand open predictions. */
export async function getEvent(id: string, options: { anyCoverage?: boolean } = {}): Promise<SportEvent | null> {
  if (process.env.API_ORIGIN) {
    const remote = await fromBackend<{ event: SportEvent | null }>(`/api/matches/${encodeURIComponent(id)}`)
    return remote?.event ?? null
  }
  if (id.startsWith(CRICKET_DATA_PREFIX)) return cricketDataById(id, options)
  const match = id.match(/^tsdb-(\d+)$/)
  if (!match) return null
  const found = await lookupRaw(match[1])
  if (!found) return null
  const sport = enabledSports().find((candidate) => candidate.providerKey === found.raw.strSport)
  if (!sport || !isCovered(found.raw, sport.id)) return null
  const live = await liveRows()
  const { raw, at } = await rereadMoving(found, sport, live)
  const updated = liveRowFor(raw, live) ? Math.max(at ?? 0, liveScores.at) : at
  const event = { ...normalizeEvent(withLive(await eventResults(raw, sport), live), sport.id), sourceUpdatedAt: updated ? new Date(updated).toISOString() : null }
  if (!options.anyCoverage && !eventAllowed(await coverageRules(), event)) return null
  if (sport.id === "cricket") {
    const stored = await storedCricketData().catch(() => null)
    const same = stored && matchFor(event, usableMatches(stored.matches, stored.at, Date.now()))
    if (stored && same) return fillFromCricketData(event, same, stored.at)
  }
  const [scored] = await withHockeyPeriods([event], false)
  return withAggregate(scored, raw)
}

async function cricketDataById(id: string, options: { anyCoverage?: boolean }): Promise<SportEvent | null> {
  const stored = await storedCricketData()
  const raw = stored?.matches.find((item) => `${CRICKET_DATA_PREFIX}${item.id}` === id)
  const match = stored && raw ? usableMatches([raw], stored.at, Date.now())[0] : undefined
  if (!stored || !match) return null
  const event = cricketDataEvent(match, stored.at)
  return options.anyCoverage || eventAllowed(await coverageRules(), event) ? event : null
}

const HOCKEY_TIMELINE_DAYS = 2
/** As far back as Scores opens. */
const HOCKEY_STORED_DAYS = 31

/**
 * A hockey game's periods live only in its timeline, one call per game. The scheduled job
 * asks for recent NHL games, which are the only ones with a timeline; a visit reads what
 * it stored. Changes the list in place, and returns it.
 */
async function withHockeyPeriods(events: SportEvent[], refresh: boolean): Promise<SportEvent[]> {
  for (const [index, event] of events.entries()) {
    if (!hockeyCardTimeline(event) || event.breakdown) continue
    const path = `lookuptimeline.php?id=${event.provider.eventId}`
    const age = Date.now() - Date.parse(event.scheduledStartUTC ?? "")
    if (!(age < HOCKEY_STORED_DAYS * 86_400_000)) continue
    const found = refresh && age < HOCKEY_TIMELINE_DAYS * 86_400_000
      ? await loadDetail<{ timeline?: RawTimeline[] | null }>(path, DETAIL_FRESH_MS.finished as number).catch(() => null)
      : ((memory.get(path)?.data ?? (await readSnapshot(path).catch(() => null))?.data) as { timeline?: RawTimeline[] | null } | undefined)
    const breakdown = hockeyPeriods(found?.timeline, event.score, event.conclusion)
    if (breakdown) events[index] = { ...event, breakdown }
  }
  return events
}

const DETAIL_FRESH_MS: Partial<Record<SportEvent["status"], number>> = { live: 90_000, finished: 6 * 3_600_000 }
const DETAIL_DEFAULT_FRESH_MS = 15 * 60_000

/**
 * Asked for by one game's page, so unlike the daily feeds it refreshes on the visit
 * itself. The last stored answer stands in if the provider cannot be reached.
 */
async function loadDetail<T>(path: string, freshMs: number, onFetch?: () => void): Promise<T> {
  const now = Date.now()
  const cached = memory.get(path)
  if (cached && now - cached.at < freshMs) return cached.data as T
  const snapshot = await readSnapshot(path)
  if (snapshot && now - snapshot.at < freshMs) return snapshot.data as T
  try {
    onFetch?.()
    const data = await request<T>(path)
    remember(path, data, now)
    await writeSnapshot(path, data, now)
    return data
  } catch (error) {
    if (cached) return cached.data as T
    if (snapshot) return snapshot.data as T
    throw error
  }
}

/** Empty, not an error, for a game the provider has no detail on. onFetch fires when stored data will not do. */
export async function getMatchDetail(event: SportEvent, onFetch?: () => void): Promise<MatchDetail> {
  const id = event.provider.eventId
  const freshMs = DETAIL_FRESH_MS[event.status] ?? DETAIL_DEFAULT_FRESH_MS
  const [timeline, stats, lineups] = await Promise.allSettled([
    loadDetail<{ timeline?: RawTimeline[] | null }>(`lookuptimeline.php?id=${id}`, freshMs, onFetch),
    loadDetail<{ eventstats?: RawStat[] | null }>(`lookupeventstats.php?id=${id}`, freshMs, onFetch),
    loadDetail<{ lineup?: RawLineup[] | null }>(`lookuplineup.php?id=${id}`, freshMs, onFetch),
  ])
  const value = <T,>(result: PromiseSettledResult<T>): T | null => (result.status === "fulfilled" ? result.value : null)
  // A game still running has periods to come, which a count of its goals would show as nil.
  const periods = event.sportId === "ice-hockey" ? (event.status === "finished" ? hockeyPeriods(value(timeline)?.timeline, event.score, event.conclusion) : null) : event.sportId === "football" && event.status === "finished" ? footballHalves(value(timeline)?.timeline, event.score, event.conclusion) : null
  const detail = {
    timeline: normalizeTimeline(value(timeline)?.timeline, event.sportId),
    stats: normalizeStats(value(stats)?.eventstats, event.sportId),
    lineups: normalizeLineups(value(lineups)?.lineup, event.sportId),
    ...(periods ? { breakdown: periods } : {}),
    ...(event.sportId === "ice-hockey" && hockeyTimelineShort(value(timeline)?.timeline, event.score, event.conclusion) ? { timelinePartial: true } : {}),
    fetchedAt: new Date().toISOString(),
  }
  const hasData = detail.timeline.length > 0 || detail.stats.length > 0 || detail.lineups.home.length > 0 || detail.lineups.away.length > 0
  const failed = [timeline, stats, lineups].every((result) => result.status === "rejected")
  return { ...detail, state: hasData ? "ok" : failed ? "unavailable" : "empty" }
}

interface RawTeam {
  idTeam: string
  strTeam: string
  strSport?: string | null
  idLeague?: string | null
  strLeague?: string | null
}

export interface TeamFixtures {
  team: { id: string; name: string; sportId: SportId; league?: { id: string; name: string } | null } | null
  upcoming: SportEvent[]
  recent: SportEvent[]
  feed: Omit<EventFeed, "events">
}

// National sides carry their sport in the name: "India Cricket", "India Rugby".
const SPORT_SUFFIX: Partial<Record<SportId, string>> = { cricket: "Cricket", rugby: "Rugby", volleyball: "Volleyball", "ice-hockey": "Ice Hockey", basketball: "Basketball" }
const plainTeamName = (name: string, sport: SportId | undefined) => {
  const suffix = sport ? SPORT_SUFFIX[sport] : undefined
  return (suffix ? name.replace(new RegExp(`\\s+${suffix}(?=\\s+Women$|$)`, "i"), "") : name).toLowerCase().trim()
}

/** A chosen sport is a rule: "India" in cricket never answers with India's football team. */
export function chooseTeam(teams: RawTeam[], name: string, sport?: SportId) {
  const wanted = plainTeamName(name, sport)
  const candidates = teams.flatMap((team) => {
    const definition = enabledSports().find((item) => item.providerKey === team.strSport)
    if (!definition || (sport && definition.id !== sport)) return []
    const league = team.idLeague && team.strLeague ? { id: team.idLeague, name: team.strLeague } : null
    return plainTeamName(team.strTeam, sport) === wanted ? [{ id: team.idTeam, name: team.strTeam, sportId: definition.id, league }] : []
  })
  return candidates[0] ?? null
}

/** Listed exactly first, because a shared name can push a side off the first page of results. */
async function findTeam(name: string, sport?: SportId) {
  const found = await fetchJson<{ teams: RawTeam[] | null }>(`searchteams.php?${new URLSearchParams({ t: name })}`)
  const team = chooseTeam(found.teams ?? [], name, sport)
  const suffix = sport ? SPORT_SUFFIX[sport] : undefined
  if (team || !suffix) return team
  const named = await fetchJson<{ teams: RawTeam[] | null }>(`searchteams.php?${new URLSearchParams({ t: `${name} ${suffix}` })}`)
  return chooseTeam(named.teams ?? [], name, sport)
}

const MAX_SEARCH_RESULTS = 10

/** Team names matching what a member has typed, for sports this site covers. */
export async function searchTeams(text: string, sport?: SportId): Promise<{ name: string; sportId: SportId }[]> {
  if (sport && INDIVIDUAL_SPORTS.has(sport)) return (await searchEntrants(text, sport)).map((name) => ({ name, sportId: sport }))
  const suffix = sport ? SPORT_SUFFIX[sport] : undefined
  const asked = [text, ...(suffix && !text.toLowerCase().includes(suffix.toLowerCase()) ? [`${text} ${suffix}`] : [])]
  const lists = await Promise.all(asked.map((term) => fetchJson<{ teams: RawTeam[] | null }>(`searchteams.php?${new URLSearchParams({ t: term })}`).catch(() => ({ teams: null }))))
  const seen = new Set<string>()
  return lists.flatMap((found) => found.teams ?? []).flatMap((team) => {
    const definition = enabledSports().find((item) => item.providerKey === team.strSport)
    return definition && (!sport || definition.id === sport) && !seen.has(team.idTeam) && seen.add(team.idTeam) ? [{ name: team.strTeam, sportId: definition.id }] : []
  }).slice(0, MAX_SEARCH_RESULTS)
}

const ENTRANT_FRESH_MS = 15 * 60_000
const entrantEvents = new Map<SportId, { events: Promise<SportEvent[]>; at: number }>()

/** Tennis, combat and racing have no team record, so a member's games come from the stored days. */
export async function storedSportEvents(sport: SportId): Promise<SportEvent[]> {
  const known = entrantEvents.get(sport)
  if (known && Date.now() - known.at < ENTRANT_FRESH_MS) return known.events
  const today = Date.now()
  const days = Array.from({ length: WINDOW_PAST_DAYS + 15 }, (_, index) => utcDate(new Date(today + (14 - index) * 86_400_000)))
  const events = Promise.all(days.map((day) => storedEvents(day, sport))).then((lists) => lists.flat())
  entrantEvents.set(sport, { events, at: Date.now() })
  events.catch(() => entrantEvents.delete(sport))
  return events
}

async function searchEntrants(text: string, sport: SportId): Promise<string[]> {
  const needle = text.toLowerCase()
  const names = new Set<string>()
  for (const event of await storedSportEvents(sport)) for (const name of entrantsOf(event)) if (name.toLowerCase().includes(needle)) names.add(name)
  return [...names].sort((a, b) => a.localeCompare(b)).slice(0, MAX_SEARCH_RESULTS)
}

const sportOfKey = (key: string | null | undefined): SportId | undefined => enabledSports().find((item) => item.providerKey === key)?.id
const PLAYER_FRESH_MS = 24 * 3_600_000

/** Null for an unknown player or one in a sport this site does not cover. A failed lookup throws. */
export async function getPlayer(id: string): Promise<PlayerProfile | null> {
  const raw = await rawPlayer(id)
  return raw ? normalizePlayer(raw, sportOfKey) : null
}

async function rawPlayer(id: string): Promise<RawPlayer | null> {
  if (!isPlayerId(id)) return null
  const found = await loadDetail<{ players?: RawPlayer[] | null }>(`lookupplayer.php?id=${id}`, PLAYER_FRESH_MS)
  return found.players?.[0] ?? null
}

/** Only the comparison routes call this: what comes back here is gated by plan there. */
export async function getPlayerForComparison(id: string): Promise<{ profile: PlayerProfile; advanced: PlayerAdvanced } | null> {
  const raw = await rawPlayer(id)
  const profile = raw && normalizePlayer(raw, sportOfKey)
  return raw && profile ? { profile, advanced: advancedPlayer(raw) } : null
}

/** The provider stamps these with no update time, so the time is when it was last read. */
export async function getPlayerMoves(id: string): Promise<{ moves: PlayerMove[]; checkedAt: string }> {
  const raw = await rawPlayer(id)
  if (!raw) return { moves: [], checkedAt: new Date().toISOString() }
  const path = `lookupformerteams.php?id=${id}`
  const found = await loadDetail<{ formerteams?: RawFormerTeam[] | null }>(path, PLAYER_FRESH_MS)
  return { moves: normalizeMoves(found.formerteams, raw), checkedAt: new Date(savedAt.get(path) ?? Date.now()).toISOString() }
}

export async function searchPlayers(text: string): Promise<PlayerProfile[]> {
  const found = await fetchJson<{ player?: RawPlayer[] | null }>(`searchplayers.php?${new URLSearchParams({ p: text })}`)
  return (found.player ?? []).flatMap((raw) => normalizePlayer(raw, sportOfKey) ?? []).slice(0, MAX_SEARCH_RESULTS)
}

interface RawLeague {
  idLeague?: string | null
  strLeague?: string | null
  strSport?: string | null
  strLeagueAlternate?: string | null
}

export interface CompetitionEntry {
  id: string
  name: string
  alternate: string | null
  sportId: SportId
}

/** The whole list of competitions in covered sports. It barely changes, so it is read once a day. */
export async function allCompetitions(): Promise<CompetitionEntry[]> {
  const found = await loadDetail<{ leagues?: RawLeague[] | null }>("all_leagues.php", PLAYER_FRESH_MS)
  return (found.leagues ?? []).flatMap((raw) => {
    const sportId = sportOfKey(raw.strSport)
    return sportId && raw.idLeague && raw.strLeague ? [{ id: raw.idLeague, name: raw.strLeague, alternate: raw.strLeagueAlternate || null, sportId }] : []
  })
}

/** A name the provider does not know gives team: null, which is not the same as a failed lookup. */
export async function getTeamFixtures(name: string, sport?: SportId): Promise<TeamFixtures> {
  const base = { source: PROVIDER_NAME, fetchedAt: new Date().toISOString(), limited: apiKey().limited }
  const empty = { upcoming: [], recent: [] }
  if (process.env.API_ORIGIN) {
    const query = new URLSearchParams({ name, ...(sport ? { sport } : {}) })
    return (await fromBackend<TeamFixtures>(`/api/teams?${query}`).catch(whenWithheld({ team: null, ...empty, feed: withheldFeed(base.fetchedAt) }))) ?? { team: null, ...empty, feed: { ...base, limited: false, state: "unavailable" } }
  }

  let team: TeamFixtures["team"]
  try {
    team = await findTeam(name, sport)
  } catch {
    return { team: null, ...empty, feed: { ...base, state: "unavailable" } }
  }
  if (!team) return { team: null, ...empty, feed: { ...base, state: "ok" } }

  const { id, sportId } = team
  const [next, last] = await Promise.allSettled([
    // The second version lists the same games, so one failed call does not empty "Upcoming".
    fetchJson<{ events: RawEvent[] | null }>(`eventsnext.php?id=${id}`).catch(() =>
      fetchJson<{ schedule?: RawEvent[] | null }>(`${V2_PATH}schedule/next/team/${id}`).then(({ schedule }) => ({ events: schedule ?? null })),
    ),
    // Ten games where the first version's list stops at five.
    fetchJson<{ schedule?: RawEvent[] | null }>(`${V2_PATH}schedule/previous/team/${id}`).then(({ schedule }) => ({ results: schedule })),
  ])
  const failures = [next, last].filter((result) => result.status === "rejected").length
  const events = (rows: RawEvent[] | null | undefined) => (rows ?? []).filter((raw) => isCovered(raw, sportId)).map((raw) => normalizeEvent(raw, sportId))
  return {
    team,
    upcoming: next.status === "fulfilled" ? events(next.value.events) : [],
    recent: last.status === "fulfilled" ? events(last.value.results) : [],
    feed: { ...base, state: failures === 2 ? "unavailable" : failures === 1 ? "stale" : "ok" },
  }
}

export interface StandingRow {
  rank: number | null
  team: string
  played: number | null
  won: number | null
  drawn: number | null
  lost: number | null
  scoredFor: number | null
  scoredAgainst: number | null
  difference: number | null
  points: number | null
  form: string | null
  /** The provider's own words for what this place leads to, such as a qualification or relegation. */
  zone: string | null
  /** Calculated tables only. From 0 to 1, with a draw counting as half a win. */
  winPercent?: number
  /** Calculated tables only, when the games state how they ended. */
  overtimeLosses?: number
}

export interface Standings {
  state: "ok" | "empty" | "unavailable" | "withheld"
  league: string | null
  season: string | null
  rows: StandingRow[]
  source: string
  fetchedAt: string
  /** The provider's own update time for the table, when it supplies one. */
  sourceUpdatedAt: string | null
  limited: boolean
  /** Set when this table was worked out from results, because the league has no table of its own. */
  calculated?: { games: number; latestGame: string; unit: CalculatedUnit; stale: boolean }
}

type RawStanding = Record<string, string | number | null | undefined>

/** Null, not zero, for a missing value. Goal difference can be negative. */
function count(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

export function normalizeStandings(table: RawStanding[]): Pick<Standings, "league" | "season" | "rows" | "sourceUpdatedAt"> {
  const first = table[0]
  const text = (value: string | number | null | undefined) => (value === null || value === undefined || value === "" ? null : String(value))
  const updated = table.map((row) => toUtc(text(row.dateUpdated))).filter((value): value is string => Boolean(value)).sort().at(-1)
  return {
    league: text(first?.strLeague),
    season: text(first?.strSeason),
    sourceUpdatedAt: updated ?? null,
    rows: table.map((row) => ({
      rank: count(row.intRank),
      team: text(row.strTeam) ?? "TBD",
      played: count(row.intPlayed),
      won: count(row.intWin),
      drawn: count(row.intDraw),
      lost: count(row.intLoss),
      scoredFor: count(row.intGoalsFor),
      scoredAgainst: count(row.intGoalsAgainst),
      difference: count(row.intGoalDifference),
      points: count(row.intPoints),
      form: text(row.strForm),
      zone: text(row.strDescription)?.trim() || null,
    })),
  }
}

/**
 * The field for a race, which lists nobody until it is over: the competition's most
 * recent classified session, in name order because finishing order is that session's result.
 * Only API routes call this, and those run on the backend.
 */
export async function getRecentEntrants(leagueId: string, sportId: SportId): Promise<string[]> {
  const sport = enabledSports().find((candidate) => candidate.id === sportId)
  if (!sport) return []
  const { events } = await fetchJson<{ events: RawEvent[] | null }>(`eventspastleague.php?${new URLSearchParams({ id: leagueId })}`)
  const classified = rowsToEvents(events, sport)
    .filter((event) => event.score.kind === "classification")
    .sort((a, b) => (b.scheduledStartUTC ?? "").localeCompare(a.scheduledStartUTC ?? ""))[0]
  return classified?.score.kind === "classification" ? classified.score.entries.map((entry) => entry.name).sort((a, b) => a.localeCompare(b)) : []
}

export async function getStandings(leagueId: string): Promise<Standings> {
  const base = { source: PROVIDER_NAME, fetchedAt: new Date().toISOString(), limited: apiKey().limited }
  const none = { league: null, season: null, rows: [], sourceUpdatedAt: null }
  if (process.env.API_ORIGIN) {
    return (await fromBackend<Standings>(`/api/standings/${encodeURIComponent(leagueId)}`).catch(whenWithheld({ ...withheldFeed(base.fetchedAt), ...none }))) ?? { ...base, ...none, limited: false, state: "unavailable" }
  }
  const path = calculatedPath(leagueId)
  const stored = await storedCalculation(path)
  // Today's answer already says the provider has no table, so no call is needed to hear it again.
  if (stored && Date.now() - stored.at < CALCULATED_FRESH_MS) return calculatedStandings(base, stored)
  try {
    const data = await fetchJson<{ table: RawStanding[] | null }>(`lookuptable.php?${new URLSearchParams({ l: leagueId })}`)
    if (data.table?.length) return { ...base, ...normalizeStandings(data.table), state: "ok" }
    const calculation = await calculateStandings(leagueId)
    if (!calculation) return { ...base, ...none, state: "empty" }
    const at = Date.now()
    remember(path, calculation, at)
    await writeSnapshot(path, calculation, at)
    return calculatedStandings(base, { data: calculation, at })
  } catch {
    return stored ? calculatedStandings(base, stored, true) : { ...base, ...none, state: "unavailable" }
  }
}

/** The worked out table, or why there is none, so a league without one costs no more calls that day. */
interface Calculation {
  league: string
  season: string | null
  table: CalculatedTable | null
}

const CALCULATED_FRESH_MS = 24 * 3_600_000
const calculatedPath = (leagueId: string) => `calculated/standings?${new URLSearchParams({ l: leagueId })}`

async function storedCalculation(path: string): Promise<{ data: Calculation; at: number } | null> {
  const cached = memory.get(path)
  if (cached) return { data: cached.data as Calculation, at: cached.at }
  const snapshot = await readSnapshot(path)
  if (!snapshot) return null
  remember(path, snapshot.data, snapshot.at)
  return { data: snapshot.data as Calculation, at: snapshot.at }
}

function calculatedStandings(base: Pick<Standings, "source" | "fetchedAt" | "limited">, { data, at }: { data: Calculation; at: number }, stale = false): Standings {
  const { league, season, table } = data
  const when = new Date(at).toISOString()
  if (!table) return { ...base, league, season, rows: [], sourceUpdatedAt: null, state: "empty" }
  const { rows, games, latestGame, unit } = table
  return { ...base, fetchedAt: when, league, season, rows, sourceUpdatedAt: when, state: "ok", calculated: { games, latestGame, unit, stale } }
}

/**
 * Null for a sport with no calculation. The season is read straight from the provider and
 * only the result is stored, because a whole season can pass the 1 MB a document can hold.
 */
async function calculateStandings(leagueId: string): Promise<Calculation | null> {
  const info = await leagueInfo(leagueId)
  const sport = enabledSports().find((item) => item.providerKey === info?.strSport)
  const league = info?.strLeague
  if (!sport || !league || !calculatesTable(sport.id)) return null
  const rules = await coverageRules()
  const allowed = eventAllowed(rules, { sportId: sport.id, competition: { id: leagueId, name: league, country: null } })
  if (!allowed || !canHaveTable(sport.id, league)) return { league, season: null, table: null }
  const seasons = (await latestSeason(leagueId, info?.strCurrentSeason ?? "")).filter(Boolean)
  for (const season of seasons) {
    const found = await request<{ events?: RawEvent[] | null }>(`eventsseason.php?${new URLSearchParams({ id: leagueId, s: season })}`)
    const table = calculateTable(found.events ?? [], sport.id, leagueId, league)
    if (table) return { league, season, table }
  }
  return { league, season: seasons[0] ?? null, table: null }
}

const SEASON_FRESH_MS = 3_600_000

interface RawLeagueInfo {
  strLeague?: string | null
  strSport?: string | null
  strCurrentSeason?: string | null
}

async function leagueInfo(leagueId: string): Promise<RawLeagueInfo | null> {
  const found = await loadDetail<{ leagues?: RawLeagueInfo[] | null }>(`lookupleague.php?id=${leagueId}`, PLAYER_FRESH_MS)
  return found.leagues?.[0] ?? null
}

/** Stale when the provider could not be reached and an older reading stood in. */
async function seasonRows(leagueId: string, season: string): Promise<{ rows: RawEvent[]; stale: boolean }> {
  const path = `eventsseason.php?${new URLSearchParams({ id: leagueId, s: season })}`
  const found = await loadDetail<{ events?: RawEvent[] | null }>(path, SEASON_FRESH_MS)
  return { rows: found.events ?? [], stale: Date.now() - (savedAt.get(path) ?? Date.now()) >= SEASON_FRESH_MS }
}

const seasonView = <T,>(state: SeasonView<T>["state"]): SeasonView<T> => ({ state, competition: null, season: null, items: [], fetchedAt: new Date().toISOString() })

export interface LeagueView {
  state: "ok" | "stale" | "empty" | "unavailable" | "withheld"
  competition: string | null
  sportId: SportId | null
  upcoming: SportEvent[]
  recent: SportEvent[]
  fetchedAt: string
}

const leagueView = (state: LeagueView["state"]): LeagueView => ({ state, competition: null, sportId: null, upcoming: [], recent: [], fetchedAt: new Date().toISOString() })

/** One competition's next and latest games, for sports whose day feed cannot be trusted to hold them. */
export async function getLeagueEvents(leagueId: string): Promise<LeagueView> {
  if (process.env.API_ORIGIN) {
    return (await fromBackend<LeagueView>(`/api/leagues/${encodeURIComponent(leagueId)}`).catch(whenWithheld(leagueView("withheld")))) ?? leagueView("unavailable")
  }
  try {
    const league = await leagueInfo(leagueId)
    const sport = enabledSports().find((item) => item.providerKey === league?.strSport)
    const competition = league?.strLeague
    if (!sport || !competition || !LEAGUE_COLLECTED.has(sport.id) || !isCovered({ idEvent: "", strLeague: competition }, sport.id)) return leagueView("empty")
    const rules = await coverageRules()
    if (!eventAllowed(rules, { sportId: sport.id, competition: { id: leagueId, name: competition, country: null } })) return leagueView("empty")
    const [next, past] = await Promise.allSettled([load<{ events: RawEvent[] | null }>(`eventsnextleague.php?id=${leagueId}`), load<{ events: RawEvent[] | null }>(`eventspastleague.php?id=${leagueId}`)])
    const read = (result: typeof next) => (result.status === "fulfilled" ? rowsToEvents(result.value.data.events, sport) : [])
    const failed = [next, past].some((result) => result.status === "rejected" || result.value.stale)
    const upcoming = read(next).sort((a, b) => (a.scheduledStartUTC ?? "").localeCompare(b.scheduledStartUTC ?? ""))
    const recent = read(past).sort((a, b) => (b.scheduledStartUTC ?? "").localeCompare(a.scheduledStartUTC ?? ""))
    const state = upcoming.length + recent.length === 0 ? (next.status === "rejected" && past.status === "rejected" ? "unavailable" : "empty") : failed ? "stale" : "ok"
    return { ...leagueView(state), competition, sportId: sport.id, upcoming, recent }
  } catch {
    return leagueView("unavailable")
  }
}

export type RaceSchedule = SeasonView<RaceWeekend>

/**
 * Many series keep an old current season on file while the newest one is already listed.
 * A season not yet played holds no results, so the one before it is tried last.
 */
async function latestSeason(leagueId: string, current: string): Promise<string[]> {
  const found = await loadDetail<{ seasons?: { strSeason?: string | null }[] | null }>(`search_all_seasons.php?id=${leagueId}`, PLAYER_FRESH_MS).catch(() => null)
  const listed = (found?.seasons ?? []).flatMap((item) => (item.strSeason ? [item.strSeason] : []))
  const newest = listed.at(-1)
  const first = newest && newest > current ? newest : current
  const before = listed.filter((season) => season < first).at(-1)
  return [...new Set([first, current, ...(before ? [before] : [])])]
}

/**
 * The season whose next session comes first. The feed names next year's season current
 * before this year's last races are run, so the newest season alone would skip them.
 * With nothing ahead in any season, the newest one.
 */
export function seasonInPlay<T extends { name: string; items: RaceWeekend[] }>(seasons: T[], now: number = Date.now()): T | null {
  const nextOf = (season: T) => Math.min(...season.items.flatMap((weekend) => weekend.sessions.map((session) => Date.parse(session.startUTC ?? "")).filter((at) => Number.isFinite(at) && at >= now - 86_400_000)))
  const ahead = seasons.filter((season) => Number.isFinite(nextOf(season))).sort((a, b) => nextOf(a) - nextOf(b))
  return ahead[0] ?? seasons[0] ?? null
}

/** A series' sessions by race weekend. Results are not part of this view. */
export async function getRaceSchedule(leagueId: string): Promise<RaceSchedule> {
  if (process.env.API_ORIGIN) {
    return (await fromBackend<RaceSchedule>(`/api/motorsport/${encodeURIComponent(leagueId)}`).catch(whenWithheld(seasonView<RaceWeekend>("withheld")))) ?? seasonView("unavailable")
  }
  if (!RACE_SERIES.some((series) => series.id === leagueId)) return seasonView("empty")
  try {
    const league = await leagueInfo(leagueId)
    const season = league?.strCurrentSeason
    const competition = league?.strLeague
    const rules = await coverageRules()
    if (league?.strSport !== "Motorsport" || !season || !competition || !eventAllowed(rules, { sportId: "motorsport", competition: { id: leagueId, name: competition, country: null } })) return seasonView("empty")
    const found: { name: string; stale: boolean; items: RaceWeekend[] }[] = []
    for (const name of await latestSeason(leagueId, season)) {
      const { rows, stale } = await seasonRows(leagueId, name)
      const items = raceWeekends(rows)
      if (items.length > 0) found.push({ name, stale, items })
    }
    const pick = seasonInPlay(found)
    return pick ? { ...seasonView<RaceWeekend>(pick.stale ? "stale" : "ok"), competition, season: pick.name, items: pick.items } : seasonView("empty")
  } catch {
    return seasonView("unavailable")
  }
}

export type CupRounds = SeasonView<KnockoutRound<SportEvent>>

/**
 * A cup's knockout rounds. A new season has none until the league phase ends, so the
 * season before stands in, under its own name. Rounds only show when the feed holds them whole.
 */
export async function getCupRounds(leagueId: string): Promise<CupRounds> {
  if (process.env.API_ORIGIN) {
    return (await fromBackend<CupRounds>(`/api/cups/${encodeURIComponent(leagueId)}`).catch(whenWithheld(seasonView<KnockoutRound<SportEvent>>("withheld")))) ?? seasonView("unavailable")
  }
  const football = enabledSports().find((sport) => sport.id === "football")
  if (!football || !CUP_COMPETITIONS.some((cup) => cup.id === leagueId)) return seasonView("empty")
  try {
    const league = await leagueInfo(leagueId)
    const current = league?.strCurrentSeason
    const competition = league?.strLeague
    const rules = await coverageRules()
    if (league?.strSport !== football.providerKey || !current || !competition || !eventAllowed(rules, { sportId: "football", competition: { id: leagueId, name: competition, country: null } })) return seasonView("empty")
    for (const season of [current, previousSeason(current)]) {
      if (!season) continue
      const { rows, stale } = await seasonRows(leagueId, season)
      const rounds = knockoutRounds(rows)
      if (!rounds) continue
      const items = rounds.map(({ key, games }) => ({
        key,
        games: rowsToEvents(games, football).map((event) => {
          const aggregate = legAggregate(games.find((raw) => raw.idEvent === event.provider.eventId) as RawEvent, rows)
          return aggregate ? { ...event, aggregate } : event
        }),
      }))
      return { ...seasonView<KnockoutRound<SportEvent>>(stale ? "stale" : "ok"), competition, season, items }
    }
    return seasonView("empty")
  } catch {
    return seasonView("unavailable")
  }
}
