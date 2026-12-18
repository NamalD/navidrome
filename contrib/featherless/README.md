# Featherless Offline Pipelines for Navidrome

Three standalone offline tools that turn flat-rate Featherless API access into durable local data and prototypes for Navidrome (zero runtime AI required after finishing, zero AI liner notes).

## Setup

Store your API key outside git (`chmod 600`):

```sh
printf 'FEATHERLESS_API_KEY=...\n' > ~/.config/featherless.env
chmod 600 ~/.config/featherless.env
```

All outputs are written under `~/hdd/djanalysis/featherless/`.

`enrich.py` and `run_all.py` write `~/hdd/djanalysis/featherless/status.json` directly after each song and step, so a `tir` dashboard can watch it live with zero bridge script:

```sh
tir serve <dashboard.gleam> --data ~/hdd/djanalysis/featherless/status.json --open
```

## 1. One-Pass Library Enrichment (`enrich.py`)

Reads `~/hdd/djanalysis/cache/*.json` and `~/hdd/djanalysis/lyrics/*.json` and builds:
- Per-song Culture & Scene Atlas (`scenes`, `era`, `region`, `textures`, `contexts`, `bridges_well_into`, `clashes_with`)
- Search-by-Vibe keywords indexed into offline SQLite FTS5 (`library_enrichment.sqlite`)
- 3-model lyric mood consensus (`valence`, `arousal`, spread)
- Line-by-line English translations for non-English lyrics

```sh
python3 -m contrib.featherless.enrich run
python3 -m contrib.featherless.enrich search "late night drive"
```

## 2. Navidrome UI Design Tournament (`ui_tournament.py`)

Generates interactive dark-mode HTML/CSS prototypes for `dj-hud`, `stage`, and `picks`, opens a Left-vs-Right Elo voting arena (`arena.html`) in Firefox, and evolves top picks into Round 2+.

```sh
python3 -m contrib.featherless.ui_tournament generate --screen dj-hud --count 8
python3 -m contrib.featherless.ui_tournament evolve --winners round_1_winners.json
```

## 3. Deep Picks for You Discovery (`discover_picks.py`)

Mines `~/.local/share/nowplaylist/history.db` across 5 taste slices, excludes owned/heard albums, verifies every album against MusicBrainz, and writes a stockpile JSON compatible with `PUT /api/suggestions/upload`.

```sh
python3 -m contrib.featherless.discover_picks run
```

## Tests

```sh
python3 -m unittest discover -s contrib/featherless -t . -v
```
