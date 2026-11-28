import { cookies } from "next/headers"
import { DashboardHome } from "@/components/dashboard/dashboard-home"
import { MemberDataPending } from "@/components/dashboard/member-data-pending"
import { listPublishedReports } from "@/lib/content/reports"
import { TIME_ZONE_COOKIE, validZone } from "@/lib/local-day"
import { pageContext, titled, type LocaleParams } from "@/lib/page-context"
import { dashboardFeed, localDayFeed, memberFollowing } from "@/lib/sports/local-feed"

export const dynamic = "force-dynamic"
export const generateMetadata = titled((t) => t.dash.dashboard)

export default async function DashboardPage({ params }: LocaleParams) {
  const { locale } = await pageContext(params)
  // The member's own day, as on Scores, so the day's games match the date in the greeting.
  const zone = validZone(decodeURIComponent((await cookies()).get(TIME_ZONE_COOKIE)?.value ?? ""))
  const [day, following, { state, reports }] = await Promise.all([localDayFeed({ zone }), memberFollowing(), listPublishedReports(locale, 30)])
  if (day.state === "withheld" || state === "withheld") return <MemberDataPending />
  const { feed, totals } = dashboardFeed(day, following)
  const teasers = reports.slice(0, 30).map(({ id, slug, title, competition, participants, publishedAt }) => ({ id, slug, title, competition, participants, publishedAt }))
  return <DashboardHome feed={feed} totals={totals} reports={teasers} />
}
