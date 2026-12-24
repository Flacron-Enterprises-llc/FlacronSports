import { SOCIAL_LINKS } from "@/lib/site"
import { SocialIcon } from "./social-icons"

const tones = {
  band: "size-10 rounded-lg border border-white/15 bg-white/[0.04] text-white/75 hover:-translate-y-0.5 hover:border-white/30 hover:bg-white/10 hover:text-white",
  plain: "size-9 rounded-lg border border-line text-ink-3 hover:-translate-y-0.5 hover:text-ink",
} as const

/** The full official Flacron Enterprises social set. Every footer variant renders this, so no route misses a profile. */
export function SocialLinks({ label, labelFor, tone = "band", className = "flex flex-wrap gap-2" }: { label: string; labelFor: (name: string) => string; tone?: keyof typeof tones; className?: string }) {
  return (
    <ul className={className} aria-label={label}>
      {SOCIAL_LINKS.map((social) => (
        <li key={social.id}>
          <a
            href={social.href}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={labelFor(social.label)}
            className={`inline-flex items-center justify-center transition-[color,background-color,border-color,transform] duration-200 ${tones[tone]}`}
          >
            <SocialIcon id={social.id} className={tone === "plain" ? "size-4" : undefined} />
          </a>
        </li>
      ))}
    </ul>
  )
}
