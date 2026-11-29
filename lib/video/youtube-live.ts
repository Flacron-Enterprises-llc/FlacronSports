// Official live streams from the approved YouTube channels (streaming plan, option B).
//
// Only the scheduled job calls YouTube. Each run reads the recent uploads of half the
// approved channels, so every channel is checked about every 30 minutes, and asks for the
// live state of anything new or still on air. That is about 50 quota units a run, roughly
// 5,000 of the free 10,000 a day. Visitors read what the job stored.
//
// A stream is shown on a game only when all of these hold: the channel is on the approved
// list, the owner allows embedding, the video is public, YouTube says it is live or about
// to be, and the stream names both sides and starts near the game's start. Anything less
// waits for a person in admin. A person can also reject a stream or tie one to a game.

import { APPROVED_CHANNELS } from "./channels"
import type { SportEvent } from "@/lib/sports/types"

const API = "https://www.googleapis.com/youtube/v3"
const TIMEOUT_MS = 8000
const DAY_MS = 86_400_000
/** Channel ids and upload lists change rarely. */
export const CHANNELS_FRESH_MS = 7 * DAY_MS
/** How far back an upload can be and still be a stream that is on now or scheduled. */
const RECENT_MS = 3 * DAY_MS
/** Videos per channel read from its uploads. A channel rarely schedules more at once. */
const UPLOADS_PER_CHANNEL = 8
/** A stream usually opens before the start and a game runs on after it. */
const OPENS_BEFORE_MS = 2 * 3_600_000
const OPENS_AFTER_MS = 90 * 60_000
/** Ended streams are kept a while so the admin list shows what just finished. */
const KEEP_ENDED_MS = 6 * 3_600_000

export type StreamState = "live" | "upcoming" | "ended" | "unavailable"
export type StreamDecision = "auto" | "approved" | "rejected" | "pending"

export interface ChannelInfo {
  handle: string
  id: string
  uploads: string
  title: string
}

export interface LiveStreamRecord {
  videoId: string
  handle: string
  channelTitle: string
  title: string
  state: StreamState
  scheduledStartUTC: string | null
  actualStartUTC: string | null
  /** ISO country codes from YouTube. A viewer outside `allowed` or inside `blocked` cannot play it. */
  regionAllowed: string[] | null
  regionBlocked: string[] | null
  embeddable: boolean
  checkedAt: string
  /** Game this stream was tied to, by the rule or by a person. */
  matchId: string | null
  decision: StreamDecision
  /** Why the rule did or did not tie it, for the admin list. */
  note: string
}

export interface LiveStore {
  streams: LiveStreamRecord[]
  /** Index into the channel list where the next run starts. */
  cursor: number
  at: number
}

export interface StreamReview {
  decision: "approved" | "rejected"
  matchId: string | null
  reviewer: string
  reason: string
  at: string
}

export function youtubeKey(): string | null {
  return process.env.YOUTUBE_API_KEY?.trim() || null
}

/** Errors never carry the request address, because the key travels in it. */
async function call<T>(path: string, params: Record<string, string>, key: string, fetcher: typeof fetch): Promise<T> {
  const query = new URLSearchParams({ ...params, key })
  let response: Response
  try {
    response = await fetcher(`${API}/${path}?${query}`, { cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) })
  } catch {
    throw new Error(`YouTube ${path} did not answer`)
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: { errors?: { reason?: string }[] } } | null
    throw new Error(`YouTube ${path} responded ${response.status} ${body?.error?.errors?.[0]?.reason ?? ""}`.trim())
  }
  return (await response.json()) as T
}

