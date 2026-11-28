// Storage and access for official YouTube live streams. See youtube-live.ts for the rules.

import { firestoreDocDb } from "@/lib/doc-db"
import { readSnapshot, storedEvents, utcDate, writeSnapshot } from "@/lib/sports/service"
import { APPROVED_CHANNELS } from "./channels"
import { CHANNELS_FRESH_MS, checkVideo, liveStateOf, playsIn, resolveChannels, showable, sweep, youtubeKey, type ChannelInfo, type LiveStore, type LiveStreamRecord, type StreamReview } from "./youtube-live"

const STORE_PATH = "youtube/live"
const CHANNELS_PATH = "youtube/channels"
export const REVIEWS = "stream_reviews"
const MEMORY_MS = 60_000
const DAY_MS = 86_400_000

let memory: { store: LiveStore | null; at: number } | null = null

export function clearLiveMemory(): void {
  memory = null
}

export async function storedLive(): Promise<LiveStore | null> {
  if (memory && Date.now() - memory.at < MEMORY_MS) return memory.store
  const snapshot = await readSnapshot(STORE_PATH)
  const store = (snapshot?.data as LiveStore | undefined) ?? null
  memory = { store, at: Date.now() }
  return store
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
  const [previous, reviews] = await Promise.all([storedLive(), readReviews()])
  const { store, read, failed } = await sweep({ key, channels: list, previous, events, reviews, now })
  await writeSnapshot(STORE_PATH, store, store.at)
  memory = { store, at: Date.now() }
  const shown = store.streams.filter(showable)
  const found = new Set(list.map((channel) => channel.handle))
  // For the job log: what an operator needs to see why a stream on air is not shown.
  const waiting = store.streams.filter((stream) => !showable(stream) && (stream.state === "live" || stream.state === "upcoming")).slice(0, 8).map((stream) => `${stream.handle}: ${stream.title.slice(0, 70)} [${stream.note}]`)
  return { unresolved: [...APPROVED_CHANNELS].filter((handle) => !found.has(handle)), waiting, channels: list.length, read, failed, streams: store.streams.length, live: store.streams.filter((stream) => stream.state === "live").length, shown: shown.length, pending: store.streams.filter((stream) => stream.decision === "pending" && stream.state !== "ended").length }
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
}

const publicStream = (stream: LiveStreamRecord, country: string | null): PublicStream => ({
  videoId: stream.videoId,
  matchId: stream.matchId as string,
  channel: stream.channelTitle,
  title: stream.title,
  state: stream.state as "live" | "upcoming",
  startUTC: stream.actualStartUTC ?? stream.scheduledStartUTC,
  playable: playsIn(stream, country),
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
  const stored = (await storedLive().catch(() => null))?.streams.find((stream) => stream.videoId === videoId)
  if (!stored || !showable(stored)) return { blocked: "gone" }
  if (!playsIn(stored, country)) return { blocked: "region" }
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
  return (await storedLive().catch(() => null))?.at ?? null
}
