// Watch filters per sport. Options are read from what Watch really holds, each one
// leaving out only its own filter, so every option offered returns something.

import { cricketFormat as readFormat } from "@/lib/sports/adapters/cricket"
import type { CricketFormat, SportEvent, SportId } from "@/lib/sports/types"

export type FacetKey = "competition" | "team" | "athlete" | "tournament" | "race" | "session" | "series" | "format"

export const SPORT_FACETS: Record<SportId, FacetKey[]> = {
  football: ["competition", "team"],
  basketball: ["competition", "team"],
  "american-football": ["competition", "team"],
  baseball: ["competition", "team"],
  "ice-hockey": ["competition", "team"],
  rugby: ["competition", "team"],
  volleyball: ["competition", "team"],
  cricket: ["competition", "series", "format", "team"],
  tennis: ["competition", "tournament", "athlete"],
  "combat-sports": ["competition", "athlete"],
  motorsport: ["competition", "race", "session"],
}

export const FACET_KEYS: FacetKey[] = ["competition", "team", "athlete", "tournament", "race", "session", "series", "format"]

export type FacetValues = Partial<Record<FacetKey, string[]>>
export type FacetChoice = Partial<Record<FacetKey, string>>

export interface WatchFacet {
  key: FacetKey
  options: string[]
}

export interface WatchItem<T> {
  value: T
  facets: FacetValues
  /** What the free search reads. */
  text: (string | null | undefined)[]
}

export const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim()

const CLIP_COUNTRIES: Record<string, string> = {
  england: "english", spain: "spanish", italy: "italian", germany: "german", france: "french", portugal: "portuguese",
  netherlands: "dutch", brazil: "brazilian", argentina: "argentinian", scotland: "scottish", turkey: "turkish", turkiye: "turkish",
  mexico: "mexican", poland: "polish", croatia: "croatian", japan: "japanese", cyprus: "cypriot",
}
const CLIP_CUPS = new Set(["champions league", "europa league", "conference league"])

/** Clips write "ENGLAND: Premier League" and "EUROPE: Champions League, League Stage" where fixtures write "English Premier League". */
export function competitionKey(name: string): string {
  const [prefix, rest] = fold(name).split(/:\s*/, 2)
  const stage = rest?.split(",")[0].trim()
  const cup = CLIP_CUPS.has(prefix) ? prefix : prefix === "europe" && stage && CLIP_CUPS.has(stage) ? stage : null
  const text = rest === undefined ? prefix : cup ? `uefa ${cup}` : `${CLIP_COUNTRIES[prefix] ?? prefix} ${rest}`
  // "ENGLAND: Championship" is "English League Championship", "CYPRUS: 1. Division" is "Cypriot First Division".
  return text
    .replace(/\b([1-4])\.\s*/g, (_, digit: string) => `${ORDINALS[Number(digit)]} `)
    .replace(/\bleague\b/g, " ")
    .replace(/\s+/g, "")
}

const ORDINALS = ["", "first", "second", "third", "fourth"]

const valueKey = (key: FacetKey, value: string) => (key === "competition" ? competitionKey(value) : fold(value))

function chosen<T>(item: WatchItem<T>, choice: FacetChoice, skip?: FacetKey): boolean {
  return FACET_KEYS.every((key) => {
    const wanted = choice[key]
    if (!wanted || key === skip) return true
    const target = valueKey(key, wanted)
    return (item.facets[key] ?? []).some((value) => valueKey(key, value) === target)
  })
}

export function matchesWatch<T>(item: WatchItem<T>, choice: FacetChoice, query = ""): boolean {
  const needle = fold(query)
  return chosen(item, choice) && (!needle || item.text.some((text) => text && fold(text).includes(needle)))
}

/** Each filter's options are what is left with every other filter applied. */
export function buildFacets<T>(keys: FacetKey[], items: WatchItem<T>[], choice: FacetChoice, query = ""): WatchFacet[] {
  const needle = fold(query)
  const searched = needle ? items.filter((item) => item.text.some((text) => text && fold(text).includes(needle))) : items
  return keys.flatMap((key) => {
    const names = new Map<string, string>()
    for (const item of searched) {
      if (!chosen(item, choice, key)) continue
      for (const value of item.facets[key] ?? []) {
        if (!value.trim()) continue
        const id = valueKey(key, value)
        // Two spellings of one competition show once, by the fixtures' name rather than "COUNTRY: name".
        const held = names.get(id)
        if (!held || (held.includes(":") && !value.includes(":"))) names.set(id, value)
      }
    }
    return names.size > 0 ? [{ key, options: [...names.values()].sort((a, b) => a.localeCompare(b)) }] : []
  })
}

