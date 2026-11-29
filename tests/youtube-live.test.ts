import { describe, expect, it } from "vitest"
import { channelsForRun, decide, matchStream, namesSide, playsIn, readVideo, showable, sweep, type ChannelInfo, type LiveStreamRecord, type VideoItem } from "@/lib/video/youtube-live"
import type { SportEvent } from "@/lib/sports/types"

const KEY = "test-youtube-key-000"
const NOW = new Date("2026-11-28T19:00:00Z")

const game = (id: string, home: string, away: string, start: string, sportId: SportEvent["sportId"] = "football"): SportEvent => ({
  id, sportId, eventType: "match", participantType: "team",
  participants: [{ id: "1", name: home, role: "home", badgeUrl: null }, { id: "2", name: away, role: "away", badgeUrl: null }],
  competition: { id: "1", name: "League", country: null }, scheduledStartUTC: start, status: "scheduled", providerStatus: "NS",
  score: { kind: "none" }, venue: null, provider: { name: "", eventId: "" }, sourceUpdatedAt: null, coverageFlags: { liveScores: false, statistics: false, video: false },
})

const base = (overrides: Partial<LiveStreamRecord> = {}): Omit<LiveStreamRecord, "matchId" | "decision" | "note"> => ({
  videoId: "abcdefghijk", handle: "cplsoccer", channelTitle: "CPL", title: "Forge FC vs Cavalry FC | LIVE", state: "live",
  scheduledStartUTC: "2026-11-28T18:45:00Z", actualStartUTC: "2026-11-28T18:50:00Z", regionAllowed: null, regionBlocked: null,
  embeddable: true, checkedAt: NOW.toISOString(), ...overrides,
})

describe("naming a side", () => {
  it("needs the side's words together, ignoring club filler", () => {
    expect(namesSide("Forge vs Cavalry | Canadian Premier League LIVE", "Forge FC")).toBe(true)
    expect(namesSide("Real Madrid v Getafe", "Real Madrid")).toBe(true)
    expect(namesSide("Atletico Madrid v Getafe", "Real Madrid")).toBe(false)
    expect(namesSide("India Women U19 v England Women U19", "India")).toBe(true)
    expect(namesSide("Highlights: Arsenal", "")).toBe(false)
    // Seen on 2026-11-29: titles shorten the name the feed uses.
    expect(namesSide("Matchday EN VIVO - Vélez vs. Independiente - Cuartos de final", "Velez Sarsfield")).toBe(true)
    expect(namesSide("LIVE | LEVALLOIS PARIS Saint Cloud vs. Fenerbahçe Medicana ISTANBUL", "Levallois Paris Saint-Cloud")).toBe(true)
    expect(namesSide("Manchester United vs Liverpool", "Manchester City")).toBe(false)
    expect(namesSide("Real Betis vs Sevilla", "Real Madrid")).toBe(false)
  })
})

describe("tying a stream to a game", () => {
  const events = [game("tsdb-1", "Forge FC", "Cavalry FC", "2026-11-28T19:00:00Z"), game("tsdb-2", "Forge FC", "Cavalry FC", "2026-11-21T19:00:00Z")]

  it("ties a stream naming both sides that opens near kick-off", () => {
    expect(matchStream(base(), events)).toEqual({ matchId: "tsdb-1", note: "both sides and start time match" })
  })

  it("leaves a stream that opens far from kick-off for a person", () => {
    expect(matchStream(base({ actualStartUTC: "2026-11-28T10:00:00Z" }), events).matchId).toBeNull()
  })

  it("leaves a stream naming one side for a person", () => {
    expect(matchStream(base({ title: "Forge FC pre-game show" }), events)).toEqual({ matchId: null, note: "no game names both sides" })
  })

  it("never guesses between two games that both fit", () => {
    const twice = [...events, game("tsdb-3", "Forge FC", "Cavalry FC", "2026-11-28T19:30:00Z")]
    expect(matchStream(base(), twice).note).toBe("more than one game fits")
  })

  it("lets a person's decision stand over the rule", () => {
    expect(decide(base(), events, { decision: "rejected", matchId: "tsdb-1", reviewer: "u", reason: "not official", at: NOW.toISOString() }).decision).toBe("rejected")
    expect(decide(base({ title: "Match day live" }), events, { decision: "approved", matchId: "tsdb-1", reviewer: "u", reason: "checked", at: NOW.toISOString() })).toMatchObject({ decision: "approved", matchId: "tsdb-1" })
  })

  it("never shows a stream the owner will not let us embed", () => {
    const record = decide(base({ embeddable: false }), events, undefined)
    expect(record.decision).toBe("pending")
    expect(showable(record)).toBe(false)
  })

  it("shows only cleared streams that are on air or about to be", () => {
    const record = decide(base(), events, undefined)
    expect(showable(record)).toBe(true)
    expect(showable({ ...record, state: "ended" })).toBe(false)
  })
})

