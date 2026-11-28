import { cookies } from "next/headers"
import { Star } from "lucide-react"
import { MyTeams } from "@/components/account/my-teams"
import { MemberDataPending } from "@/components/dashboard/member-data-pending"
import { AppPage, PageHeader } from "@/components/site/states"
import { TIME_ZONE_COOKIE, validZone } from "@/lib/local-day"
import { pageContext, titled, type LocaleParams } from "@/lib/page-context"
import { isFollowed } from "@/lib/sports/following"
import { cardEvent, localDayFeed, memberFollowing } from "@/lib/sports/local-feed"

export const dynamic = "force-dynamic"
export const generateMetadata = titled((t) => t.myTeams.title, { robots: { index: false } })

export default async function MyTeamsPage({ params }: LocaleParams) {
  const { t } = await pageContext(params)
  const zone = validZone(decodeURIComponent((await cookies()).get(TIME_ZONE_COOKIE)?.value ?? ""))
  const [day, following] = await Promise.all([localDayFeed({ zone }), memberFollowing()])
  if (day.state === "withheld") return <MemberDataPending />
  // Only the member's own games are drawn here; the rest of the day stays on the server.
  const events = (following ? day.events.filter((event) => isFollowed(following, event)) : day.events).map(cardEvent)
  return (
    <AppPage width="md">
      <PageHeader title={t.myTeams.title} lead={t.myTeams.lead} icon={<Star aria-hidden />} />
      <MyTeams feed={{ ...day, events }} />
    </AppPage>
  )
}
