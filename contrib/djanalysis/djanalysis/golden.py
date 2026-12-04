"""Golden regression suite for the Auto-DJ planner, built from real listener ratings.

Imports thumbs-up/down ratings (`dj-feedback.jsonl`) and manual queue-override preferences
(`dj-mix-log.jsonl`) into a private local fixture file (default `~/hdd/djanalysis/golden.json`),
then replays every fixture against the live Go `core/djmix` planner and cached library analyses.
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path
from typing import Any

from .analyse import HOME
from .metrics import load_jsonl

DEFAULT_GOLDEN_PATH = HOME / "golden.json"
REPO_ROOT = Path(__file__).resolve().parents[3]


def _case_key(c: dict[str, Any]) -> tuple[str, str, str, str]:
    return (
        str(c.get("kind") or ""),
        str(c.get("fromId") or ""),
        str(c.get("toId") or ""),
        str(c.get("preferOverId") or ""),
    )


def _label_from_feedback(row: dict[str, Any], side: str) -> str:
    ctx = row.get("context") or {}
    lbl = (ctx.get(side) or {}).get("label")
    if lbl:
        return str(lbl)
    artist = row.get(f"{side}_artist") or ""
    title = row.get(f"{side}_title") or ""
    if artist and title:
        return f"{artist} - {title}"
    return str(row.get(f"{side}Id") or row.get(f"{side}_id") or "")


def feedback_to_case(row: dict[str, Any]) -> dict[str, Any] | None:
    """Convert one DJ feedback JSONL row into a golden regression fixture."""
    target = row.get("target")
    if target not in {"song", "transition"}:
        return None
    from_id = str(row.get("fromId") or row.get("from_id") or "")
    to_id = str(row.get("toId") or row.get("to_id") or "")
    if not from_id or not to_id:
        return None

    rating = int(row.get("rating") or 0)
    expect = "good" if rating > 0 else "bad"
    tags = list(row.get("tags") or [])
    comment = (row.get("comment") or "").strip()

    case: dict[str, Any] = {
        "id": str(row.get("id") or f"{target}-{from_id[:6]}-{to_id[:6]}"),
        "kind": target,
        "expect": expect,
        "fromId": from_id,
        "toId": to_id,
        "fromLabel": _label_from_feedback(row, "from"),
        "toLabel": _label_from_feedback(row, "to"),
    }
    if tags:
        case["tags"] = tags
    if comment:
        case["comment"] = comment

    if target == "song":
        if expect == "bad":
            case["minRank"] = 5
        else:
            case["maxRankPct"] = 0.25
    else:
        ctx = row.get("context") or {}
        plan = (ctx.get("client") or {}).get("plan") or {}
        tr = plan.get("transition") or {}
        planned_type = tr.get("type") or ""
        planned_bars = int(tr.get("bars") or 0)
        if expect == "bad":
            forbid: list[str] = []
            if planned_type == "cut" or "too abrupt" in tags:
                forbid.append("cut")
            if forbid:
                case["forbidTypes"] = forbid
            if "vocals overlapped" in tags and planned_bars >= 16:
                case["maxBars"] = 8
        else:
            case["forbidTypes"] = ["cut"]

    return case


def override_to_case(ev: dict[str, Any]) -> dict[str, Any] | None:
    """Convert a manual queue_override replacement event into a pairwise golden case."""
    if ev.get("kind") != "queue_override":
        return None
    from_id = str(ev.get("fromId") or "")
    to_id = str(ev.get("toId") or "")
    pref_id = str(ev.get("replacedById") or "")
    if not from_id or not to_id or not pref_id:
        return None
    return {
        "id": f"override-{from_id[:6]}-{to_id[:6]}-{pref_id[:6]}",
        "kind": "song",
        "expect": "bad",
        "fromId": from_id,
        "toId": to_id,
        "preferOverId": pref_id,
        "fromLabel": str(ev.get("from") or from_id),
        "toLabel": str(ev.get("to") or to_id),
        "comment": f"manual override preferred {ev.get('replacedBy') or pref_id}",
    }


def merge_golden_cases(
    existing: list[dict[str, Any]],
    feedback_rows: list[dict[str, Any]],
    log_rows: list[dict[str, Any]] | None = None,
) -> tuple[list[dict[str, Any]], int]:
    """Merge new cases from feedback & queue overrides into existing fixtures without clobbering edits."""
    merged = list(existing)
    seen = {_case_key(c) for c in merged}
    added = 0

    for row in feedback_rows:
        case = feedback_to_case(row)
        if not case:
            continue
        k = _case_key(case)
        if k in seen:
            continue
        seen.add(k)
        merged.append(case)
        added += 1

    for ev in log_rows or []:
        case = override_to_case(ev)
        if not case:
            continue
        k = _case_key(case)
        if k in seen:
            continue
        seen.add(k)
        merged.append(case)
        added += 1

    return merged, added


def run_golden_suite(cases_path: Path, cache_dir: Path, repo_root: Path = REPO_ROOT) -> list[dict[str, Any]]:
    """Evaluate golden cases via `go run ./contrib/djanalysis/golden_cli.go` against cached analyses."""
    cmd = [
        "go",
        "run",
        "./contrib/djanalysis/golden_cli.go",
        "--cache",
        str(cache_dir),
        "--cases",
        str(cases_path),
    ]
    res = subprocess.run(cmd, cwd=repo_root, capture_output=True, text=True, check=False)
    if res.returncode != 0:
        raise RuntimeError(f"golden_cli failed ({res.returncode}): {res.stderr.strip()}")
    return json.loads(res.stdout)


def format_golden_report(results: list[dict[str, Any]]) -> str:
    passed = sum(1 for r in results if r.get("passed") and not r.get("skipped"))
    failed = [r for r in results if not r.get("passed")]
    skipped = sum(1 for r in results if r.get("skipped"))
    active = len(results) - skipped

    lines = [
        f"Golden Regression Suite: {passed}/{active} passed, {len(failed)} failed, {skipped} skipped",
        "",
    ]
    for r in results:
        status = "SKIP" if r.get("skipped") else ("PASS" if r.get("passed") else "FAIL")
        kind = f"{r['kind']}:{r['expect']}"
        if r["kind"] == "song":
            detail = f"rank #{r.get('rank', '?')}/{r.get('candidates', '?')} (score {r.get('score', 0):.3f})"
        else:
            tr = r.get("transition") or {}
            detail = (
                f"{tr.get('type', '?')} {tr.get('bars', 0)}b "
                f"out={r.get('outFrac', 0)*100:.0f}%"
            )
        reason = f" -- {r['reason']}" if r.get("reason") else ""
        lines.append(f"[{status}] ({kind:14s}) {r['pair']} | {detail}{reason}")

    return "\n".join(lines) + "\n"


def import_golden_file(
    out_path: Path,
    feedback_paths: list[Path],
    log_paths: list[Path] | None = None,
) -> tuple[int, int]:
    existing: list[dict[str, Any]] = []
    if out_path.exists():
        existing = json.loads(out_path.read_text(encoding="utf-8"))
    fb_rows = load_jsonl(feedback_paths)
    log_rows = load_jsonl(log_paths or [])
    merged, added = merge_golden_cases(existing, fb_rows, log_rows)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(merged, indent=2) + "\n", encoding="utf-8")
    return len(merged), added
