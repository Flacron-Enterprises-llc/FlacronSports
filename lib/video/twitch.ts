// Official live streams on Twitch, read with Twitch's own API (Helix, app access token).
// The same rules as YouTube decide which game a stream shows: see youtube-live.ts.

import type { SportEvent } from "@/lib/sports/types"
import { decide, type LiveStreamRecord, type StreamReview } from "./youtube-live"

const TOKEN_URL = "https://id.twitch.tv/oauth2/token"
const API = "https://api.twitch.tv/helix"
const TIMEOUT_MS = 8000
const KEEP_ENDED_MS = 6 * 3_600_000
/** A stream id from Twitch, prefixed so it can never be taken for a YouTube id. */
export const TWITCH_ID = /^tw\d{4,24}$/

/**
 * Official league, promoter and rights-holder channels on Twitch, by login. Each one is also
 * checked against Twitch's own user list, and a stream counts only when its channel id is one
 * of those, so a renamed or look-alike channel cannot slip in.
 */
export const TWITCH_CHANNELS = [
  // Checked with Twitch's user list on 2026-12-18: name, description and partner status.
  "nba", // NBA
  "nfl", // NFL
  "mlb", // Major League Baseball
  "mls", // Major League Soccer
  "ufc", // UFC
  "nascar", // NASCAR
  "fiba", // FIBA
  "motogp", // MotoGP
  "laliga", // LaLiga's own channel
  "kingsleague", // Kings League Spain and Queens League
  "ballerleague", // Baller League
  "ballerleagueuk", // Baller League UK
  "ballerleagueusa", // Baller League USA
  "volleyballworld", // Volleyball World, the FIVB's events company
  "athletesunlimited", // Athletes Unlimited
  // Left out: "nhl", "seriea" and "nbl" are esports channels, "dazn" is not DAZN's.
]

export interface TwitchCredentials {
  clientId: string
  clientSecret: string
}

export function twitchCredentials(): TwitchCredentials | null {
  const clientId = process.env.TWITCH_CLIENT_ID?.trim()
  const clientSecret = process.env.TWITCH_CLIENT_SECRET?.trim()
  return clientId && clientSecret ? { clientId, clientSecret } : null
}

export interface TwitchChannel {
  login: string
  id: string
  name: string
}

export interface TwitchStore {
  streams: LiveStreamRecord[]
  channels: TwitchChannel[]
  at: number
  /** The login list the channels were looked up for, and when. */
  logins?: string
  channelsAt?: number
}

interface RawStream {
  id?: string
  user_id?: string
  user_login?: string
  user_name?: string
  type?: string
  title?: string
  started_at?: string
  thumbnail_url?: string
}

let token: { value: string; until: number } | null = null

