---
name: dj-review
description: >-
  Pull the latest DJ ratings and passive listening logs from Navidrome, generate the
  versioned metrics scorecard and golden regression report, diagnose failures against
  the planner and mixer code, and propose prioritized improvements. Use when reviewing
  DJ performance, checking recent ratings or metrics, or planning the next DJ tweaks.
---

# DJ Review

Pull fresh listener telemetry from Navidrome, measure how the deployed DJ build is performing, trace every open failure to its root cause in code or analysis, and present prioritized recommendations.

Run all `djanalysis` commands from `contrib/djanalysis` using `~/hdd/djanalysis/venv/bin/python -m djanalysis`.

## Steps

### 1. Pull the latest ratings and logs

```sh
cd contrib/djanalysis && ~/hdd/djanalysis/venv/bin/python -m djanalysis pull
```

This authenticates with `DJ_UPLOAD_KEY` from `~/.config/nowplaylist/dj.env` and saves fresh `dj-feedback.jsonl` and `dj-mix-log.jsonl` into `~/hdd/djanalysis/`.

If `pull` returns HTTP 404 (server not yet on a build with `/api/dj/upload/feedback` and `/api/dj/upload/logs`) or fails to connect, report the exact error and ask whether to review the existing local files in `~/hdd/djanalysis/` instead.

**Done when:** you have confirmed the downloaded counts (ratings and log events) and the timestamp span of the newest `appVersion`.

### 2. Generate the scorecard and run the golden suite

```sh
cd contrib/djanalysis && \
  ~/hdd/djanalysis/venv/bin/python -m djanalysis metrics && \
  ~/hdd/djanalysis/venv/bin/python -m djanalysis golden import && \
  ~/hdd/djanalysis/venv/bin/python -m djanalysis golden run
```

Also check `git log -n 10 --oneline` so you know which commits shipped in each `appVersion` (`<version> (<short-sha>)`) and which fixes landed after a rating was recorded.

**Done when:** you have the full per-version scorecard (approval rates with 95% Wilson intervals, passive early-rejection, beat-lock fallback, EWMA/CUSUM drift, negative tags, transition-type breakdown, commented failures, override pairs) and every golden PASS/FAIL/SKIP line.

### 3. Diagnose every open failure against the codebase

Read [`references/diagnosis-map.md`](./references/diagnosis-map.md) before inspecting snapshots.

Inspect the raw JSONL entries in `~/hdd/djanalysis/dj-feedback.jsonl` and `~/hdd/djanalysis/dj-mix-log.jsonl` (using a short read-only Python snippet if needed) for:

- Every negative rating in the latest `appVersion` (especially commented or tagged ones)
- Every still-failing case in `golden run`
- Every `queue_override` pairwise preference
- The top recurring `mix_fallback` reasons (`warp` telemetry) and `skip_during_mix` / `early_skip` clusters

For each case, check its snapshot (`context.from`, `context.to`, pair features, `context.client.plan`, `context.client.mix`, `hasStems`, `mood`, `lyricValence`/`lyricArousal`, `vocalRatio`) against the current `HEAD` implementation in `core/djmix/`, `ui/src/audioplayer/dj/`, or `contrib/djanalysis/`. Classify each item as:

1. **Open code/planner/mixer issue** — confirmed still reproducible on `HEAD`
2. **Analysis or coverage gap** — missing stems, missing lyric mood, wrong BPM/grid, or noisy mood prediction
3. **Already addressed in `HEAD`** — rating came from an older build before a committed fix
4. **Watch-list / low-n** — isolated taste preference or too few samples to tune thresholds safely

**Done when:** every latest-version negative rating, failing golden case, override pair, and top passive/fallback cluster is accounted for with one of the four classifications above and a specific owning file/mechanism.

### 4. Present the report and recommendations

Write the report in plain, user-facing language (musical impact first, concise technical pointers alongside):

1. **Health snapshot** — latest build vs prior builds (song approval, transition approval, passive early-rejection, beat-lock fallback, golden pass rate, drift alerts). Flag wide 95% Wilson intervals when sample size is small so noise is not mistaken for a trend.
2. **What improved & what's working** — positive tags, strong transition types, and fixes confirmed by newer ratings or passing golden cases.
3. **Key findings** — grouped by root cause (song selection, transition planning, browser beat-locking/mixing, audio analysis/stems/lyrics), citing the rated song pairs and comments behind each theme.
4. **Prioritized recommendations** — ordered by listening impact vs effort (**High-impact fixes**, **Quick wins**, **Analysis/data tasks**, **Watch-list**). For each item include:
   - What sounds wrong today and what changes for the listener
   - Evidence (ratings, overrides, or passive logs it resolves)
   - Files to change (clickable links) and verification plan (`golden run`, unit tests, or `djanalysis micromix` listening bench)
5. **Next step** — ask the user which recommendations they want implemented, waiting for their go-ahead before modifying planner, mixer, or analysis code.
