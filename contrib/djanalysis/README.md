# djanalysis

Analyses every Navidrome song for the DJ mixer and uploads the results to Navidrome (`/api/dj/upload`), which
stores them in `media_file_dj_analysis` and serves them to the player at `/api/dj/analysis/{id}`. It runs on the
desktop because it needs the GPU; Navidrome never analyses audio itself. The research behind the choices is in
`~/code/docs/auto-dj-mixing.md`; the backlog items are #10–#14.

## What it measures

Per song, downloaded as the original file through the Subsonic `download` endpoint and deleted afterwards:

| Field | From |
| --- | --- |
| `beats`, `downbeats` (seconds) | [beat_this](https://github.com/CPJKU/beat_this) `final0`, on the GPU |
| `bpm`, `grid` | A straight-line fit through the beats, folding intervals the tracker heard in half or double time. `grid.local_jitter` is how far beats sit off a line over 32 beats (seconds); `grid.drift` the same for one line over the whole song |
| `beatless` | Under one beat per 4 s, `local_jitter` over 25 ms, or under 4 downbeats. Such songs only get long crossfades |
| `key` | Essentia `KeyExtractor` (EDM profile) is the answer; libkeyfinder sets `confidence`: `high` if it agrees, `medium` if it gives the relative major/minor, else `low`. Also `camelot` |
| `loudness_lufs` | EBU R128 integrated loudness (pyloudnorm), mono |
| `bar_energy_db` | Per bar: energy in low (<150 Hz), mid, high (>2.5 kHz) and full band, dB |
| `beats_per_bar` | Detected meter (3, 4, or 6 beats per bar) from median beats between consecutive downbeats |
| `bar_vocal_ratio` | Per-bar 0..1 vocal prominence (from Demucs vocal stem RMS when `--stems` is used, else a spectral vocal-band tonality estimate) |
| `vocal_harshness` | Per-song 0..1 screamed-vocal harshness from the Demucs vocal stem (Discogs-EffNet + bundled linear head, RMS-gated; null for instrumentals), used by the planner's vocal-delivery guard |
| `phrases` | Bar indices where a section starts: peaks in bar-to-bar change of the band energies, at least 8 bars apart, snapped to 4-bar steps |
| `sections` | Named phrase spans (`intro`, `verse`, `chorus`, `breakdown`, `drop`, `outro`) classified from energy, low-end, vocal ratio, and position |
| `stems` | Optional (`--stems`, schema 3): lossless 16-bit FLAC intro/outro 45 s clips (`intro_vocals`, `intro_inst`, `intro_drums`, `outro_vocals`, `outro_inst`, `outro_drums`) extracted via 4-stem `htdemucs` and uploaded to `/api/dj/upload/{id}/stems/{part}` |
| `embedding` | Mean Discogs-EffNet embedding (1280 numbers, unit length) for sound similarity, or null for audio under ~2 s; the player never gets it |
| `mood` | Mean probability (0..1) of Essentia's six Discogs-EffNet mood heads: `sad`, `happy`, `relaxed`, `aggressive`, `party`, `danceable` |
| `styles` | The song's likeliest Discogs styles, up to 6 at or above 0.05, as `[["Electronic---IDM", 0.19], ...]`, from Essentia's `genre_discogs400` head on the same embedding frames. Only explains picks in the player's Debug mode; the planner does not score them |
| `source` | Song ID, file size, artist, title, album, duration |

A song is analysed again when its file size or `SCHEMA_VERSION` changes. allin1 (learned section labels) was left
out: its 2023 release needs a CUDA source build of natten and a 2018 madmom.

Known weak spots: tempo can come out at half or double the felt tempo (the planner treats those as equal), and
beat_this finds beats in some classical and ambient pieces that a DJ wouldn't call beats.

## Setup

Everything heavy (7 GB venv, models, cache, downloads) lives in `~/hdd/djanalysis`, because `/home` is nearly full.

```sh
cd contrib/djanalysis
make setup     # venv (Python 3.14, torch cu128), libkeyfinder helper, Essentia model
make test
make install   # also installs and starts the systemd user timer
```

Settings come from `~/.config/nowplaylist/`, shared with nowplaylist: the Navidrome account
(`navidrome-password`, user `nowplaylist`) and `DJ_UPLOAD_KEY` in `dj.env`, which must equal Navidrome's
`DJ.UploadKey` (`ND_DJ_UPLOADKEY` on the VPS).

## Running

```sh
~/hdd/djanalysis/venv/bin/python -m djanalysis run [--limit N] [--id SONG_ID] [--force] [--stems] [--ignore-game]
~/hdd/djanalysis/venv/bin/python -m djanalysis status [--watch] [--offline] [--sync] [--json]
~/hdd/djanalysis/venv/bin/python -m djanalysis regrid [--dry-run]
~/hdd/djanalysis/venv/bin/python -m djanalysis mood [--limit N] [--id SONG_ID] [--force] [--dry-run]
~/hdd/djanalysis/venv/bin/python -m djanalysis harshness [--limit N] [--id SONG_ID] [--force] [--dry-run]
~/hdd/djanalysis/venv/bin/python -m djanalysis lyrics [--limit N] [--id SONG_ID] [--force] [--writer claude|agy] [--model M] [--dry-run]
~/hdd/djanalysis/venv/bin/python -m djanalysis lyrics-eval [--judge claude|agy] [--html] [--rankings FILE] [--new]
~/hdd/djanalysis/venv/bin/python -m djanalysis pull [--out-dir DIR]
~/hdd/djanalysis/venv/bin/python -m djanalysis metrics [--pull] [--feedback dj-feedback.jsonl] [--logs dj-mix-log.jsonl] [--out report.md] [--json]
~/hdd/djanalysis/venv/bin/python -m djanalysis golden import [--pull] [--feedback dj-feedback.jsonl] [--logs dj-mix-log.jsonl]
~/hdd/djanalysis/venv/bin/python -m djanalysis golden run
~/hdd/djanalysis/venv/bin/python -m djanalysis upload
journalctl --user -u djanalysis
```

The timer runs both every three hours. `run` won't start, and stops within ten songs, while a game is using the
GPU (a Proton `.exe` or anything under `steamapps` in `nvidia-smi`), exiting 75; the next timer run carries on.
Lightweight apps can be whitelisted with `DJ_ALLOWED_GPU_APPS` (comma-separated case-insensitive substrings, e.g.
`DJ_ALLOWED_GPU_APPS=mygame.exe`) in `~/.config/nowplaylist/dj.env` or the environment.
The whole library (657 songs) took 46 minutes, about 4 s a song, mostly CPU. `run -n` only reports how many
songs need analysing.

`mood` fills in `mood` and `styles` for cached analyses missing either, re-running only the Discogs-EffNet model
(CPU, about 4–5 s a song including the download); `run` already adds both for new songs. The timer doesn't run it.

`regrid` refits every cached analysis's `bpm` and `grid` from its stored beats, with no audio and no GPU; run it
(then `upload`) after changing `fit_grid`. The first version counted beat intervals, so each place the tracker
hopped into double time or onto the off-beat nudged the count, and 171 songs came out over 1% fast (Born Slippy
142.2 instead of 140); the grid is now the one most beats sit on, placed by time.

## Lyric mood

`lyrics` adds `lyrics_mood` to the cached analyses, which the planner weighs alongside the sound (see FORK.md); the timer runs
it between `run` and `upload`. It reads every song's lyrics from Navidrome (`GET /api/dj/upload/lyrics`: tags
first, else those Navidrome fetched) and, for each analysed song whose lyrics are new or changed:

