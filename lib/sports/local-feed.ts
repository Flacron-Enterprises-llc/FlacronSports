// A member's own day, built from the UTC days it overlaps, and the slim copy of it that
// client components receive. Server only: it reads the provider through the service.

import { localDate, onLocalDay, utcDatesFor } from "@/lib/local-day"
import { isFollowed, type Following } from "@/lib/sports/following"
import { trendingCompetitions, type TrendingCompetition } from "@/lib/sports/home-feed"
import { byImportance, interleave } from "@/lib/sports/priority"
import { fromBackend, getEvents } from "@/lib/sports/service"
import type { EventFeed, SportEvent, SportId } from "@/lib/sports/types"

/** Every game that starts on `date` in `zone`, once each, in start order. */
export async function localDayFeed(options: { date?: string; zone: string; sport?: SportId; now?: Date }): Promise<EventFeed> {
  const date = options.date ?? localDate(options.now ?? new Date(), options.zone)
  const days = utcDatesFor(date, options.zone)
  const feeds = await Promise.all(days.map(async (day) => ({ day, feed: await getEvents({ date: day, sport: options.sport }) })))
  const withheld = feeds.find((item) => item.feed.state === "withheld")
  if (withheld) return withheld.feed
  const own = feeds.find((item) => item.day === date)?.feed ?? feeds[0].feed
  const worst = feeds.find((item) => item.feed.state === "unavailable") ?? feeds.find((item) => item.feed.state === "stale")
  const seen = new Set<string>()
  return {
    ...own,
    state: worst?.feed.state ?? own.state,
    events: feeds
      .flatMap(({ day, feed }) => feed.events.filter((event) => onLocalDay(event, date, options.zone, day)))
      .filter((event) => !seen.has(event.id) && seen.add(event.id))
      .sort((a, b) => (a.scheduledStartUTC ?? "").localeCompare(b.scheduledStartUTC ?? "")),
  }
}

const NO_COVERAGE: SportEvent["coverageFlags"] = { liveScores: false, statistics: false, video: false }

/** What an event card needs: no venue, provider ids or video links. Details stay, cards read them. */
export function cardEvent(event: SportEvent): SportEvent {
  const { venue: _venue, videoUrl: _video, thumbnailUrl: _thumb, ...rest } = event
  return { ...rest, venue: null, provider: { name: "", eventId: "" }, coverageFlags: NO_COVERAGE }
}

export interface DayTotals {
  fixtures: number
  live: number
  trending: TrendingCompetition[]
}

/** Enough of each section that following a team on the page still leaves six to show. */
const PER_SECTION = 24

/**
 * A whole day is over a thousand games, and sending all of them made the dashboard page about
 * 1.5 MB. The member's own games, plus the leading games of each section, are all it draws;
 * the day's counts and trending list are worked out here from the full day.
 */
export function dashboardFeed(feed: EventFeed, following: Following | null): { feed: EventFeed; totals: DayTotals } {
  const totals: DayTotals = {
    fixtures: feed.events.length,
    live: feed.events.filter((event) => event.status === "live").length,
    trending: trendingCompetitions(feed.events),
  }
  // Without the member's follows the client must see the whole day to find them.
  if (!following) return { feed: { ...feed, events: feed.events.map(cardEvent) }, totals }
  const mine = feed.events.filter((event) => isFollowed(following, event))
  const ranked = interleave(feed.events.filter((event) => !mine.includes(event)).sort(byImportance), (event) => event.sportId)
  const lead = (["live", "scheduled", "finished"] as const).flatMap((status) => ranked.filter((event) => event.status === status).slice(0, PER_SECTION))
  const keep = new Set([...mine, ...lead].map((event) => event.id))
  return { feed: { ...feed, events: feed.events.filter((event) => keep.has(event.id)).map(cardEvent) }, totals }
}

/** The member's follows, read from the backend as the member. Null when that is not possible. */
export async function memberFollowing(): Promise<Following | null> {
  return followingOf(await fromBackend<unknown>("/api/me/preferences").catch(() => null))
}

/** The preferences route answers with the preferences object itself. Anything else is unusable. */
export function followingOf(answer: unknown): Following | null {
  const prefs = answer as Partial<Following> | null
  if (!prefs || !Array.isArray(prefs.favorites) || !Array.isArray(prefs.leagues) || !Array.isArray(prefs.players)) return null
  return { favorites: prefs.favorites, leagues: prefs.leagues, players: prefs.players }
}
