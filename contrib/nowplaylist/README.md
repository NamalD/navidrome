# nowplaylist

Builds a Navidrome playlist from a Last.fm listening history and the time of day: a self-hosted "daylist". It runs
on the desktop (a systemd user timer), not in the Navidrome image, and talks to Navidrome over the Subsonic API.
Listening data stays on the desktop; nothing goes to an LLM provider.

Once a week it also picks albums you haven't heard for Navidrome's Download page. The backlog (`tracker item
list` in the fork) has what comes next: AudioMuse-AI similarity and an optional local Ollama re-ranker. The research and design behind it are in
`~/code/docs/music-recommendations.md`.

## Commands

- `nowplaylist sync` copies the Last.fm history (`user.getRecentTracks`) into a local SQLite file. The first run
  fetches everything (48,615 plays, 244 pages, took about three minutes); later runs fetch the plays since the
  last finished run, looking two weeks further back for scrobbles that arrive late. It ends by printing Last.fm's
  own total next to the stored count. A run that stops part way is safe to repeat.
- `nowplaylist now` ranks every library song for this moment and replaces the songs of one public playlist,
  renamed for the slot ("Now: Friday evening"). It creates the playlist the first time and remembers its ID; if
  the playlist is deleted, the next run makes a new one. `-n` prints the picks without changing anything, and
  `-at 2026-11-28T08:00` ranks for another moment.

- `nowplaylist discover` picks a ranked pool of up to 40 albums that aren't in the library and that you have played
  under three times, and uploads them to Navidrome. The Download page filters out any album already in the library,
  re-orders the remaining picks by live likeliness as new albums are added, and shows the top 15 as "Picks for you"
  with a Find button for each. `-n` prints the picks without uploading. A week with nothing new keeps the last list.

## How albums are discovered

- **Last.fm:** the 15 artists played most in the last 90 days (plays weighted with a 30-day half-life, then
  square-rooted so one favourite doesn't drown out the rest) are the seeds. Their `artist.getSimilar` answers rank
  other artists; the seeds themselves count at 0.6, for albums of theirs you haven't heard. Each artist gives its
  most played new album from `artist.getTopAlbums`, at most 3 picks owing most to one seed. Answers are cached for
  30 days.
- **ListenBrainz** (`LISTENBRAINZ_USER`): its collaborative-filtering recording recommendations, grouped by
  release group, the release with the most recommended recordings first. They take at most 40% of the list,
  alternating with Last.fm. ListenBrainz answers nothing until its model has run on the user's listens; that
  week's list is then Last.fm's alone.
- An album counts as owned or heard by artist and title, ignoring editions ("(Deluxe Edition)", " EP"). An
  "album" named after a song you own or have played three times is taken for that song's single and skipped.

## How songs are picked

Library songs are matched to plays by artist and title, after dropping accents, punctuation, a leading "the",
featured artists and decorations such as "(Remastered 2011)" or "- Live" (the library has no MusicBrainz IDs).
Each song gets five signals, each scaled to 0..1 across the library on a log curve, then weighted
(`score.DefaultWeights`):

| Signal | Weight | What it measures |
| --- | --- | --- |
| Track habit | 0.30 | Plays of this track near this time of day (Gaussian, σ 1.5 h), weekday plays counting half on a weekend and the other way round, with a two-year half-life |
| Artist habit | 0.15 | The same for the artist |
| Track recent | 0.20 | Plays of this track, with a ten-day half-life |
| Artist recent | 0.10 | The same for the artist |
| Similar | 0.25 | Last.fm `track.getSimilar` of the 8 latest distinct tracks and `artist.getSimilar` (counted at half) of the 5 latest artists, weighted by how recent each seed is; answers are cached for 30 days |

Songs played in the last six hours go last. The playlist takes the top 40, with at most 4 by one artist, 3 from
one album and one version of each song.

## Settings

KEY=VALUE lines in any `*.env` file in `~/.config/nowplaylist/` (keep the folder `0700` and secrets `0600`);
environment variables of the same name win.

| Key | Meaning |
| --- | --- |
| `LASTFM_USER` | Last.fm username whose history is read |
| `LASTFM_APIKEY` | Last.fm API key (here, the same one Navidrome uses) |
| `NAVIDROME_URL` | Navidrome base URL, e.g. `https://navidrome.example.com` |
| `NAVIDROME_USER` | Default `nowplaylist`, a non-admin account that owns the playlist |
| `NAVIDROME_PASSWORD` | Or the first line of `~/.config/nowplaylist/navidrome-password` |
| `LISTENBRAINZ_USER` | ListenBrainz username for `discover`; empty leaves ListenBrainz out |
| `DJ_UPLOAD_KEY` | Navidrome's `ND_DJ_UPLOADKEY`, which `discover` uploads with (shared with djanalysis, in `dj.env`) |
| `NOWPLAYLIST_DB` | History file; default `~/.local/share/nowplaylist/history.db` |
| `NOWPLAYLIST_CONFIG_DIR` | Settings folder, instead of `~/.config/nowplaylist` |

## Building, installing, testing

A Go module of its own, so the fork's `go test ./...` leaves it out; CI runs it in a step of its own.
The fork's `mise.toml` pins the Go version.

```sh
cd contrib/nowplaylist
make test
make install   # builds ~/.local/bin/nowplaylist, installs and starts the systemd user timer
journalctl --user -u nowplaylist   # what the last runs did
```

The timer runs `sync` then `now` every two hours, and at login for a slot missed while the PC was off.
`nowplaylist-discover.timer` runs `sync` then `discover` on Mondays at 08:00, or at the next login. The
tests use fake Last.fm and Subsonic servers; none of them call the real APIs.