/** One unit per channel. Handles that YouTube does not know are left out and logged. */
export async function resolveChannels(handles: string[], key: string, fetcher: typeof fetch = fetch): Promise<ChannelInfo[]> {
  const found: ChannelInfo[] = []
  for (const handle of handles) {
    const body = await call<{ items?: { id: string; snippet?: { title?: string }; contentDetails?: { relatedPlaylists?: { uploads?: string } } }[] }>(
      "channels",
      { part: "snippet,contentDetails", forHandle: `@${handle}` },
      key,
      fetcher,
    ).catch((error: Error) => {
      console.error("YouTube channel not resolved", handle, error.message)
      return null
    })
    const item = body?.items?.[0]
    const uploads = item?.contentDetails?.relatedPlaylists?.uploads
    if (item && uploads) found.push({ handle, id: item.id, uploads, title: item.snippet?.title ?? handle })
  }
  return found
}

export interface VideoItem {
  id: string
  snippet?: { title?: string; channelId?: string; channelTitle?: string; liveBroadcastContent?: string; publishedAt?: string }
  status?: { embeddable?: boolean; privacyStatus?: string }
  contentDetails?: { regionRestriction?: { allowed?: string[]; blocked?: string[] } }
  liveStreamingDetails?: { scheduledStartTime?: string; actualStartTime?: string; actualEndTime?: string }
}

/** Fifty ids per call, one unit each. */
async function videoDetails(ids: string[], key: string, fetcher: typeof fetch): Promise<VideoItem[]> {
  const items: VideoItem[] = []
  for (let index = 0; index < ids.length; index += 50) {
    const body = await call<{ items?: VideoItem[] }>("videos", { part: "snippet,status,contentDetails,liveStreamingDetails", id: ids.slice(index, index + 50).join(","), maxResults: "50" }, key, fetcher)
    items.push(...(body.items ?? []))
  }
  return items
}

/** Recent uploads of one channel: one unit. */
async function recentUploads(channel: ChannelInfo, key: string, fetcher: typeof fetch, now: number): Promise<string[]> {
  const body = await call<{ items?: { contentDetails?: { videoId?: string; videoPublishedAt?: string }; snippet?: { publishedAt?: string } }[] }>(
    "playlistItems",
    { part: "contentDetails,snippet", playlistId: channel.uploads, maxResults: String(UPLOADS_PER_CHANNEL) },
    key,
    fetcher,
  )
  return (body.items ?? []).flatMap((item) => {
    const id = item.contentDetails?.videoId
    // A scheduled stream is listed when it is created, so its upload time can be days old.
    const at = Date.parse(item.contentDetails?.videoPublishedAt ?? item.snippet?.publishedAt ?? "")
    return id && (!Number.isFinite(at) || now - at <= RECENT_MS) ? [id] : []
  })
}

function stateOf(item: VideoItem): StreamState {
  const content = item.snippet?.liveBroadcastContent
  if (item.status?.privacyStatus && item.status.privacyStatus !== "public") return "unavailable"
  if (content === "live") return "live"
  if (content === "upcoming") return "upcoming"
  return item.liveStreamingDetails ? "ended" : "unavailable"
}

export function readVideo(item: VideoItem, handle: string, now: Date): Omit<LiveStreamRecord, "matchId" | "decision" | "note"> | null {
  // An ordinary upload is not a stream and never becomes one.
  if (!item.liveStreamingDetails) return null
  return {
    videoId: item.id,
    handle,
    channelTitle: item.snippet?.channelTitle ?? handle,
    title: item.snippet?.title ?? "",
    state: stateOf(item),
    scheduledStartUTC: item.liveStreamingDetails.scheduledStartTime ?? null,
    actualStartUTC: item.liveStreamingDetails.actualStartTime ?? null,
    regionAllowed: item.contentDetails?.regionRestriction?.allowed ?? null,
    regionBlocked: item.contentDetails?.regionRestriction?.blocked ?? null,
    embeddable: item.status?.embeddable === true,
    checkedAt: now.toISOString(),
  }
}

// ---------- Tying a stream to a game ----------

