import { describe, expect, it, vi } from "vitest"

vi.mock("@/lib/firebase-admin", () => ({ getAdminAuth: () => null, getAdminDb: () => null }))

import { cardEvent, dashboardFeed, followingOf } from "@/lib/sports/local-feed"
import type { EventFeed, SportEvent } from "@/lib/sports/types"

const game = (id: number, status: SportEvent["status"], home = `Home ${id}`): SportEvent => ({
  id: `tsdb-${id}`, sportId: "football", eventType: "match", participantType: "team",
  participants: [{ id: `h${id}`, name: home, role: "home", badgeUrl: null }, { id: `a${id}`, name: `Away ${id}`, role: "away", badgeUrl: null }],
  competition: { id: "1", name: "Some League", country: null }, scheduledStartUTC: "2026-11-28T15:00:00Z", status, providerStatus: null,
  score: { kind: "none" }, venue: "Stadium", videoUrl: "https://youtu.be/abcdefghijk", provider: { name: "TheSportsDB", eventId: String(id) },
  sourceUpdatedAt: null, coverageFlags: { liveScores: true, statistics: true, video: true },
})

const feed = (events: SportEvent[]): EventFeed => ({ state: "ok", events, source: "", fetchedAt: "2026-11-28T15:00:00Z", limited: false })

describe("the member's follows from the preferences route", () => {
  it("reads the preferences object the route returns", () => {
    expect(followingOf({ favorites: ["Arsenal"], leagues: [], players: [], timeZone: "UTC" })).toEqual({ favorites: ["Arsenal"], leagues: [], players: [] })
  })
  it("refuses anything without the three lists", () => {
    expect(followingOf(null)).toBeNull()
    expect(followingOf({ preferences: { favorites: [] } })).toBeNull()
  })
})

describe("the dashboard's share of the day", () => {
  const day = feed([...Array.from({ length: 90 }, (_, index) => game(index, index % 3 === 0 ? "live" : index % 3 === 1 ? "scheduled" : "finished")), game(999, "finished", "Arsenal")])

  it("keeps the member's games and the leading ones of each section, with the full day's counts", () => {
    const { feed: slim, totals } = dashboardFeed(day, { favorites: ["Arsenal"], leagues: [], players: [] })
    expect(totals).toMatchObject({ fixtures: 91, live: 30 })
    expect(slim.events.some((event) => event.id === "tsdb-999")).toBe(true)
    expect(slim.events.length).toBeLessThan(day.events.length)
    expect(slim.events.length).toBe(1 + 24 * 3)
  })

  it("sends the whole day when follows are unknown", () => {
    expect(dashboardFeed(day, null).feed.events).toHaveLength(91)
  })

  it("strips what cards never draw", () => {
    const card = cardEvent(game(1, "live"))
    expect(card).toMatchObject({ venue: null, provider: { name: "", eventId: "" } })
    expect(card.videoUrl).toBeUndefined()
  })
})
