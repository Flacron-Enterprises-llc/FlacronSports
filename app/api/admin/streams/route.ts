import { NextResponse } from "next/server"
import { z } from "zod"
import { ApiError, apiErrorResponse, requireRole } from "@/lib/api-auth"
import { audit } from "@/lib/audit"
import { rateLimit } from "@/lib/rate-limit"
import { getEvent, readSnapshot } from "@/lib/sports/service"
import { youtubeId } from "@/lib/video/catalog"
import { allStreamsForAdmin, lastLiveRead, saveReview } from "@/lib/video/live-streams"
import { checkVideo, youtubeKey } from "@/lib/video/youtube-live"
import type { ChannelInfo } from "@/lib/video/youtube-live"
import { TWITCH_ID } from "@/lib/video/twitch"

export const dynamic = "force-dynamic"
export const runtime = "nodejs"

const schema = z.object({
  /** A stream already listed, or any YouTube address for a stream a person found. */
  video: z.string().trim().min(6).max(300),
  decision: z.enum(["approved", "rejected"]),
  matchId: z.string().regex(/^(tsdb|cd)-[\w-]{1,60}$/).nullable(),
  reason: z.string().trim().min(3).max(500),
})

export async function GET(request: Request) {
  try {
    await requireRole(request, "admin")
    const [streams, at] = await Promise.all([allStreamsForAdmin(), lastLiveRead()])
    return NextResponse.json({ configured: Boolean(youtubeKey()), readAt: at ? new Date(at).toISOString() : null, streams })
  } catch (error) {
    return apiErrorResponse(error)
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireRole(request, "admin")
    rateLimit(`admin-streams:${user.uid}`, 30, 60_000)
    const parsed = schema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) throw new ApiError(400, "invalid_request", "A video, a decision, a game for an approval and a reason are required")
    const { video, decision, matchId, reason } = parsed.data
    const twitch = TWITCH_ID.test(video)
    const id = twitch || /^[\w-]{11}$/.test(video) ? video : youtubeId(video)
    if (!id) throw new ApiError(400, "invalid_video", "That is not a YouTube video address")

    if (decision === "approved") {
      if (!matchId) throw new ApiError(400, "match_required", "Choose the game this stream shows")
      if (!(await getEvent(matchId).catch(() => null))) throw new ApiError(404, "match_not_found", "No game has that id")
      if (twitch) {
        // A Twitch stream is listed only from an approved channel, so it must be one already read.
        if (!(await allStreamsForAdmin()).some((stream) => stream.videoId === id)) throw new ApiError(404, "video_not_found", "That Twitch stream is not in the list")
      } else {
        const key = youtubeKey()
        if (!key) throw new ApiError(503, "not_configured", "YouTube is not connected")
        // A person can tie a stream to a game, but never clear a channel that is not on the list.
        const item = await checkVideo(id, key)
        const channels = ((await readSnapshot("youtube/channels"))?.data as { channels?: ChannelInfo[] } | undefined)?.channels ?? []
        if (!item) throw new ApiError(404, "video_not_found", "YouTube does not list that video")
        if (!item.liveStreamingDetails) throw new ApiError(400, "not_a_stream", "That video is not a live stream")
        if (!channels.some((channel) => channel.id === item.snippet?.channelId)) throw new ApiError(400, "channel_not_approved", "That channel is not on the approved list")
        if (item.status?.embeddable !== true) throw new ApiError(400, "not_embeddable", "The channel does not allow this stream to be embedded")
      }
    }

    await saveReview(id, { decision, matchId, reviewer: user.uid, reason, at: new Date().toISOString() })
    await audit("stream.reviewed", user.uid, { videoId: id, decision, matchId, reason })
    return NextResponse.json({ ok: true, videoId: id, note: "Takes effect on the next scheduled run, within 15 minutes." })
  } catch (error) {
    return apiErrorResponse(error)
  }
}