const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
/** Words a club adds or leaves off. Women, U19, II and the like stay: they name a different side. */
const FILLER = new Set(["fc", "cf", "sc", "afc", "ac", "as", "cd", "club", "de", "the", "football", "futbol", "calcio", "sporting", "cricket", "rugby", "basketball", "bc"])

export function nameWords(name: string): string[] {
  return fold(name)
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N} ]/gu, " ")
    .split(/\s+/)
    .filter((word) => word && !FILLER.has(word))
}

/** First words that several clubs share, so alone they never name one. */
const SHARED_FIRST = new Set(["real", "atletico", "athletic", "atlético", "deportivo", "sporting", "racing", "union", "united", "city", "inter", "olympique", "dynamo", "dinamo", "manchester", "red", "new", "san", "santa", "st", "saint", "royal", "young", "universidad", "club", "cs", "ca", "ud", "sd", "rc", "fk", "sk", "nk", "hc", "vc", "kk"])

/**
 * The side's words together and in order in the title, or, for a longer name, its first word
 * when that word is the club's own: titles write "Vélez" for "Velez Sarsfield". A shared first
 * word such as "Real" never counts alone, so "Real Madrid" is not found in "Atletico Madrid".
 */
export function namesSide(title: string, side: string): boolean {
  const words = nameWords(side)
  if (words.length === 0) return false
  const text = ` ${nameWords(title).join(" ")} `
  if (text.includes(` ${words.join(" ")} `)) return true
  const [first] = words
  return words.length > 1 && first.length >= 4 && !SHARED_FIRST.has(first) && text.includes(` ${first} `)
}

const startOf = (stream: Pick<LiveStreamRecord, "scheduledStartUTC" | "actualStartUTC">) => Date.parse(stream.actualStartUTC ?? stream.scheduledStartUTC ?? "")

/** A game the stream can be tied to by rule, or null with the reason. */
export function matchStream(stream: Pick<LiveStreamRecord, "title" | "scheduledStartUTC" | "actualStartUTC">, events: SportEvent[]): { matchId: string | null; note: string } {
  const start = startOf(stream)
  if (!Number.isFinite(start)) return { matchId: null, note: "no start time" }
  const named = events.filter((event) => event.participants.length === 2 && event.participants.every((side) => side.name && side.name !== "TBD" && namesSide(stream.title, side.name)))
  if (named.length === 0) return { matchId: null, note: "no game names both sides" }
  const timed = named.filter((event) => {
    const kickoff = Date.parse(event.scheduledStartUTC ?? "")
    return Number.isFinite(kickoff) && start >= kickoff - OPENS_BEFORE_MS && start <= kickoff + OPENS_AFTER_MS
  })
  if (timed.length === 0) return { matchId: null, note: "sides match but the start time does not" }
  if (timed.length > 1) return { matchId: null, note: "more than one game fits" }
  return { matchId: timed[0].id, note: "both sides and start time match" }
}

/** A person's decision always wins over the rule. */
export function decide(record: Omit<LiveStreamRecord, "matchId" | "decision" | "note">, events: SportEvent[], review: StreamReview | undefined): LiveStreamRecord {
  if (review?.decision === "rejected") return { ...record, matchId: review.matchId, decision: "rejected", note: `rejected: ${review.reason}` }
  if (review?.decision === "approved") return { ...record, matchId: review.matchId, decision: "approved", note: `approved: ${review.reason}` }
  if (!record.embeddable) return { ...record, matchId: null, decision: "pending", note: "the owner does not allow embedding" }
  const { matchId, note } = matchStream(record, events)
  return { ...record, matchId, decision: matchId ? "auto" : "pending", note }
}

/** What a member may be shown: tied to a game, cleared, embeddable and on air or about to be. */
export function showable(stream: LiveStreamRecord): boolean {
  return (stream.decision === "auto" || stream.decision === "approved") && Boolean(stream.matchId) && stream.embeddable && (stream.state === "live" || stream.state === "upcoming")
}