1. Cleans them: drops timestamps, section labels and any line repeated more than twice. A text that is only
   "Instrumental" (or "No lyrics") counts as no lyrics; such songs get no lyric mood and are compared on sound
   alone.
2. Sends them, 20 songs per call, to a writer: `claude -p` (default, model `sonnet`) or Antigravity's `agy -p`,
   on their subscription logins, chosen with `DJ_LYRICS_WRITER=claude|agy` (and `DJ_LYRICS_MODEL`) in `dj.env`
   or `--writer`/`--model`. It returns, in English whatever the song's language, valence and arousal (-1..1), a
   2–3 sentence description of the feeling that leaves the topic out, up to 4 theme words, and the language. The
   lyrics are sent to Anthropic or Google. A failed call (e.g. a usage limit) stops the pass; the next run
   carries on.
3. Embeds the description (and, for `lyrics-eval` only, the cleaned lyrics) with Qwen3-Embedding-0.6B, cut to 256
   numbers, on the GPU (on the CPU while a game runs). The model is downloaded once to `~/hdd/djanalysis/hf`.

What the writer returned and both embeddings are kept in `~/hdd/djanalysis/lyrics/<song id>.json`, so a song
goes to the writer again only when its lyrics change (or with `--force`). `upload` then sends the changed
analyses.

`lyrics-eval` compares ways of choosing the song whose lyrics best follow another: for 40 songs, each method's
nearest song by another artist, by the description embedding (`desc`, what the planner uses), the raw-lyrics
embedding (`text`), valence/arousal alone (`va`), and the sound (`sound`). The proposals are
shuffled into blind groups (`~/hdd/djanalysis/lyrics-eval/groups.json`). `--judge claude` has an LLM rank them;
`--html` writes `rank.html` to rank them yourself, whose "Copy results" output goes to `--rankings FILE`. Each
method scores the mean of 1 − (rank − 1)/(candidates − 1): 1 means always ranked first.

Measured on 2026-12-03 (712 songs with a lyric mood, 40 groups, Claude Sonnet judging): `desc` 0.73, `text`
0.60, `va` 0.38, `sound` 0.32. Mixing valence/arousal into `desc` (15%, 30% or 40%) lost to `desc` alone on a
second set of 40 groups (0.38–0.39 against 0.66), so the planner compares lyrics by `desc` only. Claude also wrote the
descriptions, which may favour `desc`; your own rankings are the independent check.

Run the tests with `make test`, not a bare `uv run`: the Makefile points uv's venv and cache at `~/hdd`, and
without it uv builds a 7 GB venv on `/home`.
