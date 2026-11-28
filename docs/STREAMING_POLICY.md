# Streaming and video policy

FlacronSport has no broadcast rights. This file sets what video the site may show, how a source is approved, and what a member sees when nothing can be played. It follows D-030 and D-031 in `DECISIONS.md`.

## The five kinds of video

| Kind | Meaning | On the site today |
|---|---|---|
| Authorized live stream | A live picture we may embed: an approved official channel's own YouTube stream with embedding on, or a ScoreBat stream entry | Official YouTube streams, cleared by rule or by staff (below); ScoreBat football stream entries |
| Official external live | A rights holder's own watch page, no embed permission | Not shown as a link yet. TV listings name broadcasters by country instead |
| Official highlights | Highlights published by the league, club or rights holder | YouTube's player, approved channels only; ScoreBat clips |
| Replay | A full or condensed match published by its rights holder | None |
| No video | Nothing verified | "No authorized video source is available for this event" |

Highlights and replays are never labelled live. A TV listing never implies the game can be watched on FlacronSport.

## What is never done

- No pirate or unofficial streams, and no searching for them.
- No extracting HLS, DASH or M3U8 addresses, no DRM workarounds, no geoblock workarounds.
- No framing a provider's consumer website (DAZN, FIFA+, UEFA.tv, OneFootball and others) unless its terms say so in writing.
- No rehosting or re-encoding anyone's video.
- No "Watch live" button without a verified, approved stream behind it.

## How a source gets approved

1. The publisher is identified (channel or account, not a single video).
2. The publisher is the league, federation, club, tournament or a broadcaster holding rights for that competition.
3. The publisher allows embedding, and the provider's terms allow third-party embedding.
4. The video is tied to the right game (competition, sides, date).
5. Territory stays with the provider's player. FlacronSport does not decide where a video may play.
6. A person records the decision and the reason.

Steps 1 to 3 are a code list (`APPROVED_CHANNELS` in `lib/video/channels.ts`), checked by YouTube channel id. Unlisted channels are left out and logged for review. Playback is checked again when a member presses play (`/api/watch/play`).

### Official live streams (built 2026-11-29)

The job reads the approved channels' recent uploads through the YouTube Data API and keeps streams that are live or scheduled. A stream is shown on a game by rule only if the title names both sides of exactly one game and it starts between 2 hours before and 90 minutes after kick-off. Everything else waits in Admin → Live streams. Staff can tie a stream to a game (only from an approved channel, only if embedding is on) or reject one; each decision is audited. A rejected stream never shows. At play time the stream is checked again with YouTube, the viewer's country is checked against YouTube's region rules, and the player starts muted.

A search result is not permission. An "embeddable" flag is not permission either: it shows the uploader allows embedding, not that the uploader owns the rights.

## Player behaviour

- The provider's own player, at 16:9, loaded only when the member presses play.
- No autoplay with sound.
- If the provider refuses (removed, private, region-blocked, embedding off), the member sees that it cannot be played here, with no retry loop.
- Spoiler mode hides thumbnails and titles that reveal a result.

## Not built yet, and what it needs

| Item | Needs |
|---|---|
| Admin-managed channel registry with history (replacing the code list) | Firestore collection, admin screen, audit log entries. Engineering only |
| Stream records and review queue | Built for YouTube streams (Admin → Live streams) |
| "Watch on official provider" links | A list of official watch pages per competition and territory, confirmed by the owner |
| Licensed broadcasts beyond official free streams (plan options A, C, D) | A rights deal or partner league, and a streaming service such as Cloudflare Stream. Until then only official free streams and ScoreBat entries show |

## Owner decisions open

1. Whether a paid wall around YouTube and ScoreBat embeds is allowed by their terms (D-034).
2. Review of the approved channel list.
3. Playback tests from target countries.
