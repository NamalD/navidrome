# This fork

A personal fork of [navidrome/navidrome](https://github.com/navidrome/navidrome).
It adds features to Navidrome itself; they are written the way upstream code is (same structure, tests, lint), so
each could be offered upstream as a pull request.

## Branches

- `main` (default): upstream's latest release tag we have taken, plus our commits. Every push that changes more than
  Markdown files builds and deploys it.
- `master`: mirrors upstream's `master`. Don't commit to it.

Remotes in a checkout: `origin` is this fork, `upstream` is navidrome/navidrome.

## What is added

- **Custom web player UI.** Replaces `navidrome-music-player` in `Player.jsx` with a native `<audio>` controller
  (`useAudioController.js`) compatible with gapless playback and the DJ mixer, a floating detached frosted-glass player
  bar (`PlayerBar.jsx`, `ScrubberBar.jsx`, `VolumeControl.jsx`), a unified resizable `Queue | Lyrics` right drawer
  (`LyricsSidebar.jsx`, `QueuePanel.jsx`), a mobile mini-bar and expandable sheet (`MobilePlayer.jsx`), dynamic
  cover-art color extraction (`coverColor.js`, `useCoverPalette.js`) tinting the player bar, drawer, and album hero
  banner (`AlbumDetails.jsx`), a visual DJ transition HUD (`DjTransitionHud.jsx`) with mix-out scrubber zones, and a
  full-screen Now Playing Stage mode (`NowPlayingStage.jsx`) with an ambient cover-art mesh backdrop. A matte-charcoal
  **Studio Noir** theme (`ui/src/themes/studioNoir.js`) switches the app shell, split `Queue | Lyrics` inspector, docked
  player bar + integrated DJ HUD top seam, and ultra-quiet Now Playing stage to flat `#19191b` surfaces with 1px
  hairlines and zero gradients or glows.
- **Endless play.** The ∞ button in the player bar. While it is on, the queue is extended when its last track
  starts: 10 songs similar to that track that are not queued yet, topped up with random ones, so playback never
  stops. The setting is per browser. Code: `ui/src/audioplayer/useEndlessPlay.js`.
- **Lyrics sidebar.** The lyrics button in the player bar opens a sidebar that loads lyrics through
  `getLyricsBySongId`, so sidecar files and lyrics plugins show up, not only embedded tags. It is upstream's
  pull request #5733 squashed into one commit while that is still open there; drop our commit when a release
  we take includes it. Code: `ui/src/audioplayer/usePlayerLyrics.jsx` and the `Lyrics*` files beside it.
- **Prefer synced lyrics.** When `LyricsPreferSynced` (`ND_LYRICSPREFERSYNCED`, default `true`) is enabled, lyrics
  resolution keeps checking lower-priority sources in `LyricsPriority` if an earlier source only has plain (unsynced)
  lyrics, returning the first synced match it finds (and falling back to the highest-priority plain lyrics if none is
  synced or a later plugin fails). Code: `core/lyrics/lyrics.go` and `model/lyrics.go`.
- **Disk usage.** The activity panel (admins only) shows how full the disk holding each library is: the share
  used and the space left, from `GET /api/storage`.
  Code: `utils/disk`, `server/nativeapi/storage.go` and `ui/src/layout/ActivityPanel.jsx`.
- **Download.** The "Download" page in the sidebar (admins only) searches a streaming catalog for albums, or
  takes a pasted link, and downloads the one picked into the library, showing each download's progress. Navidrome
  does not download anything itself: `Downloader.URL` (`ND_DOWNLOADER_URL`) points at a download service, the page
  talks to it through `/api/downloader`, and the library is scanned when a download finishes. Without the
  setting the page and the endpoints don't exist. Our service is `contrib/antra-downloader`: a small HTTP server
  around [Antra](https://github.com/anandprtp/Antra), run as a second container (see below).
  Code: `core/downloader`, `server/nativeapi/downloader.go` and `ui/src/downloader`.
  `/downloader?q=<text>` opens the page with that search made. Above the docked collapsible download queue seam it shows
  "Picks for you" in a 2-row layout (3-up Featured Row + 1px hairline + Quiet Shelf): the week's album suggestions
  `contrib/nowplaylist discover` makes from the listening history, each with a Find button that searches for it. The desktop uploads them to `PUT /api/suggestions/upload` with `DJ.UploadKey` as a bearer
  token (the key the desktop tools share; the endpoint doesn't exist without it), Navidrome keeps the latest list
  in the `property` table, and `GET /api/downloader/suggestions` filters out albums already in the library and
  re-orders the remaining picks by live likeliness as new albums are added, played, or starred.

- **Omnibar.** The search box in the top bar (press `/` to focus it) searches artists, albums, songs and
  playlists at once and lists the best matches of each in one dropdown. Picking a song plays it; anything else
  opens its page; "See all" opens that list filtered by the query. The matches in each group come best first: a list
  request that filters by the search field (`title`, `name`, `lyrics`) and asks for no order is answered by the
  ranked search instead of the filter. Code: `ui/src/layout/Omnibar.jsx` and
  `useOmniSearch.js` beside it.
- **Search by lyrics.** The omnibar also lists the songs whose lyrics contain the words typed, with the line that
  matched, and the song list takes a `lyrics` filter ("See all" uses it). It searches the lyrics in each song's
  tags or, for a song without any, those fetched for it in the background: once at startup and then on
  `LyricsFetchSchedule` (`ND_LYRICSFETCHSCHEDULE`, default `@every 1h`, `0` turns it off), every song without
  lyrics in its tags goes through the other `LyricsPriority` sources (the `nd-lyrics` plugin here, one song a
  second), and the result is kept in `media_file_fetched_lyrics`. A song is fetched again when it changes, and
  one with nothing found (or a failed fetch, as plugins report "no lyrics" as an error) a week later. The index
  is the FTS5 table `media_file_lyrics_fts`, kept current by triggers on both tables. Both are created at startup
  rather than by a migration, because goose stops the server when the database is ahead of a migration it has
  not applied, as it would be for any upstream migration written before ours and released after. Code:
  `db/lyrics_search.go`, `core/lyrics/fetcher.go`, `persistence/fetched_lyrics_repository.go`,
  `persistence/sql_search_lyrics.go` and `ui/src/layout/lyricsMatch.js`.

- **Gapless playback.** Songs in the web player follow each other with no gap: the first sample of a track
  plays right after the last sample of the one before, as on a CD, for albums such as live sets and mixes. The
  player asks the server for every song as FLAC (FLAC files as they are, the rest converted to it), splits each
  download into frames, decodes it a piece at a time and schedules the pieces on one Web Audio clock; the next
  track in the queue is downloaded ahead and starts on the sample the current one ends. It works behind the music
  player library's own `<audio>` element, which it stands in for, so the library and the rest of the UI don't
  change; internet radio still plays through the element. Repeat-one loops gaplessly too. Two tracks at different
  sample rates still have a short gap between them (the audio clock has to restart at the new rate). A browser
  whose Web Audio can't decode FLAC (checked once with a tiny file) keeps the normal player. On by
  default, with a switch on the Personal page (per browser). ReplayGain is applied by the player in either case,
  and its default is now "album", which keeps the quiet and loud tracks of an album as they were mastered. Code:
  `ui/src/audioplayer/gapless` (`engine.js` is the player, `mediaFacade.js` the stand-in element).
- **ReplayGain tags.** `contrib/replaygain` tags the library with ReplayGain values (rsgain in a container, album
  and track gain per album folder, track gain for loose files). On the VPS it runs from cron every night at
  04:30 and skips files already tagged; Navidrome picks the tags up on its next scan.

## Build and deploy

`.github/workflows/fork-deploy.yml` runs four jobs at once: privacy/secrets and the web UI (lint, formatting, tests),
the Go tests, the contrib tools' tests, and the Docker image build as `ghcr.io/<owner>/navidrome:<upstream
version>-<short sha>`. When all four pass, it deploys that tag to the configured server (via the `vps` GitHub
Environment secrets/variables `VPS_HOST`, `VPS_USER`, `VPS_DEPLOY_KEY`, and `VPS_KNOWN_HOSTS`), rolling back if
Navidrome doesn't answer. A failed check leaves its image in the registry, never deployed. The image build keeps the
Dockerfile's Go build and module caches in the Actions cache (`buildkit-cache-dance`), saved again when `go.sum` or the
Dockerfile changes. Pushes that only change Markdown files don't run it; `fork-privacy.yml` checks every push for
private details. Only one run waits at a time: a newer push replaces a waiting run, and its run deploys both commits.
To roll back by hand, run the workflow with an older tag. Upstream's own workflows are disabled in this repository.

## Privacy and secrets

This repository is public. Keep personal domains, email addresses, SSH usernames, server IPs, hosting details, and
credentials out of committed files (use environment variables, `.env` files outside git, or GitHub Environment
secrets/variables instead). `./scripts/check-privacy.sh` enforces this in CI and can be run locally before committing.

## The download service

`contrib/antra-downloader` is not part of the Navidrome image and CI does not build it. Deploy it as a companion
container beside Navidrome with the music folder mounted writable at `/music` and its configuration in a private env
file outside git. It publishes no public port and is only reachable on the internal container network.

Its tests use a fake in place of Antra: `python3 -m unittest discover contrib/antra-downloader`.

## Playlists from listening history

`contrib/nowplaylist` is a separate Go module, not part of the Navidrome image, that runs on the desktop. It
reads the Last.fm history and keeps a public "Now: <day> <time of day>" playlist in Navidrome up to date through the
Subsonic API, as the non-admin user `nowplaylist`, every two hours from a systemd user timer. CI runs its tests;
how it picks songs, and how to build, install and configure it, is in its `README.md`.

## DJ mixing

"Start DJ Mix" in a song's menu (song lists, albums, playlists) plays that song in DJ mode, and the disc button in the
player bar turns DJ mode on or off for whatever is playing. In DJ mode the web player mixes each song into the next,
beatmatched and key-matched, and keeps the queue one song ahead: when the playing song is the last, it asks the
planner for the next and adds it (endless play stands aside); when you queued one yourself, it mixes into that.
Each song still scrobbles as usual. Navidrome stores per-song analysis but never analyses audio:
`contrib/djanalysis` does that on the desktop GPU and uploads it. The table `media_file_dj_analysis` is created
at startup like the lyrics index. `PUT /api/dj/upload/{id}` and `GET /api/dj/upload` take `DJ.UploadKey`
(`ND_DJ_UPLOADKEY`) as a bearer token instead of a login and don't exist without it; `GET /api/dj/analysis/{id}`
serves a song's analysis, minus its embedding, to logged-in users. Code: `db/dj_analysis.go`,
`persistence/dj_analysis_repository.go`, `server/nativeapi/dj.go`.

`GET /api/dj/next?current=<id>&rate=&semitones=&exclude=<ids>&history=<ids>` is the single-step planner (`core/djmix`),
and `GET /api/dj/set?current=<id>&count=4...` runs a beam-search lookahead along an oscillating energy wave so DJ mode
keeps 3 tracks planned ahead in the queue. `POST /api/dj/sequence` powers "Smart DJ Order" in the queue panel and
playlist toolbar, reordering tracks via multi-start greedy + 2-opt search to optimize tempo, directional Camelot key,
sound similarity, energy flow, and artist spacing while preserving unanalysed tracks. Transitions choose from a smooth
musical palette: 3-band EQ blends (4–16 bars with energy-aware intro skipping, smart bass-swap timing, vocal-clash
avoidance, optional instrumental outro loops, and 8-bar post-handover tempo return), resonant HPF/LPF filter sweeps,
stereo reverb washes, echo-outs, phrase-aligned hard cuts, adaptive ambient crossfades, and optional intro/outro stem
blends (`PUT /api/dj/upload/{id}/stems/{part}` / `GET /api/dj/stems/{id}/{part}`). Analyses (schema 1–3) stay in memory
and reload every 10 minutes. `next=<id>` plans the transition into that song instead of choosing one.

**Lyric mood.** The planner (`/api/dj/next`, `/api/dj/set`) compares songs on the mood of their lyrics as well as
their sound. When both the recent songs and a candidate have a lyric mood, a third of the similarity score comes
from how close an LLM-written English description of the candidate's lyrics' feeling is to the recent songs'
(ranked among the candidates) and two thirds from the sound; a song without lyrics is compared on sound alone. A
song whose lyric valence (sad ↔ happy) is more than 0.4 from the current song's (or, after an instrumental, the
song before it) also loses up to 0.25 of its score, so a boastful song is not followed by a furious, despairing one
just because both are aggressive. The lyric mood is the optional `lyrics_mood` object of a song's
analysis, made on the desktop by `djanalysis lyrics` (see `contrib/djanalysis/README.md`) from
`GET /api/dj/upload/lyrics` (every song's lyrics, from tags or fetched, behind the upload key); the player never
gets its embedding. Code: `core/djmix/lyrics.go`, `server/nativeapi/dj_lyrics.go`.

**Vocal delivery.** Text-only lyrics cannot tell screamed delivery from laid-back singing. During stem extraction
(`djanalysis run --stems`, or backfilled via `djanalysis harshness`), each song's isolated Demucs vocal stem is scored
from 0 (clean/rapped/laid-back) to 1 (screamed) using Discogs-EffNet and a small bundled linear head
(`contrib/djanalysis/djanalysis/harshness.py`), skipping instrumentals. In the planner (`core/djmix/harshness.go`),
a jump in `vocal_harshness` above 0.30 (ramping to −0.35 at 0.65) penalises jarring screamed ↔ laid-back transitions
in either direction and appears in the "Why?" breakdown.

The mixer is `ui/src/audioplayer/dj`: `engine.js` has the gapless engine's interface, so the same `<audio>` facade
puts it behind the player. Each song plays on a deck (`deck.js`): its FLAC stream is decoded piece by piece into a
signalsmith-stretch node (with vocal formant compensation on pitch shifts and native loop segments), then through a trim
(levelled to -14 LUFS), a 3-band EQ (low shelf, mid peaking, high shelf), a resonant sweep filter, a fader, an echo
send, and a shared synthesized stereo hall reverb send. `timeline.js` turns a plan into the automation on both decks.
Streams are requested as 44.1 kHz/16-bit FLAC (a transcode profile limit), so the mixer's context runs at 44.1 kHz and
never resamples. signalsmith-stretch is vendored in `dj/vendor/` with upstream PR #30 applied, because 1.3.2 goes silent
on input added in several pieces (backlog #15). Songs without an analysis still play in DJ mode, one after the other
with no mix.

A blend is locked onto the beats in the browser (`warp.js`), since the plan's single detected downbeats are a frame
(20 ms) off. Each song gets a straight beat grid through its beats around the blend, by the phase most beats agree
on, and its bars from most downbeats; the next song plays at the rate that matches the grids, from a bar start onto
a bar start. Measured from recordings in Chrome and Firefox, beats and bars land within 5 ms. A blend whose beats
can't be locked (no steady grid, a stretch the tracker hears in 3:2, a mid-blend tempo switch, or a transition point
more than a quarter beat off its song's grid / half a beat off its bar start) becomes a stereo reverb wash instead.
The analysis's BPM (`fit_grid`) is the same kind of grid; before
2026-11-28 it counted beat intervals and ran over 1% fast on 171 songs, and `djanalysis regrid` refitted them.

The listener rates DJ decisions with thumbs up/down, separately on the song the DJ picked and on the transition into
it: in the DJ overlay (thumbs inline during a mix, a "Rate" button after it) and on played songs in the queue panel.
A thumb saves at once and opens a box for an optional comment and quick tags. `POST /api/dj/feedback` stores the
rating in the `dj_feedback` table (created at startup, one row per rating, per user) tagged with the running server
build version (`app_version`, from `consts.Version`, plus `client.uiVersion` for the loaded web UI bundle) and a JSON
snapshot: both songs' features from their analyses (`core/djmix/features.go`: BPM, Camelot key, energy, mood, vocal
ratios and cadence) and how they relate, plus what the player knew (the plan, the mixer's mix report with warp lock
telemetry, the mood walk, whether it was rated during the mix). `PUT /api/dj/feedback/{id}` changes the thumb,
comment and tags; `GET /api/dj/feedback` downloads the user's ratings as JSON Lines (`dj-feedback.jsonl`), oldest
first, while `GET /api/dj/upload/feedback` and `GET /api/dj/upload/logs` export ratings and the rolling mix/outcome
log behind `DJ.UploadKey` for `djanalysis pull` / `djanalysis metrics --pull`. Rows don't reference `media_file`, so they stay when songs leave the library. Thumb states shown in the player
last for the browser session; the stored ratings don't change when it ends. Code: `db/dj_feedback.go`,
`persistence/dj_feedback_repository.go`, `server/nativeapi/dj_feedback.go`, `ui/src/audioplayer/DjFeedback.jsx`,
`ui/src/audioplayer/dj/feedback.js`.

**Debug mode** (Personal settings, saved per browser in `settings.debugMode`) makes the parts of the app that support
it explain their decisions. In DJ mode the player then adds `explain=1` to `GET /api/dj/next` and `GET /api/dj/set`,
and each plan comes back with `explain` (`core/djmix/explain.go`): the parts of the song's score with their points
(they add up to the score before it is clamped to 0..1), its rank among the songs in the user's library that could
come next at that point, the three best of those it beat, and for sets the step and which of the best planned runs
was picked. Under the sound part it names both songs' likeliest Discogs styles, the styles they share and their six
audio moods (from the song before; the score itself compares with the blend of recent songs), and under the lyrics
part both songs' lyric mood descriptions, or why lyrics weren't compared. A "Why?" button on each planned song in
the play queue shows it. Songs planned while Debug mode was off,
or ordered by Smart DJ Order, have no explanation.

## Taking a new upstream release

```sh
git fetch upstream --tags
git switch main
git merge v<new version>     # resolve conflicts, then run the UI checks in ui/
git push origin main --tags  # the tags tell the build which upstream version it is
```

## Working on the web UI

```sh
cd ui
npm ci
npm run lint && npm run check-formatting && npm test
```

`npm start` serves the UI on port 4533 and expects a Navidrome backend on port 4633.