const BILATERAL = /international series|test match series|test championship/i

const FORMAT_NAMES: Record<CricketFormat, string> = { test: "Test", "first-class": "First-class", odi: "ODI", t20: "T20", hundred: "The Hundred" }

/** The adapter's reading of a league, so Watch and Scores agree on what a format is. */
export const cricketFormat = (competition: string): string | null => {
  const format = readFormat(competition)
  return format ? FORMAT_NAMES[format] : null
}

/** Internationals sit in one competition per format, so the two sides are what name a series. */
function cricketSeries(event: SportEvent): string | null {
  const sides = event.participants.map((item) => item.name.replace(/\s+cricket$/i, "")).filter((name) => name !== "TBD")
  return BILATERAL.test(event.competition.name) && sides.length === 2 ? [...sides].sort((a, b) => a.localeCompare(b)).join(" vs ") : null
}

const names = (event: SportEvent) => event.participants.map((item) => item.name).filter((name) => name && name !== "TBD")
const list = (value: string | null | undefined) => (value ? [value] : [])

/** A game yet to be drawn keeps "Tournament A vs B" as its title. Names of more than one word keep their particle. */
export function splitTennisTitle(title: string): { tournament: string; names: [string, string] } | null {
  const match = title.match(/^(.+?)\s+((?:(?:de|del|van|von|der|da|di|le|la)\s+)*\S+)\s+vs\.?\s+(.+)$/i)
  return match ? { tournament: match[1].trim(), names: [match[2].trim(), match[3].trim()] } : null
}

// Supercars write "Qualifying Race 31" and "Top 10 Shootout Race 31", each a session of that race.
const SESSION = /\s+((?:free\s+)?practice(?:\s+\d+)?|fp\d|(?:(?:sprint|top\s+\d+)\s+)?(?:qualifying|shootout)(?:\s+(?:race\s+)?\d+)?|superpole(?:\s+race)?|sprint(?:\s+race)?|(?:feature|reverse\s+grid)\s+race|warm[\s-]?up|race\s+\d+|hyperpole)$/i

/** Sessions add a word to the weekend's name, and the race itself carries the bare name. */
export function splitSession(name: string): { race: string; session: string } {
  const match = name.match(SESSION)
  if (match) return { race: name.slice(0, match.index).trim(), session: match[1].replace(/\s+/g, " ") }
  // MotoGP writes "Qatar GP" beside "Qatar Sprint Race", and its classes add their own name.
  return { race: name.replace(/\s+(?:GP|Moto[23E])$/i, "").trim(), session: "Race" }
}

export function eventFacets(event: SportEvent): FacetValues {
  const competition = [event.competition.name]
  switch (event.sportId) {
    case "tennis": {
      const split = event.participants.length === 0 && event.eventName ? splitTennisTitle(event.eventName) : null
      return { competition, tournament: list(split?.tournament ?? event.eventName), athlete: split ? split.names : names(event).flatMap((name) => name.split("/").map((part) => part.trim())) }
    }
    case "combat-sports":
      return { competition, athlete: names(event) }
    case "motorsport": {
      if (!event.eventName) return { competition }
      const { race, session } = splitSession(event.eventName)
      return { competition, race: [race], session: [session] }
    }
    case "cricket":
      return { competition, team: names(event), series: list(cricketSeries(event)), format: list(cricketFormat(event.competition.name)) }
    default:
      return { competition, team: names(event) }
  }
}

/** Clip titles read "Home - Away". A clip tied to a game uses the site's names, so a filter lists one name per club. */
export const clipFacets = (title: string, competition: string, game?: { competition: string; teams: string[] }): FacetValues => ({
  competition: list(game?.competition ?? competition),
  team: game?.teams ?? title.split(/\s+-\s+/).map((name) => name.trim()).filter(Boolean),
})
