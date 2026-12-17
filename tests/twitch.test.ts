import { beforeEach, describe, expect, it } from "vitest"
import { forgetTwitchToken, readTwitchStream, resolveTwitchChannels, sweepTwitch, TWITCH_ID, twitchEmbed, type TwitchChannel } from "@/lib/video/twitch"
import { showable } from "@/lib/video/youtube-live"
import type { SportEvent } from "@/lib/sports/types"

const NOW = new Date("2026-12-17T20:00:00Z")
const CREDENTIALS = { clientId: "test-client-id", clientSecret: "test-client-secret" }
const CHANNELS: TwitchChannel[] = [{ login: "ballerleagueuk", id: "111", name: "BallerLeagueUK" }]

const game = (id: string, home: string, away: string, start: string): SportEvent => ({
  id, sportId: "football", eventType: "match", participantType: "team",
  participants: [{ id: "1", name: home, role: "home", badgeUrl: null }, { id: "2", name: away, role: "away", badgeUrl: null }],
  competition: { id: "1", name: "Baller League", country: null }, scheduledStartUTC: start, status: "scheduled", providerStatus: "NS",
  score: { kind: "none" }, venue: null, provider: { name: "", eventId: "" }, sourceUpdatedAt: null, coverageFlags: { liveScores: false, statistics: false, video: false },
})

const live = (overrides: Record<string, unknown> = {}) => ({
  id: "315791839196", user_id: "111", user_login: "ballerleagueuk", user_name: "BallerLeagueUK", type: "live",
  title: "Yanited vs Wembley Rangers | LIVE", started_at: "2026-12-17T19:55:00Z",
  thumbnail_url: "https://static-cdn.jtvnw.net/previews-ttv/live_user_ballerleagueuk-{width}x{height}.jpg", ...overrides,
})

/** Answers Twitch's token and Helix calls, and records what was asked. */
function twitchServer(streams: unknown[], users: unknown[] = []) {
  const asked: string[] = []
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    asked.push(url)
    if (url.startsWith("https://id.twitch.tv/oauth2/token")) {
      expect(init?.method).toBe("POST")
      return new Response(JSON.stringify({ access_token: "app-token", expires_in: 5_000_000 }))
    }
    expect(new Headers(init?.headers).get("Client-Id")).toBe(CREDENTIALS.clientId)
    if (url.includes("/helix/users")) return new Response(JSON.stringify({ data: users }))
    return new Response(JSON.stringify({ data: streams }))
  }) as typeof fetch
  return { fetcher, asked }
}

beforeEach(() => forgetTwitchToken())

describe("Twitch streams", () => {
  it("reads a live broadcast from an approved channel, with Twitch's own picture", () => {
    const record = readTwitchStream(live(), CHANNELS, NOW)
    expect(record).toMatchObject({ videoId: "tw315791839196", handle: "twitch:ballerleagueuk", state: "live", actualStartUTC: "2026-12-17T19:55:00Z", embeddable: true })
    expect(record?.thumbnailUrl).toBe("https://static-cdn.jtvnw.net/previews-ttv/live_user_ballerleagueuk-640x360.jpg")
    expect(TWITCH_ID.test(record?.videoId ?? "")).toBe(true)
  })

  it("leaves out a channel whose id is not on the list, whatever its name says", () => {
    expect(readTwitchStream(live({ user_id: "999" }), CHANNELS, NOW)).toBeNull()
    expect(readTwitchStream(live({ type: "rerun" }), CHANNELS, NOW)).toBeNull()
    expect(readTwitchStream(live({ thumbnail_url: "https://evil.example/x.jpg" }), CHANNELS, NOW)?.thumbnailUrl).toBeNull()
  })

  it("ties a stream to its game by the same rule as YouTube and keeps a finished one for admin", async () => {
    const events = [game("tsdb-9", "Yanited", "Wembley Rangers", "2026-12-17T20:00:00Z")]
    const { fetcher, asked } = twitchServer([live()])
    const first = await sweepTwitch({ credentials: CREDENTIALS, channels: CHANNELS, previous: null, events, reviews: {}, now: NOW, fetcher })
    expect(first.streams).toHaveLength(1)
    expect(first.streams[0]).toMatchObject({ matchId: "tsdb-9", decision: "auto" })
    expect(showable(first.streams[0])).toBe(true)
    expect(asked.some((url) => url.includes("user_id=111"))).toBe(true)

    const later = new Date(NOW.getTime() + 3 * 3_600_000)
    const off = twitchServer([])
    const second = await sweepTwitch({ credentials: CREDENTIALS, channels: CHANNELS, previous: first, events, reviews: {}, now: later, fetcher: off.fetcher })
    expect(second.streams[0].state).toBe("ended")
    expect(showable(second.streams[0])).toBe(false)
    // The token is asked for once and reused.
    expect(off.asked.filter((url) => url.includes("oauth2")).length).toBe(0)
  })

  it("holds a show about the game for review", async () => {
    const events = [game("tsdb-9", "Yanited", "Wembley Rangers", "2026-12-17T20:00:00Z")]
    const { fetcher } = twitchServer([live({ title: "Yanited vs Wembley Rangers pre-match show" })])
    const store = await sweepTwitch({ credentials: CREDENTIALS, channels: CHANNELS, previous: null, events, reviews: {}, now: NOW, fetcher })
    expect(store.streams[0].decision).toBe("pending")
  })

  it("looks channels up by login", async () => {
    const { fetcher } = twitchServer([], [{ id: "111", login: "BallerLeagueUK", display_name: "BallerLeagueUK" }])
    expect(await resolveTwitchChannels(["ballerleagueuk"], CREDENTIALS, fetcher)).toEqual(CHANNELS)
  })

  it("names every site as a parent in the player address", () => {
    const url = new URL(twitchEmbed("ballerleagueuk", ["flacronsport.com", "www.flacronsport.com"]))
    expect(url.origin).toBe("https://player.twitch.tv")
    expect(url.searchParams.getAll("parent")).toEqual(["flacronsport.com", "www.flacronsport.com"])
    expect(url.searchParams.get("muted")).toBe("true")
  })
})
