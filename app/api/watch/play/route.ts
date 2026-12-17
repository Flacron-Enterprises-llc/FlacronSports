import { NextResponse } from "next/server"
import { apiErrorResponse } from "@/lib/api-auth"
import { requireMember } from "@/lib/billing/require-plan"
import { clipPlayer, viewingFor } from "@/lib/video/catalog"
import { streamPlayer } from "@/lib/video/live-streams"
import { TWITCH_ID } from "@/lib/video/twitch"

export const dynamic = "force-dynamic"

// The client sends only an id, so it can never choose what gets embedded.
// A match is checked again here, uncached, because a video can be removed after listing.
export async function GET(request: Request) {
  try {
    await requireMember(request, "watch-play", 60)
  } catch (error) {
    return apiErrorResponse(error)
  }
  const params = new URL(request.url).searchParams
  const clip = params.get("clip")
  if (clip !== null) {
    if (!/^[0-9a-f]{16}$/.test(clip)) return NextResponse.json({ error: "Invalid clip" }, { status: 400 })
    const embedUrl = await clipPlayer(clip)
    return NextResponse.json({ video: embedUrl ? { embedUrl } : null, checkedAt: new Date().toISOString() })
  }
  const stream = params.get("stream")
  if (stream !== null) {
    if (!/^[\w-]{11}$/.test(stream) && !TWITCH_ID.test(stream)) return NextResponse.json({ error: "Invalid stream" }, { status: 400 })
    const result = await streamPlayer(stream, request.headers.get("cloudfront-viewer-country"))
    return NextResponse.json({ video: "embedUrl" in result ? { embedUrl: result.embedUrl, ...(TWITCH_ID.test(stream) ? {} : { youtubeId: stream }) } : null, blocked: "blocked" in result ? result.blocked : null, checkedAt: new Date().toISOString() })
  }
  const match = params.get("match") ?? ""
  if (!/^tsdb-\d{1,12}$/.test(match)) return NextResponse.json({ error: "Invalid match" }, { status: 400 })
  const { video } = await viewingFor(match, request.headers.get("cloudfront-viewer-country"), true)
  return NextResponse.json({
    video: video ? { ...video, embedUrl: `https://www.youtube-nocookie.com/embed/${video.youtubeId}?rel=0&autoplay=1` } : null,
    checkedAt: new Date().toISOString(),
  })
}
