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
  // Added 2026-11-29: federation, league and promoter channels that stream games live on
  // YouTube. Each handle was checked against YouTube's own channel search (name, verified
  // badge, audience), because a guessed handle can belong to someone else: @bcci is not the BCCI.
  // Cricket boards and leagues
  "pakistancricket", // Pakistan Cricket Board
  "officialenglandcricket", // England and Wales Cricket Board
  "cricketcomau", // Cricket Australia
  "nzctv", // New Zealand Cricket
  "cricketsatv", // Cricket South Africa
  "srilankacricket", // Sri Lanka Cricket
  "afghanistancricketboard", // Afghanistan Cricket Board
  "zimbabwecricket431", // Zimbabwe Cricket
  "cricketirelandlive", // Cricket Ireland
  "cricketscotlandtv", // Cricket Scotland
  "officialcplt20", // Caribbean Premier League
  "sa20_league", // SA20
  "ilt20official", // International League T20
  "mlc_network", // Major League Cricket
  // Basketball
  "fiba", // FIBA
  // Volleyball
  "volleyballworld", // Volleyball World, the FIVB's events company
  "legavolley", // Italian men's Serie A
  "legavolleyfemminile", // Italian women's Serie A
  // Rugby
  "worldrugby", // World Rugby
  "rugbyeuropeofficial", // Rugby Europe
  "investecchampionscup", // EPCR: Champions Cup and Challenge Cup
  "superrugbypacific", // Super Rugby Pacific
  "nrl", // National Rugby League
  "super_league", // Rugby league's Super League
  "top14", // Top 14
  // Ice hockey
  "iihf", // International Ice Hockey Federation
  "championshockeyleague", // Champions Hockey League
  // Baseball
  "wbsc", // World Baseball Softball Confederation
  // Football
  "indiansuperleague", // Indian Super League
  "spflofficial", // Scottish Professional Football League
  "nwslsoccer", // National Women's Soccer League
  "ofcfootball", // Oceania Football Confederation
  // Added 2026-11-29, same check: football rights holders and leagues that stream games live.
  "cazetv", // CazéTV, Brazilian rights holder that streams its matches live on YouTube
  "-saudiproleague", // Saudi Pro League
  "kleague", // K League
  "thaileagueofficial", // Thai League
  "indianfootball", // All India Football Federation: I-League, Indian Women's League
  "barclayswsl", // Women's Super League
  "ligaf_oficial", // Liga F, Spain's women's league
  "daznwomensfootball", // DAZN, UEFA Women's Champions League rights holder
  "wgolazo", // CBS Sports, rights holder for its women's football games
  "libertadores", // CONMEBOL Libertadores
  "legacalcioserieb", // Lega B, Italy's Serie B
  "kingsleagueofficial", // Kings League, which streams every game live
  "kingsleagueit", // Kings League Italy
  "_kingsworld", // Kings World Cup
  "ballerleagueuk", // Baller League UK, which streams every game live
  // American football
  "theufl", // United Football League
  // Combat sports
  "onechampionship", // ONE Championship, promoter of its own events
  "bkfc", // Bare Knuckle Fighting Championship
  "matchroomboxing", // Matchroom Boxing, promoter of its own cards
  "bellatormma", // Bellator
  // Motorsport
  "imsaofficial", // IMSA
  "fiawec", // FIA World Endurance Championship
  "fiaformulae", // Formula E
  "wrc", // FIA World Rally Championship
  "dtm", // DTM
  "worldsbk", // WorldSBK
  "nascar", // NASCAR
  "indycar", // IndyCar
  "gtworld", // SRO's GT World Challenge
  "supercars", // Supercars Championship
])

export const handleOf = (authorUrl: string | null | undefined): string | null => authorUrl?.match(/youtube\.com\/@([\w.-]+)/i)?.[1]?.toLowerCase() ?? null

export function isApprovedChannel(authorUrl: string | null | undefined): boolean {
  const handle = handleOf(authorUrl)
  return Boolean(handle && APPROVED_CHANNELS.has(handle))
}