/** Region rules as YouTube states them. An unknown country plays, and YouTube's player has the last word. */
export function playsIn(stream: Pick<LiveStreamRecord, "regionAllowed" | "regionBlocked">, country: string | null): boolean {
  if (!country) return true
  const code = country.toUpperCase()
  if (stream.regionBlocked?.includes(code)) return false
  if (stream.regionAllowed && !stream.regionAllowed.includes(code)) return false
  return true
}

/** Channels for this run: half the list, turning so each is read every second run. */
export function channelsForRun(channels: ChannelInfo[], cursor: number): { pick: ChannelInfo[]; next: number } {
  if (channels.length === 0) return { pick: [], next: 0 }
  const size = Math.ceil(channels.length / 2)
  const start = cursor % channels.length
  const pick = [...channels.slice(start), ...channels.slice(0, start)].slice(0, size)
  return { pick, next: (start + size) % channels.length }
}

export interface SweepDeps {
  key: string
  channels: ChannelInfo[]
  previous: LiveStore | null
  events: SportEvent[]
  reviews: Record<string, StreamReview>
  now: Date
  fetcher?: typeof fetch
}

/** One job run. Streams already known are re-read every run, so one that ends leaves quickly. */
export async function sweep({ key, channels, previous, events, reviews, now, fetcher = fetch }: SweepDeps): Promise<{ store: LiveStore; read: number; failed: number }> {
  const { pick, next } = channelsForRun(channels, previous?.cursor ?? 0)
  const handleById = new Map<string, string>()
  let failed = 0
  for (const channel of pick) {
    const ids = await recentUploads(channel, key, fetcher, now.getTime()).catch((error: Error) => {
      failed++
      console.error("YouTube uploads not read", channel.handle, error.message)
      return []
    })
    for (const id of ids) handleById.set(id, channel.handle)
  }
  const keep = (previous?.streams ?? []).filter((stream) => stream.state === "live" || stream.state === "upcoming" || reviews[stream.videoId])
  for (const stream of keep) if (!handleById.has(stream.videoId)) handleById.set(stream.videoId, stream.handle)
  // Reviewed streams are always read again, so a person's choice keeps current state.
  // Only recent reviews: an old review of a finished stream must not cost a call every run.
  for (const [id, review] of Object.entries(reviews)) if (!handleById.has(id) && now.getTime() - Date.parse(review.at) < RECENT_MS) handleById.set(id, "")

  const items = await videoDetails([...handleById.keys()], key, fetcher)
  // The channel is checked by its id, which a title or a re-upload cannot imitate.
  const approvedById = new Map(channels.filter((channel) => APPROVED_CHANNELS.has(channel.handle)).map((channel) => [channel.id, channel.handle]))
  const fresh = new Map<string, LiveStreamRecord>()
  for (const item of items) {
    const handle = approvedById.get(item.snippet?.channelId ?? "")
    if (!handle) continue
    const record = readVideo(item, handle, now)
    if (!record) continue
    fresh.set(item.id, decide(record, events, reviews[item.id]))
  }
  // Read before and missing now: deleted or made private. Ended ones stay a few hours for admin.
  const carried = (previous?.streams ?? []).filter((stream) => !fresh.has(stream.videoId) && stream.state === "ended" && now.getTime() - Date.parse(stream.checkedAt) < KEEP_ENDED_MS)
  const streams = [...fresh.values(), ...carried].filter((stream) => stream.state !== "ended" || now.getTime() - startOf(stream) < DAY_MS)
  return { store: { streams, cursor: next, at: now.getTime() }, read: pick.length, failed }
}

/** Fresh state for one video, at the moment a member presses play. One unit. */
export async function checkVideo(videoId: string, key: string, fetcher: typeof fetch = fetch): Promise<VideoItem | null> {
  const [item] = await videoDetails([videoId], key, fetcher).catch(() => [])
  return item ?? null
}

export { stateOf as liveStateOf }
