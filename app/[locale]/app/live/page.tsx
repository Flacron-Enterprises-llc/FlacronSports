import { redirect } from "next/navigation"
import { pageContext } from "@/lib/page-context"
import { enabledSports } from "@/lib/sports/service"

/**
 * The live centre is the Live tab of Scores: one list, one set of filters, one refresh.
 * This address exists so a shared or typed /app/live link lands there instead of a not-found page.
 */
export default async function LivePage({ params, searchParams }: { params: Promise<{ locale: string }>; searchParams: Promise<{ sport?: string }> }) {
  const { href } = await pageContext(params)
  const { sport } = await searchParams
  const query = new URLSearchParams({ status: "live" })
  if (enabledSports().some((item) => item.id === sport)) query.set("sport", sport as string)
  redirect(href(`/app/scores?${query}`))
}
