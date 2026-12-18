"""Direct live `status.json` writer for `tir serve --data status.json`.

Emits a single atomic JSON snapshot summarizing Steps 1 -> 2 -> 3 directly from
the Featherless runner so no separate polling bridge script is needed.
"""

from __future__ import annotations

import json
import os
import re
from collections import Counter
from datetime import datetime
from pathlib import Path
from typing import Any

_ETA_RE = re.compile(r"\[(\d+)/(\d+)\].*?\(ETA\s+([0-9.]+)m\)")


def build_status_snapshot(
    *,
    cache_dir: Path,
    out_dir: Path,
    active_step: int | None = None,
    eta_text: str | None = None,
    err_count: int | None = None,
    log_file: Path | None = None,
    ui_target: int = 24,
) -> dict[str, Any]:
    """Build a complete JSON-serializable status snapshot from output directories."""
    enrichment_dir = out_dir / "enrichment"
    ui_dir = out_dir / "ui-tournament"
    picks_file = out_dir / "picks_stockpile.json"
    log_path = log_file or (out_dir / "run_all.log")

    total_songs = len(list(cache_dir.glob("*.json"))) if cache_dir.exists() else 0
    enriched_files = (
        sorted(enrichment_dir.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True)
        if enrichment_dir.exists()
        else []
    )
    enriched_count = len(enriched_files)

    translations = 0
    consensus_count = 0
    scene_counts: Counter[str] = Counter()
    recent_rows: list[list[str]] = []

    for p in enriched_files:
        try:
            d = json.loads(p.read_text(encoding="utf-8"))
        except Exception:
            continue
        tr = d.get("translation")
        has_tr = bool(tr and tr.get("lines"))
        if has_tr:
            translations += 1
        lc = d.get("lyric_consensus")
        if lc:
            consensus_count += 1
        scenes = (d.get("culture") or {}).get("scenes") or []
        for sc in scenes[:2]:
            scene_counts[str(sc).lower()] += 1

        if len(recent_rows) < 12:
            artist = str(d.get("artist") or "?")[:28]
            title = str(d.get("title") or "?")[:32]
            sc_text = ", ".join(scenes[:2])[:34] or "—"
            mood_txt = (
                f"{lc.get('valence', 0):+.2f} / {lc.get('arousal', 0):+.2f}"
                if lc
                else "instrumental"
            )
            recent_rows.append([artist, title, sc_text, mood_txt, "Yes" if has_tr else "—"])

    log_lines: list[str] = []
    parsed_err = 0
    parsed_eta = "—"
    parsed_step = 1
    if log_path.exists():
        raw_lines = log_path.read_text(encoding="utf-8", errors="replace").splitlines()
        log_lines = raw_lines[-40:]
        for ln in raw_lines:
            if ln.startswith("[ERR]"):
                parsed_err += 1
            if "STEP 2/3" in ln:
                parsed_step = 2
            elif "STEP 3/3" in ln:
                parsed_step = 3
            elif "ALL 3 STEPS COMPLETE" in ln:
                parsed_step = 4
            m = _ETA_RE.search(ln)
            if m:
                mins = float(m.group(3))
                parsed_eta = f"~{mins / 60.0:.1f}h" if mins >= 60 else f"~{mins:.0f}m"

    eff_step = active_step if active_step is not None else parsed_step
    eff_eta = eta_text if eta_text is not None else parsed_eta
    eff_err = err_count if err_count is not None else parsed_err

    ui_screens: dict[str, int] = {}
    ui_total = 0
    for scr in ("dj-hud", "stage", "picks"):
        r1 = ui_dir / scr / "round_1"
        cnt = len(list(r1.glob("r1_v*.html"))) if r1.exists() else 0
        ui_screens[scr] = cnt
        ui_total += cnt

    picks_count = 0
    if picks_file.exists():
        try:
            pdata = json.loads(picks_file.read_text(encoding="utf-8"))
            picks_count = int(pdata.get("total_verified") or len(pdata.get("picks") or []))
        except Exception:
            picks_count = 0

    total = max(total_songs, enriched_count, 1)
    s1_pct = round(100.0 * enriched_count / total, 1)
    s2_pct = round(min(100.0, 100.0 * ui_total / max(ui_target, 1)), 1)
    s3_pct = 100.0 if picks_count > 0 else 0.0

    step_label = {
        1: f"Step 1 of 3 running: enriching library ({enriched_count} / {total} songs, ETA {eff_eta}).",
        2: f"Step 2 of 3 running: building UI Tournament arenas ({ui_total} / {ui_target} prototypes).",
        3: "Step 3 of 3 running: mining Last.fm plays and verifying albums on MusicBrainz.",
        4: f"All 3 steps finished: {enriched_count} songs enriched, {ui_total} UI prototypes, {picks_count} verified albums.",
    }.get(eff_step, "Running...")

    return {
        "updated_at": datetime.now().strftime("%H:%M:%S"),
        "active_step": eff_step,
        "step_label": step_label,
        "eta_text": eff_eta,
        "total_songs": total,
        "enriched_count": enriched_count,
        "consensus_count": consensus_count,
        "translations": translations,
        "err_count": eff_err,
        "s1_pct": s1_pct,
        "s2_pct": s2_pct,
        "s3_pct": s3_pct,
        "ui_total": ui_total,
        "ui_target": ui_target,
        "ui_summary": (
            f"dj-hud: {ui_screens['dj-hud']}/8 · "
            f"stage: {ui_screens['stage']}/8 · "
            f"picks: {ui_screens['picks']}/8"
        ),
        "picks_count": picks_count,
        "top_scenes": [{"name": n, "count": float(c)} for n, c in scene_counts.most_common(7)],
        "recent_rows": recent_rows,
        "log_lines": log_lines or ["(waiting for log output)"],
    }


def write_status_file(status_path: Path, snapshot: dict[str, Any]) -> None:
    """Atomically write status.json using a PID-unique temp file to prevent writer races."""
    status_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = status_path.with_name(f".{status_path.name}.{os.getpid()}.tmp")
    tmp.write_text(json.dumps(snapshot, ensure_ascii=False), encoding="utf-8")
    tmp.replace(status_path)
