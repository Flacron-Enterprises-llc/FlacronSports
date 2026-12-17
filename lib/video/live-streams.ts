// Storage and access for official YouTube live streams. See youtube-live.ts for the rules.

import { firestoreDocDb } from "@/lib/doc-db"
import { readSnapshot, storedEvents, utcDate, writeSnapshot } from "@/lib/sports/service"
import { APPROVED_CHANNELS } from "./channels"
import { resolveTwitchChannels, sweepTwitch, TWITCH_CHANNELS, TWITCH_ID, twitchCredentials, twitchEmbed, twitchStillLive, type TwitchStore } from "./twitch"
import { CHANNELS_FRESH_MS, checkVideo, liveStateOf, playsIn, resolveChannels, showable, sweep, youtubeKey, type ChannelInfo, type LiveStore, type LiveStreamRecord, type StreamReview } from "./youtube-live"

const STORE_PATH = "youtube/live"
const CHANNELS_PATH = "youtube/channels"
const TWITCH_PATH = "twitch/live"
/** Sites Twitch's player may be embedded in. It refuses any page not named here. */
const TWITCH_PARENTS = ["flacronsport.com", "www.flacronsport.com"]
export const REVIEWS = "stream_reviews"
const MEMORY_MS = 60_000
const DAY_MS = 86_400_000

let memory: { store: LiveStore | null; twitch: TwitchStore | null; at: number } | null = null

export function clearLiveMemory(): void {
  memory = null
}

async function stored(): Promise<{ store: LiveStore | null; twitch: TwitchStore | null }> {
  if (memory && Date.now() - memory.at < MEMORY_MS) return memory
  const [youtube, twitch] = await Promise.all([readSnapshot(STORE_PATH), readSnapshot(TWITCH_PATH).catch(() => null)])
  memory = { store: (youtube?.data as LiveStore | undefined) ?? null, twitch: (twitch?.data as TwitchStore | undefined) ?? null, at: Date.now() }
  return memory
}

/** Every official stream, YouTube and Twitch together. */
export async function storedLive(): Promise<LiveStore | null> {
  const { store, twitch } = await stored()
  if (!twitch?.streams.length) return store
  return { streams: [...(store?.streams ?? []), ...twitch.streams], cursor: store?.cursor ?? 0, at: store?.at ?? twitch.at, plain: store?.plain }
}

export async function readReviews(): Promise<Record<string, StreamReview>> {
  const rows = await firestoreDocDb().query<StreamReview>(REVIEWS).catch(() => [])
  return Object.fromEntries(rows.map(({ id, ...review }) => [id, review]))
}

async function channels(key: string, now: Date): Promise<ChannelInfo[]> {
  const handles = [...APPROVED_CHANNELS].sort()
  const saved = await readSnapshot(CHANNELS_PATH)
  const known = (saved?.data as { channels: ChannelInfo[]; handles: string[] } | undefined) ?? null
  const sameList = known && known.handles.join(",") === handles.join(",")
  if (known && sameList && saved && now.getTime() - saved.at < CHANNELS_FRESH_MS) return known.channels
  const resolved = await resolveChannels(handles, key)
  // A failed lookup keeps last week's list rather than dropping channels.
  const merged = resolved.length > 0 ? resolved : (known?.channels ?? [])
  await writeSnapshot(CHANNELS_PATH, { channels: merged, handles }, now.getTime())
  return merged
}

/** Called by the scheduled job only. */
export async function refreshYoutubeLive(now: Date = new Date()): Promise<Record<string, unknown>> {
  const key = youtubeKey()
  if (!key) return { skipped: "not_configured" }
  const list = await channels(key, now)
  const days = [-1, 0, 1].map((offset) => utcDate(new Date(now.getTime() + offset * DAY_MS)))
  const events = (await Promise.all(days.map((day) => storedEvents(day).catch(() => [])))).flat()
  // YouTube's own list only: Twitch streams are kept apart and are never read as YouTube videos.
  const [previous, reviews] = await Promise.all([stored().then((saved) => saved.store), readReviews()])
  const { store, read, failed } = await sweep({ key, channels: list, previous, events, reviews, now })
  await writeSnapshot(STORE_PATH, store, store.at)
  memory = null
  const shown = store.streams.filter(showable)
  const found = new Set(list.map((channel) => channel.handle))
  // For the job log: what an operator needs to see why a stream on air is not shown.
  const waiting = store.streams.filter((stream) => !showable(stream) && (stream.state === "live" || stream.state === "upcoming")).slice(0, 8).map((stream) => `${stream.handle}: ${stream.title.slice(0, 70)} [${stream.note}]`)
  return { unresolved: [...APPROVED_CHANNELS].filter((handle) => !found.has(handle)), waiting, channels: list.length, read, failed, streams: store.streams.length, live: store.streams.filter((stream) => stream.state === "live").length, shown: shown.length, pending: store.streams.filter((stream) => stream.decision === "pending" && stream.state !== "ended").length }
}

