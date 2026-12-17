"use client"

import { useState } from "react"
import Link from "next/link"
import { Radio } from "lucide-react"
import { btn, EmptyState, Notice } from "@/components/site/states"
import { authFetch } from "@/lib/auth-fetch"
import { useLocale } from "@/lib/use-locale"
import type { LiveStreamRecord } from "@/lib/video/youtube-live"
import { CARD, FIELD, ReasonField, Status, useAdminData, useWhen } from "./shared"

interface StreamsReply {
  configured: boolean
  readAt: string | null
  streams: LiveStreamRecord[]
}

/** Official YouTube streams found by the job: what the rule tied, what waits, and a manual tie. */
export function StreamsTab() {
  const { t, href } = useLocale()
  const copy = t.admin.streams
  const when = useWhen()
  const { data, failed, load } = useAdminData<StreamsReply>("/api/admin/streams")
  const [reason, setReason] = useState("")
  const [video, setVideo] = useState("")
  const [matchId, setMatchId] = useState("")
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const review = async (body: { video: string; decision: "approved" | "rejected"; matchId: string | null }) => {
    if (reason.trim().length < 3) return setNotice(t.admin.reasonRequired)
    setBusy(true)
    const response = await authFetch("/api/admin/streams", { method: "POST", body: JSON.stringify({ ...body, reason }) }).catch(() => null)
    const reply = (await response?.json().catch(() => null)) as { error?: { message?: string } | string; note?: string } | null
    setBusy(false)
    const message = typeof reply?.error === "string" ? reply.error : reply?.error?.message
    setNotice(response?.ok ? `${t.admin.done} ${reply?.note ?? ""}` : (message ?? t.admin.actionFailed))
    if (response?.ok) load()
  }

  const button = btn("outline", "sm")
  return (
    <div className="space-y-4">
      <Status failed={failed} loaded={Boolean(data)} onRetry={load} />
      {data && !data.configured && <Notice>{copy.notConfigured}</Notice>}
      {data?.readAt && <p className="text-sm text-ink-2">{copy.lastRead.replace("{time}", when(data.readAt))}</p>}
      <p className="text-sm leading-6 text-ink-2">{copy.rule}</p>
      <ReasonField value={reason} onChange={setReason} />
      {notice && <Notice role="status">{notice}</Notice>}

      <form
        className={`${CARD} grid gap-3 sm:grid-cols-[1fr_12rem_auto] sm:items-end`}
        onSubmit={(event) => {
          event.preventDefault()
          void review({ video, decision: "approved", matchId: matchId.trim() || null })
        }}
      >
        <label className="block text-sm font-medium text-ink">{copy.videoField}<input className={`mt-1 ${FIELD} w-full`} value={video} onChange={(e) => setVideo(e.target.value)} placeholder="https://www.youtube.com/watch?v=…" /></label>
        <label className="block text-sm font-medium text-ink">{copy.matchField}<input className={`mt-1 ${FIELD} w-full`} value={matchId} onChange={(e) => setMatchId(e.target.value)} placeholder="tsdb-1234567" /></label>
        <button type="submit" disabled={busy || !video.trim() || !matchId.trim()} className={btn("navy", "md")}>{copy.tie}</button>
      </form>

      {data?.streams.length === 0 && <EmptyState compact icon={<Radio aria-hidden />} title={copy.none} />}
      <ul className="space-y-3">
        {data?.streams.map((stream) => (
          <li key={stream.videoId} className={CARD}>
            <p className="flex flex-wrap items-center gap-2 text-xs font-semibold uppercase tracking-wide text-ink-2">
              <span className={stream.state === "live" ? "text-live" : undefined}>{copy.states[stream.state]}</span>
              <span>· {copy.decisions[stream.decision]}</span>
              <span>· {stream.channelTitle}</span>
            </p>
            <a href={stream.handle.startsWith("twitch:") ? `https://www.twitch.tv/${stream.handle.slice(7)}` : `https://www.youtube.com/watch?v=${stream.videoId}`} target="_blank" rel="noreferrer" className="mt-1 block text-sm font-semibold text-ink underline-offset-2 hover:underline">{stream.title || stream.videoId}</a>
            <p className="mt-1 text-xs text-ink-2">
              {(stream.actualStartUTC ?? stream.scheduledStartUTC) && when((stream.actualStartUTC ?? stream.scheduledStartUTC) as string)}
              {!stream.embeddable && ` · ${copy.noEmbed}`}
              {` · ${stream.note}`}
            </p>
            {stream.matchId && <Link href={href(`/app/match/${stream.matchId}`)} className="mt-1 inline-block text-sm text-hot-text underline">{copy.game} {stream.matchId}</Link>}
            <div className="mt-3 flex flex-wrap gap-2">
              {stream.decision !== "rejected" && <button type="button" disabled={busy} className={button} onClick={() => void review({ video: stream.videoId, decision: "rejected", matchId: stream.matchId })}>{copy.reject}</button>}
              {stream.matchId && stream.decision !== "approved" && stream.decision !== "auto" && <button type="button" disabled={busy} className={button} onClick={() => void review({ video: stream.videoId, decision: "approved", matchId: stream.matchId })}>{copy.approve}</button>}
              {!stream.matchId && <button type="button" className={button} onClick={() => { setVideo(stream.videoId); setNotice(copy.fillGame) }}>{copy.useAbove}</button>}
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}
