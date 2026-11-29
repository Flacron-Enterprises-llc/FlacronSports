import { describe, expect, it } from "vitest"
import { aboutTheGame, channelsForRun, decide, matchStream, namesSide, playsIn, readVideo, showable, sweep, type ChannelInfo, type LiveStreamRecord, type VideoItem } from "@/lib/video/youtube-live"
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

describe("shows about a game", () => {
  it.each(["Everton vs Liverpool | LIVE Merseyside Derby Build-Up!", "PRE-MATCH LIVE | CAGLIARI-MILAN | Serie A", "Forge FC vs Cavalry FC post-match press conference", "Usyk vs Fury weigh-in LIVE", "PRÉ-JOGO: FLAMENGO X PALMEIRAS AO VIVO", "Previa Real Madrid vs Barcelona EN VIVO", "Rueda de prensa tras el partido"])("is not shown as the game: %s", (title) => {
    expect(aboutTheGame(title)).toBe(true)
  })

  it.each(["Live | Abu Dhabi Knight Riders vs Sharjah Warriorz | Match 11", "Scotland v Argentina | LIVE STREAM", "Forge FC vs Cavalry FC LIVE", "FLAMENGO X PALMEIRAS | BRASILEIRÃO 2026 | AO VIVO", "Previews are not games"])("is the game: %s", (title) => {
    expect(aboutTheGame(title)).toBe(false)
  })
})

describe("games over several days", () => {
  const fourDay = (status: SportEvent["status"]): SportEvent => ({ ...game("cd-1", "Warriors", "Dolphins", "2026-11-26T08:00:00Z"), sportId: "cricket", status, details: { kind: "cricket", format: "first-class", scheduledDays: 4, stage: null } as SportEvent["details"] })
  const day4 = { title: "Dafabet Warriors vs Hollywoodbets Dolphins - 1st Class Series", scheduledStartUTC: "2026-11-29T07:45:00Z", actualStartUTC: null }

  it("ties each morning's stream to a match still being played", () => {
    expect(matchStream(day4, [fourDay("live")]).matchId).toBe("cd-1")
    // Listed under each of the days the job reads.
    expect(matchStream(day4, [fourDay("live"), fourDay("live"), fourDay("live")]).matchId).toBe("cd-1")
  })

  it("does not tie a stream to a finished match, or past its last day", () => {
    expect(matchStream(day4, [fourDay("finished")]).matchId).toBeNull()
    expect(matchStream({ ...day4, scheduledStartUTC: "2026-11-30T07:45:00Z" }, [fourDay("live")]).matchId).toBeNull()
  })

  it("ties a stream to a game known only by its date, on that date", () => {
    const dated = { ...game("cd-2", "Eastern Storm", "Northern Cape Heat", "2026-11-29T00:00:00Z"), dateOnly: true }
    expect(matchStream({ title: "WSB Eastern Storm vs Northern Cape Heat - Pro50", scheduledStartUTC: "2026-11-29T09:00:00Z", actualStartUTC: null }, [dated]).matchId).toBe("cd-2")
  })
})