/** Called by the scheduled job only. Channels are looked up again weekly, or when the list changes. */
export async function refreshTwitchLive(now: Date = new Date()): Promise<Record<string, unknown>> {
  const credentials = twitchCredentials()
  if (!credentials) return { skipped: "not_configured" }
  const previous = (await readSnapshot(TWITCH_PATH).catch(() => null))?.data as TwitchStore | undefined
  const logins = [...TWITCH_CHANNELS].sort()
  const known = previous?.channels ?? []
  const fresh = previous?.logins === logins.join(",") && now.getTime() - (previous.channelsAt ?? 0) < CHANNELS_FRESH_MS
  // A failed lookup keeps the last list rather than dropping channels.
  const looked = fresh ? null : await resolveTwitchChannels(logins, credentials).catch(() => null)
  const channels = looked ?? known
  const days = [-1, 0, 1].map((offset) => utcDate(new Date(now.getTime() + offset * DAY_MS)))
  const events = (await Promise.all(days.map((day) => storedEvents(day).catch(() => [])))).flat()
  const swept = await sweepTwitch({ credentials, channels, previous: previous ?? null, events, reviews: await readReviews(), now })
  const store: TwitchStore = { ...swept, logins: looked ? logins.join(",") : previous?.logins, channelsAt: looked ? now.getTime() : previous?.channelsAt }
  await writeSnapshot(TWITCH_PATH, store, store.at)
  memory = null
  const found = new Set(channels.map((channel) => channel.login))
  const waiting = store.streams.filter((stream) => !showable(stream) && stream.state === "live").slice(0, 8).map((stream) => `${stream.handle}: ${stream.title.slice(0, 70)} [${stream.note}]`)
  return { unresolved: logins.filter((login) => !found.has(login)), channels: channels.length, live: store.streams.filter((stream) => stream.state === "live").length, shown: store.streams.filter(showable).length, waiting }
}

export interface PublicStream {
  videoId: string
  matchId: string
  channel: string
  title: string
  state: "live" | "upcoming"
  startUTC: string | null
  /** False when YouTube's own rules say this viewer's country cannot play it. */
  playable: boolean
  thumbnailUrl: string
}

export const streamThumbnail = (stream: Pick<LiveStreamRecord, "videoId" | "thumbnailUrl">): string => stream.thumbnailUrl ?? `https://i.ytimg.com/vi/${stream.videoId}/hqdefault.jpg`

const publicStream = (stream: LiveStreamRecord, country: string | null): PublicStream => ({
  videoId: stream.videoId,
  matchId: stream.matchId as string,
  channel: stream.channelTitle,
  title: stream.title,
  state: stream.state as "live" | "upcoming",
  startUTC: stream.actualStartUTC ?? stream.scheduledStartUTC,
  playable: playsIn(stream, country),
  thumbnailUrl: streamThumbnail(stream),
})

/** Live first, then by start. */
const order = (a: PublicStream, b: PublicStream) => Number(b.state === "live") - Number(a.state === "live") || (a.startUTC ?? "").localeCompare(b.startUTC ?? "")

export async function streamsForMatch(matchId: string, country: string | null): Promise<PublicStream[]> {
  const store = await storedLive().catch(() => null)
  return (store?.streams ?? []).filter((stream) => showable(stream) && stream.matchId === matchId).map((stream) => publicStream(stream, country)).sort(order)
}

export async function streamsNow(country: string | null): Promise<PublicStream[]> {
  const store = await storedLive().catch(() => null)
  return (store?.streams ?? []).filter(showable).map((stream) => publicStream(stream, country)).sort(order)
}

/**
 * Checked again with YouTube when play is pressed, because a stream can end, go private
 * or stop allowing embeds after the job read it. Returns the embed address or why not.
 */
export async function streamPlayer(videoId: string, country: string | null): Promise<{ embedUrl: string } | { blocked: "gone" | "region" }> {
  const record = (await storedLive().catch(() => null))?.streams.find((stream) => stream.videoId === videoId)
  if (!record || !showable(record)) return { blocked: "gone" }
  if (!playsIn(record, country)) return { blocked: "region" }
  if (TWITCH_ID.test(videoId)) {
    const login = record.handle.replace(/^twitch:/, "")
    const credentials = twitchCredentials()
    if (credentials && !(await twitchStillLive(videoId, login, credentials))) return { blocked: "gone" }
    return { embedUrl: twitchEmbed(login, TWITCH_PARENTS) }
  }
  const key = youtubeKey()
  if (key) {
    const item = await checkVideo(videoId, key)
    const state = item ? liveStateOf(item) : "unavailable"
    if (!item || item.status?.embeddable !== true || (state !== "live" && state !== "upcoming")) return { blocked: "gone" }
  }
  // No sound until the viewer chooses: the player starts muted.
  return { embedUrl: `https://www.youtube-nocookie.com/embed/${videoId}?rel=0&autoplay=1&mute=1&playsinline=1` }
}

export async function allStreamsForAdmin(): Promise<LiveStreamRecord[]> {
  const store = await storedLive().catch(() => null)
  return [...(store?.streams ?? [])].sort((a, b) => (b.actualStartUTC ?? b.scheduledStartUTC ?? "").localeCompare(a.actualStartUTC ?? a.scheduledStartUTC ?? ""))
}

export async function saveReview(videoId: string, review: StreamReview): Promise<void> {
  await firestoreDocDb().set(`${REVIEWS}/${videoId}`, review)
  clearLiveMemory()
}

export async function lastLiveRead(): Promise<number | null> {
  return (await stored().catch(() => null))?.store?.at ?? null
}
