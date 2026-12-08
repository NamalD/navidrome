# DJ Diagnosis Map

Reference for tracing ratings, passive listening outcomes, and warp telemetry to their owning code and tuning levers.

## Reading the metrics

- **Small-n discipline:** `djanalysis metrics` reports 95% Wilson score intervals. When two versions' intervals overlap heavily (typical below ~20 ratings per build), treat rate shifts as directional signals rather than proof; rely on comments, tags, `golden run`, and `mix_fallback` telemetry to separate real bugs from variance.
- **Version hygiene:** Ratings carry `appVersion` (`<upstream>-<sha>` or `<upstream> (<sha>)`) and `context.client.uiVersion`. Always verify whether a negative rating predates a fix already on `main` before proposing duplicate work.
- **Drift monitors:** `EWMA` tracks recent failure trend (`λ=0.2`); `Bernoulli CUSUM` fires alerts on sustained upward failure shifts (explicit `p0=0.30 -> p1=0.55`, passive `p0=0.20 -> p1=0.45`, threshold `h=4.0`). A CUSUM alert means a recent build or listening context introduced a systematic regression.
- **Passive outcomes (`dj-mix-log.jsonl`):**
  - `skip_during_mix` — listener skipped while a transition was active (strongest negative transition signal).
  - `early_skip` (`< 30s` and `< 15%` of track) — strong negative song-pick signal (auto-added tracks only).
  - `queue_override` (`replaced` / `removed` / `reordered`) — direct pairwise preference (`preferred` over `rejected` after `from`).
  - `completed` with `activeSession: false` (no interaction for 45 min) is excluded from denominators so AFK playback does not inflate approval.
  - `mix_fallback` — browser rejected a planned beatmatched transition and fell back (check `warp` object for the exact rejection reason).

## Failure tag -> codebase map

### Song selection (`target: "song"`, `early_skip`, `queue_override`)

| Signal / tag | Snapshot fields to inspect | Owning code & levers |
|---|---|---|
| `wrong vibe`, abrupt style/mood jump | `moodDistance`, `from.mood`, `to.mood`, `soundSimilarity`, `lyricSimilarity`, `lyricValence`, `lyricArousal` | `core/djmix/plan.go` (`moodWhiplashPenalty`, `Rank`, `planFor`), `core/djmix/lyrics.go` (`valenceJumpPenalty`, `arousalJumpPenalty`, `blendSimilarity`), `core/djmix/set.go` (`PlanSet`) |
| `killed energy`, `too slow`, `too fast` | `energyDelta`, `from.energy`, `to.energy`, `tempoRatio`, `from.bpm`, `to.bpm`, `from.mood.danceable`/`party` | `core/djmix/analysis.go` (`trackEnergy`, `tempoEnergy`), `core/djmix/plan.go` (`moodWhiplashPenalty`, `matchRate`), `core/djmix/set.go` (`waveEnergy`) |
| `too similar`, repetitive artist/vibe | `soundSimilarity`, `history`, `score.novelty` | `core/djmix/plan.go` (`diversityPenalty`, `noveltyAdjustment`, `weight`) |
| `don't like song` | Check play count / track duration / mood override | Usually listener taste or track-level exclusion rather than planner math; note as watch-list unless a whole class of short/interlude tracks slips in (`shortTrackPenalty` in `core/djmix/plan.go`) |

### Transitions (`target: "transition"`, `skip_during_mix`, `mix_fallback`)

| Signal / tag | Snapshot fields to inspect | Owning code & levers |
|---|---|---|
| `vocals overlapped`, `clashed` | `from.outroVocalRatio`, `to.introVocalRatio`, `from.hasStems`, `to.hasStems`, `vocalFlow`, `keyCompatibility`, `plan.transition.type`/`bars` | `core/djmix/plan.go` (`windowVocalClash`, `chooseBlendWindow`, `planTransition`, `inPhraseFor`), `core/djmix/set.go` (beam-search vocal clash scoring), `ui/src/audioplayer/dj/timeline.js` (`MID_CARVE_DB`, stem/EQ lanes), stem extraction coverage (`djanalysis status`) |
| `too abrupt` | `plan.transition.type`, `mix.actualType`, `mix.kind` (`mix_fallback`), `from.loudnessLufs`, `to.loudnessLufs`, `to.introVocalRatio` | `core/djmix/plan.go` (`planTransition` cut guards, `planNonBlend`, `adaptiveFadeSeconds`), `ui/src/audioplayer/dj/timeline.js` (reverb/echo/fade envelopes), `ui/src/audioplayer/dj/engine.js` (fallback transition) |
| `weird timing`, `too long` | `plan.transition.outStart`/`inStart`/`bars`, `from.duration`, `outFrac`, `plan.transition.loop` | `core/djmix/plan.go` (`outPhrase`, `inPhrase`, `inPhraseFor`, `chooseBlendWindow`, `chooseBassSwap`) |
| `off beat`, high `mix_fallback` rate | `mix.warp` (`reason`, `rate`, `aMovedMs`, `bMovedMs`, `rms`, `barShift`), `from.bpm`, `to.bpm`, `from.beatless`, `to.beatless` | `ui/src/audioplayer/dj/warp.js` (`beatWarp`, `fitGrid`, `barPhase`), `core/djmix/analysis.go` (`localBeatSteady`, `beatmatchable`, `computeBeatsPerBar`), `contrib/djanalysis/djanalysis/music.py` (`fit_grid`) |

### Analysis & data health checks

When a bad pick or transition traces back to wrong metadata rather than planner weights:

- **Missing stems** (`hasStems: false` on vocal-clash pairs): check `djanalysis status` to see pending `--stems` backlog.
- **Wrong BPM / off-beat grid** (e.g., half/double-time confusion or drifting beats): inspect the song's cached JSON in `~/hdd/djanalysis/cache/<id>.json` (`bpm`, `grid.local_jitter`, `grid.drift`, `beats_per_bar`).
- **Mislabeled mood** (e.g., quiet ballad scored high `danceable`/`party`): can be fixed per song via the player's mood override (`PUT /api/dj/analysis/{id}/mood`) or by checking `mood` vs `styles` in the cached JSON.
- **Missing lyric mood** (`lyricValence` absent on vocal tracks): check `djanalysis lyrics -n` for pending lyric descriptions.

## Verification tools to recommend

- **Planner regressions:** `djanalysis golden run` (fast `<1s` replay against the full cached library via `contrib/djanalysis/golden_cli.go`).
- **Go unit tests:** `go test ./core/djmix/... ./server/nativeapi/...`
- **Browser mixer unit tests:** `cd ui && npm test` (specifically `src/audioplayer/dj/*.test.js`).
- **Listening check for transition changes:** `djanalysis micromix --pair FROM_ID:TO_ID --out /tmp/micromix-check` renders offline MP3 excerpts + an HTML bench for listening before deploying.
