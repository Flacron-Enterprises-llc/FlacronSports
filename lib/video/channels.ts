// Official league, tour and rights-holder YouTube channels, by handle. The one list both
// highlights and live streams are drawn from.

/**
 * Official league, tour and rights-holder channels. A feed listing a video is not
 * permission to show it, so anything else is left out and logged for review.
 */
export const APPROVED_CHANNELS = new Set([
  "nba", "nfl", "nhl", "mlb", "wnba", "mls", "khl", "nbl", "basketballcl", "espncfb", "ufc", "pfl", "f1", "formula1", "motogp", "pgatour", "lpga", "atptour", "wta", "icc",
  "premierleague", "laliga", "laligaeasports", "bundesliga", "seriea", "ligue1", "uefa", "fifa", "cafonline", "concacaf", "conmebol",
  "tntsportsar", "tntsportsbr", "tntsportsuk", "espnfc", "espn", "skysports", "skysportsfootball", "skysportspremierleague", "beinsports", "dazn", "cbssportsgolazo", "nbcsports",
  // Added 2026-11-07 from the channels the feed really lists, each tied to its league or rights holder.
  // Football
  "theafchub", // Asian Football Confederation: AFC Champions League Elite and Two
  "ligaprofesional", // Argentine league, run by the AFA
  "aleagues", // Australian A-Leagues
  "usl", // United Soccer League
  "cplsoccer", // Canadian Premier League
  "theefl", // English Football League
  "laligahypermotion", // LaLiga's second division
  "ligabbvamx", // Liga MX
  "ligafutve", // Venezuelan league
  "ekstraklasa", // Polish league
  "jleagueinternational", // J.League
  "vsportsportugal", // Liga Portugal
  "bundesliga-at", // Austrian Bundesliga
  "prvaligats", // Slovenian league
  "winsportstv", // Colombian league rights holder through 2026; review when the contract ends
  "l1max_", // Peruvian Liga 1 rights holder
  "futvcr", // Costa Rican league rights holder, for its share of the clubs
  "tntsportscl", // Chilean league rights holder, to 2033
  "orangesportromania", // Romanian SuperLiga broadcaster; latest source undated, so review first
  "tntsportsfootball", // UK rights holder: UEFA Champions League, MotoGP
  // Basketball
  "euroleague", // EuroLeague Basketball
  "bkteurocup", // EuroCup, run by EuroLeague Basketball
  // American football
  "cfl", // Canadian Football League
  // Baseball
  "kbo1982", // Korean KBO League
  // Tennis
  "tennistv", // ATP Tour's own streaming service
  "rolandgarros", "wimbledon", "usopen", // The Grand Slams' own channels
  "mcrolexmasters", // Monte-Carlo Masters
  // Cricket
  "bigbash", // Cricket Australia's Big Bash League
  "windiescricket", // Cricket West Indies
  "foxcricket", // Fox Sports Australia, the Australian rights holder
  // Rugby
  "unitedrugbychampionship", // United Rugby Championship
  "rlwc2026", // Rugby League World Cup
  "prem-rugby", // Premiership Rugby
  "sixnationsrugby", // Six Nations
  // Volleyball
  "cevolleyball", // European Volleyball Confederation
  // Combat sports
  "daznboxing", // DAZN's boxing channel, rights holder for the cards it lists
  "nolimitboxingau", // No Limit Boxing, promoter of its own cards
  "tntfightsports", // TNT Sports, rights holder for UFC and boxing
  // Motorsport
  "tntsports", // UK rights holder: MotoGP, Premiership Rugby
])

export const handleOf = (authorUrl: string | null | undefined): string | null => authorUrl?.match(/youtube\.com\/@([\w.-]+)/i)?.[1]?.toLowerCase() ?? null

export function isApprovedChannel(authorUrl: string | null | undefined): boolean {
  const handle = handleOf(authorUrl)
  return Boolean(handle && APPROVED_CHANNELS.has(handle))
}