describe("regions", () => {
  it("follows YouTube's allowed and blocked lists", () => {
    expect(playsIn({ regionAllowed: ["CA", "US"], regionBlocked: null }, "PK")).toBe(false)
    expect(playsIn({ regionAllowed: ["CA", "US"], regionBlocked: null }, "ca")).toBe(true)
    expect(playsIn({ regionAllowed: null, regionBlocked: ["GB"] }, "GB")).toBe(false)
    expect(playsIn({ regionAllowed: null, regionBlocked: null }, null)).toBe(true)
  })
})

describe("reading a video", () => {
  it("ignores an ordinary upload and reads a scheduled stream", () => {
    expect(readVideo({ id: "x", snippet: { title: "Goals" } }, "cplsoccer", NOW)).toBeNull()
    const item: VideoItem = { id: "abcdefghijk", snippet: { title: "A vs B", liveBroadcastContent: "upcoming", channelTitle: "CPL" }, status: { embeddable: true, privacyStatus: "public" }, liveStreamingDetails: { scheduledStartTime: "2026-11-28T20:00:00Z" } }
    expect(readVideo(item, "cplsoccer", NOW)).toMatchObject({ state: "upcoming", embeddable: true, scheduledStartUTC: "2026-11-28T20:00:00Z" })
    expect(readVideo({ ...item, status: { embeddable: true, privacyStatus: "unlisted" } }, "cplsoccer", NOW)?.state).toBe("unavailable")
  })
})

describe("one job run", () => {
  const channels: ChannelInfo[] = [
    { handle: "cplsoccer", id: "UC_cpl", uploads: "UU_cpl", title: "CPL" },
    { handle: "nba", id: "UC_nba", uploads: "UU_nba", title: "NBA" },
    { handle: "notonlist", id: "UC_x", uploads: "UU_x", title: "Someone" },
  ]

  it("reads half the channels, turns the cursor, keeps only approved channels and never logs the key", async () => {
    expect(channelsForRun(channels, 0).pick.map((item) => item.handle)).toEqual(["cplsoccer", "nba"])
    expect(channelsForRun(channels, 2).pick.map((item) => item.handle)).toEqual(["notonlist", "cplsoccer"])

    const calls: string[] = []
    const fetcher = (async (input: string | URL | Request) => {
      const url = new URL(String(input))
      calls.push(url.pathname.split("/").pop() as string)
      if (url.pathname.endsWith("playlistItems")) {
        // A video credited elsewhere must still be checked by its own channel id.
        const items = ["abcdefghijk", "zzzzzzzzzzz"].map((videoId) => ({ contentDetails: { videoId, videoPublishedAt: "2026-11-28T12:00:00Z" } }))
        return new Response(JSON.stringify({ items }))
      }
      return new Response(JSON.stringify({ items: [
        { id: "abcdefghijk", snippet: { title: "Forge FC vs Cavalry FC LIVE", channelId: "UC_cpl", channelTitle: "CPL", liveBroadcastContent: "live" }, status: { embeddable: true, privacyStatus: "public" }, liveStreamingDetails: { actualStartTime: "2026-11-28T18:50:00Z" } },
        { id: "zzzzzzzzzzz", snippet: { title: "Lakers vs Celtics", channelId: "UC_imposter", channelTitle: "NBA fan", liveBroadcastContent: "live" }, status: { embeddable: true, privacyStatus: "public" }, liveStreamingDetails: { actualStartTime: "2026-11-28T18:50:00Z" } },
      ] }))
    }) as typeof fetch

    const { store } = await sweep({ key: KEY, channels: channels.slice(0, 2), previous: null, events: [game("tsdb-1", "Forge FC", "Cavalry FC", "2026-11-28T19:00:00Z")], reviews: {}, now: NOW, fetcher })
    expect(store.streams).toHaveLength(1)
    expect(store.streams[0]).toMatchObject({ videoId: "abcdefghijk", decision: "auto", matchId: "tsdb-1" })
    // Two channels: one is read this run, the other next run.
    expect(calls).toEqual(["playlistItems", "videos"])
    expect(JSON.stringify(store)).not.toContain(KEY)
  })

  it("reports a failed channel and keeps going", async () => {
    const fetcher = (async (input: string | URL | Request) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith("playlistItems")) return new Response(JSON.stringify({ error: { errors: [{ reason: "quotaExceeded" }] } }), { status: 403 })
      return new Response(JSON.stringify({ items: [] }))
    }) as typeof fetch
    const result = await sweep({ key: KEY, channels, previous: null, events: [], reviews: {}, now: NOW, fetcher })
    expect(result.failed).toBe(2)
    expect(result.store.streams).toEqual([])
  })
})