/** Kept in memory only: it is a credential and is never stored or logged. */
async function appToken(credentials: TwitchCredentials, fetcher: typeof fetch, now: number): Promise<string> {
  if (token && now < token.until) return token.value
  const body = new URLSearchParams({ client_id: credentials.clientId, client_secret: credentials.clientSecret, grant_type: "client_credentials" })
  const response = await fetcher(TOKEN_URL, { method: "POST", body, signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" })
  if (!response.ok) throw new Error(`Twitch token refused ${response.status}`)
  const data = (await response.json()) as { access_token?: string; expires_in?: number }
  if (!data.access_token) throw new Error("Twitch sent no token")
  // Renewed a day early, so a token never runs out in the middle of a run.
  token = { value: data.access_token, until: now + Math.max(60, (data.expires_in ?? 3600) - 86_400) * 1000 }
  return token.value
}

export function forgetTwitchToken(): void {
  token = null
}

async function helix<T>(path: string, params: [string, string][], credentials: TwitchCredentials, fetcher: typeof fetch, now: number): Promise<T[]> {
  const send = async () => {
    const value = await appToken(credentials, fetcher, now)
    return fetcher(`${API}/${path}?${new URLSearchParams(params)}`, { headers: { "Client-Id": credentials.clientId, Authorization: `Bearer ${value}` }, signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" })
  }
  let response = await send()
  // A token Twitch has revoked is fetched again once.
  if (response.status === 401) {
    forgetTwitchToken()
    response = await send()
  }
  if (!response.ok) throw new Error(`Twitch ${path} responded ${response.status}`)
  return ((await response.json()) as { data?: T[] }).data ?? []
}

export async function resolveTwitchChannels(logins: string[], credentials: TwitchCredentials, fetcher: typeof fetch = fetch, now = Date.now()): Promise<TwitchChannel[]> {
  const users = await helix<{ id?: string; login?: string; display_name?: string }>("users", logins.slice(0, 100).map((login) => ["login", login]), credentials, fetcher, now)
  return users.flatMap((user) => (user.id && user.login ? [{ login: user.login.toLowerCase(), id: user.id, name: user.display_name ?? user.login }] : []))
}

const thumbnailOf = (template: string | undefined) => (template && /^https:\/\/static-cdn\.jtvnw\.net\//.test(template) ? template.replace("{width}", "640").replace("{height}", "360") : null)

/** One live broadcast as a stream record, or null when it is not from an approved channel. */
export function readTwitchStream(raw: RawStream, channels: TwitchChannel[], now: Date): Omit<LiveStreamRecord, "matchId" | "decision" | "note"> | null {
  const channel = channels.find((item) => item.id === raw.user_id)
  if (!channel || raw.type !== "live" || !raw.id || !/^\d{4,24}$/.test(raw.id)) return null
  return {
    videoId: `tw${raw.id}`,
    handle: `twitch:${channel.login}`,
    channelTitle: raw.user_name || channel.name,
    title: raw.title?.trim() ?? "",
    state: "live",
    scheduledStartUTC: null,
    actualStartUTC: raw.started_at ?? null,
    regionAllowed: null,
    regionBlocked: null,
    embeddable: true,
    checkedAt: now.toISOString(),
    thumbnailUrl: thumbnailOf(raw.thumbnail_url),
  }
}

export interface TwitchSweepDeps {
  credentials: TwitchCredentials
  channels: TwitchChannel[]
  previous: TwitchStore | null
  events: SportEvent[]
  reviews: Record<string, StreamReview>
  now: Date
  fetcher?: typeof fetch
}

/** Twitch lists only what is on air now. A stream gone since the last run is kept a while as ended, for admin. */
export async function sweepTwitch({ credentials, channels, previous, events, reviews, now, fetcher = fetch }: TwitchSweepDeps): Promise<TwitchStore> {
  const raw = channels.length ? await helix<RawStream>("streams", [...channels.slice(0, 100).map((channel): [string, string] => ["user_id", channel.id]), ["type", "live"], ["first", "100"]], credentials, fetcher, now.getTime()) : []
  const fresh = raw.flatMap((item) => {
    const record = readTwitchStream(item, channels, now)
    return record ? [decide(record, events, reviews[record.videoId])] : []
  })
  const live = new Set(fresh.map((stream) => stream.videoId))
  const ended = (previous?.streams ?? [])
    .filter((stream) => !live.has(stream.videoId))
    .map((stream): LiveStreamRecord => (stream.state === "live" ? { ...stream, state: "ended", checkedAt: now.toISOString() } : stream))
    .filter((stream) => now.getTime() - Date.parse(stream.checkedAt) < KEEP_ENDED_MS)
  return { streams: [...fresh, ...ended], channels, at: now.getTime() }
}

/** Fresh state for one broadcast at the moment a member presses play. */
export async function twitchStillLive(videoId: string, login: string, credentials: TwitchCredentials, fetcher: typeof fetch = fetch): Promise<boolean> {
  const [stream] = await helix<RawStream>("streams", [["user_login", login], ["type", "live"]], credentials, fetcher, Date.now()).catch(() => [])
  return Boolean(stream && `tw${stream.id}` === videoId)
}

/** Twitch's player needs every site that embeds it named as a parent. */
export function twitchEmbed(login: string, hosts: string[]): string {
  const params = new URLSearchParams({ channel: login, autoplay: "true", muted: "true" })
  for (const host of hosts) params.append("parent", host)
  return `https://player.twitch.tv/?${params}`
}