describe("one job run", () => {
  const channels: ChannelInfo[] = [
    { handle: "cplsoccer", id: "UC_cpl", uploads: "UU_cpl", title: "CPL" },
    { handle: "nba", id: "UC_nba", uploads: "UU_nba", title: "NBA" },
    { handle: "notonlist", id: "UC_x", uploads: "UU_x", title: "Someone" },
  ]

  const feedOf = (ids: string[], published = "2026-11-28T12:00:00+00:00") =>
    `<feed>${ids.map((id) => `<entry><id>yt:video:${id}</id><yt:videoId>${id}</yt:videoId><published>${published}</published></entry>`).join("")}</feed>`
  const live = { id: "abcdefghijk", snippet: { title: "Forge FC vs Cavalry FC LIVE", channelId: "UC_cpl", channelTitle: "CPL", liveBroadcastContent: "live" }, status: { embeddable: true, privacyStatus: "public" }, liveStreamingDetails: { actualStartTime: "2026-11-28T18:50:00Z" } }

  it("turns a slice of the channel list", () => {
    expect(channelsForRun(channels, 0).pick.map((item) => item.handle)).toEqual(["cplsoccer", "nba"])
    expect(channelsForRun(channels, 2).pick.map((item) => item.handle)).toEqual(["notonlist", "cplsoccer"])
    expect(channelsForRun(channels, 1, 1)).toEqual({ pick: [channels[1]], next: 2 })
  })

  it("reads every channel's free feed, keeps only approved channels and never logs the key", async () => {
    const calls: string[] = []
    const fetcher = (async (input: string | URL | Request) => {
      const url = new URL(String(input))
      calls.push(url.pathname.split("/").pop() as string)
      // A video credited elsewhere must still be checked by its own channel id.
      if (url.pathname.endsWith("videos.xml")) return new Response(url.searchParams.get("channel_id") === "UC_cpl" ? feedOf(["abcdefghijk", "zzzzzzzzzzz"]) : feedOf([]))
      if (url.pathname.endsWith("playlistItems")) return new Response(JSON.stringify({ items: [] }))
      return new Response(JSON.stringify({ items: [
        live,
        { id: "zzzzzzzzzzz", snippet: { title: "Lakers vs Celtics", channelId: "UC_imposter", channelTitle: "NBA fan", liveBroadcastContent: "live" }, status: { embeddable: true, privacyStatus: "public" }, liveStreamingDetails: { actualStartTime: "2026-11-28T18:50:00Z" } },
      ] }))
    }) as typeof fetch

    const { store, read } = await sweep({ key: KEY, channels: channels.slice(0, 2), previous: null, events: [game("tsdb-1", "Forge FC", "Cavalry FC", "2026-11-28T19:00:00Z")], reviews: {}, now: NOW, fetcher })
    expect(read).toBe(2)
    expect(store.streams).toHaveLength(1)
    expect(store.streams[0]).toMatchObject({ videoId: "abcdefghijk", decision: "auto", matchId: "tsdb-1" })
    expect(calls.filter((name) => name === "videos.xml")).toHaveLength(2)
    expect(calls.filter((name) => name === "videos")).toHaveLength(1)
    // The imposter's video is remembered and not read again.
    expect(store.plain).toContain("zzzzzzzzzzz")
    expect(JSON.stringify(store)).not.toContain(KEY)
  })

  it("never reads an ordinary upload twice, but always reads a stream on air", async () => {
    const asked: string[] = []
    const fetcher = (async (input: string | URL | Request) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith("videos.xml")) return new Response(url.searchParams.get("channel_id") === "UC_cpl" ? feedOf(["abcdefghijk", "plainupload"]) : feedOf([]))
      if (url.pathname.endsWith("playlistItems")) return new Response(JSON.stringify({ items: [] }))
      asked.push(...(url.searchParams.get("id") ?? "").split(","))
      return new Response(JSON.stringify({ items: [live, { id: "plainupload", snippet: { title: "Goals", channelId: "UC_cpl" }, status: { embeddable: true, privacyStatus: "public" } }].filter((item) => asked.includes(item.id)) }))
    }) as typeof fetch
    const first = await sweep({ key: KEY, channels: channels.slice(0, 1), previous: null, events: [], reviews: {}, now: NOW, fetcher })
    expect(first.store.plain).toEqual(["plainupload"])
    asked.length = 0
    await sweep({ key: KEY, channels: channels.slice(0, 1), previous: first.store, events: [], reviews: {}, now: NOW, fetcher })
    expect(asked).toEqual(["abcdefghijk"])
  })

  it("reads a channel through the API when its feed fails", async () => {
    const calls: string[] = []
    const fetcher = (async (input: string | URL | Request) => {
      const url = new URL(String(input))
      calls.push(url.pathname.split("/").pop() as string)
      if (url.pathname.endsWith("videos.xml")) return new Response("", { status: 500 })
      if (url.pathname.endsWith("playlistItems")) return new Response(JSON.stringify({ items: [{ contentDetails: { videoId: "abcdefghijk", videoPublishedAt: "2026-11-28T12:00:00Z" } }] }))
      return new Response(JSON.stringify({ items: [live] }))
    }) as typeof fetch
    const { store, failed } = await sweep({ key: KEY, channels: channels.slice(0, 1), previous: null, events: [], reviews: {}, now: NOW, fetcher })
    expect(failed).toBe(0)
    expect(store.streams.map((stream) => stream.videoId)).toEqual(["abcdefghijk"])
    expect(calls).toContain("playlistItems")
  })

  it("reports a failed channel and keeps going", async () => {
    const fetcher = (async (input: string | URL | Request) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith("playlistItems")) return new Response(JSON.stringify({ error: { errors: [{ reason: "quotaExceeded" }] } }), { status: 403 })
      return new Response(JSON.stringify({ items: [] }))
    }) as typeof fetch
    const result = await sweep({ key: KEY, channels, previous: null, events: [], reviews: {}, now: NOW, fetcher })
    // The feeds answered with nothing; the three API checks this run were refused.
    expect(result.failed).toBe(3)
    expect(result.store.streams).toEqual([])
  })
})
