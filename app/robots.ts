import type { MetadataRoute } from "next"

const PRIVATE = ["/app", "/signin", "/signup", "/forgot-password", "/verify-email", "/auth/"]

export default function robots(): MetadataRoute.Robots {
  const base = process.env.APP_BASE_URL || "https://flacronsport.com"
  // Azure/IBM mirrors are copies of flacronsport.com: crawlers index the primary only.
  if (process.env.SITE_MIRROR === "true") return { rules: { userAgent: "*", disallow: "/" }, sitemap: `${base}/sitemap.xml` }
  return {
    rules: { userAgent: "*", allow: "/", disallow: ["/api/", ...PRIVATE.flatMap((path) => [path, `/fr${path}`])] },
    sitemap: `${base}/sitemap.xml`,
  }
}
