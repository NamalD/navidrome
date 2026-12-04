"""Versioned single-user DJ metrics scorecard and drift report.

Reads explicit ratings (`dj-feedback.jsonl`) and optional passive runtime/outcome logs
(`dj-mix-log.jsonl`), grouping both by app build version (`appVersion`) so changes can be
evaluated with small-n uncertainty bounds (95% Wilson score intervals) and sequential drift
monitors (EWMA + Bernoulli CUSUM).
"""

from __future__ import annotations

import json
import math
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

Z_95 = 1.959963984540054
BEATMATCHED_TYPES = {"blend", "filter", "duck", "stem_blend"}


def wilson_interval(successes: int, total: int, z: float = Z_95) -> tuple[float, float]:
    """95% Wilson score interval for a binomial proportion k / n (Brown, Cai & DasGupta 2001)."""
    if total <= 0:
        return (0.0, 0.0)
    p = max(0.0, min(1.0, successes / total))
    z2 = z * z
    denom = 1.0 + z2 / total
    center = (p + z2 / (2.0 * total)) / denom
    half = (z * math.sqrt((p * (1.0 - p) + z2 / (4.0 * total)) / total)) / denom
    return (max(0.0, center - half), min(1.0, center + half))


def rate_summary(positive: int, total: int) -> dict[str, Any]:
    lo, hi = wilson_interval(positive, total)
    return {
        "positive": positive,
        "total": total,
        "rate": (positive / total) if total > 0 else None,
        "wilson95": [round(lo, 4), round(hi, 4)] if total > 0 else None,
    }


def ewma_series(values: list[float], lam: float = 0.2, initial: float | None = None) -> list[float]:
    """Exponentially weighted moving average (Roberts 1959) over sequential observations."""
    if not values:
        return []
    z = values[0] if initial is None else initial
    out: list[float] = []
    for x in values:
        z = lam * x + (1.0 - lam) * z
        out.append(round(z, 4))
    return out


def bernoulli_cusum(
    failures: list[int],
    p0: float = 0.25,
    p1: float = 0.50,
    h: float = 4.0,
) -> tuple[list[float], list[int]]:
    """One-sided log-likelihood-ratio Bernoulli CUSUM detecting upward failure-rate drift."""
    if not failures:
        return ([], [])
    p0 = max(1e-6, min(1.0 - 1e-6, p0))
    p1 = max(p0 + 1e-6, min(1.0 - 1e-6, p1))
    w_fail = math.log(p1 / p0)
    w_ok = math.log((1.0 - p1) / (1.0 - p0))
    s = 0.0
    series: list[float] = []
    alerts: list[int] = []
    for idx, x in enumerate(failures):
        s = max(0.0, s + (w_fail if x else w_ok))
        series.append(round(s, 4))
        if s >= h:
            alerts.append(idx)
    return (series, alerts)


def load_jsonl(paths: list[Path]) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for path in paths:
        if not path.exists():
            continue
        for line in path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                rows.append(json.loads(line))
            except ValueError:
                continue
    return rows


def _version_of(row: dict[str, Any]) -> str:
    v = (row.get("appVersion") or "").strip()
    if v:
        return v
    ctx = row.get("context") or {}
    cli = ctx.get("client") or {}
    ui_v = (cli.get("uiVersion") or row.get("uiVersion") or "").strip()
    return ui_v or "(unversioned)"


def _ts_of(row: dict[str, Any]) -> str:
    return str(row.get("createdAt") or row.get("created_at") or row.get("ts") or "")


def _actual_transition_type(row: dict[str, Any]) -> str:
    ctx = row.get("context") or {}
    cli = ctx.get("client") or {}
    mix = cli.get("mix") or {}
    plan = cli.get("plan") or {}
    tr = plan.get("transition") or {}
    actual = mix.get("actualType") or tr.get("type") or "unknown"
    if mix.get("kind") == "mix_fallback":
        return f"{tr.get('type') or 'blend'}->{actual}(fallback)"
    return actual


def _pair_label(row: dict[str, Any]) -> str:
    ctx = row.get("context") or {}
    f_lbl = (ctx.get("from") or {}).get("label") or row.get("from") or row.get("fromId") or row.get("from_id") or "?"
    t_lbl = (ctx.get("to") or {}).get("label") or row.get("to") or row.get("toId") or row.get("to_id") or "?"
    return f"{f_lbl} -> {t_lbl}"


def summarise_metrics(
    feedback_rows: list[dict[str, Any]],
    log_rows: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Compute per-version explicit and passive scorecards, tag/type breakdowns, and drift alerts."""
    log_rows = log_rows or []

    first_seen: dict[str, str] = {}

    def touch_version(ver: str, ts: str) -> None:
        if ver not in first_seen or (ts and (not first_seen[ver] or ts < first_seen[ver])):
            first_seen[ver] = ts

    fb_by_ver: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for r in sorted(feedback_rows, key=_ts_of):
        ver = _version_of(r)
        touch_version(ver, _ts_of(r))
        fb_by_ver[ver].append(r)

    logs_by_ver: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for r in sorted(log_rows, key=_ts_of):
        kind = r.get("kind")
        if kind not in {"play_outcome", "queue_override", "mix_start", "mix_fallback"}:
            continue
        ver = _version_of(r)
        touch_version(ver, _ts_of(r))
        logs_by_ver[ver].append(r)

    ordered_versions = sorted(first_seen.keys(), key=lambda v: (first_seen[v] or "9999", v))

    versions_out: list[dict[str, Any]] = []
    all_explicit_failures: list[int] = []
    all_passive_rejections: list[int] = []
    commented_failures: list[dict[str, Any]] = []
    override_pairs: list[dict[str, Any]] = []

    for ver in ordered_versions:
        fbs = fb_by_ver.get(ver, [])
        logs = logs_by_ver.get(ver, [])

        song_up = song_down = tr_up = tr_down = 0
        tags_up: Counter[str] = Counter()
        tags_down: Counter[str] = Counter()
        tr_types: dict[str, list[int]] = defaultdict(lambda: [0, 0])

        for r in fbs:
            rating = int(r.get("rating") or 0)
            target = r.get("target")
            all_explicit_failures.append(0 if rating > 0 else 1)
            for tag in r.get("tags") or []:
                (tags_up if rating > 0 else tags_down)[tag] += 1
            if target == "song":
                if rating > 0:
                    song_up += 1
                else:
                    song_down += 1
            elif target == "transition":
                tname = _actual_transition_type(r)
                if rating > 0:
                    tr_up += 1
                    tr_types[tname][0] += 1
                else:
                    tr_down += 1
                    tr_types[tname][1] += 1
            if rating < 0 and (r.get("comment") or "").strip():
                commented_failures.append({
                    "version": ver,
                    "ts": _ts_of(r)[:19],
                    "target": target,
                    "pair": _pair_label(r),
                    "tags": r.get("tags") or [],
                    "comment": (r.get("comment") or "").strip(),
                })

        # Passive outcomes & mix telemetry.
        passive_counts: Counter[str] = Counter()
        afk_completed = 0
        beatmatched_starts = 0
        fallbacks = 0
        for ev in logs:
            kind = ev.get("kind")
            if kind == "mix_start":
                if ev.get("plannedType") in BEATMATCHED_TYPES:
                    beatmatched_starts += 1
            elif kind == "mix_fallback":
                fallbacks += 1
            elif kind == "queue_override":
                passive_counts["queue_override"] += 1
                all_passive_rejections.append(1)
                if ev.get("replacedById"):
                    override_pairs.append({
                        "version": ver,
                        "ts": _ts_of(ev)[:19],
                        "from": ev.get("from") or ev.get("fromId") or "",
                        "rejected": ev.get("to") or ev.get("toId") or "",
                        "preferred": ev.get("replacedBy") or ev.get("replacedById") or "",
                        "reason": ev.get("reason") or "replaced",
                    })
            elif kind == "play_outcome":
                outcome = ev.get("outcome") or ""
                active = ev.get("activeSession", True)
                auto_added = ev.get("autoAdded", True)
                if outcome == "completed" and not active:
                    afk_completed += 1
                    continue
                if outcome == "skip_during_mix":
                    passive_counts["skip_during_mix"] += 1
                    all_passive_rejections.append(1)
                elif auto_added and outcome in {"early_skip", "mid_skip", "completed"}:
                    passive_counts[outcome] += 1
                    all_passive_rejections.append(1 if outcome == "early_skip" else 0)

        passive_rejects = (
            passive_counts["skip_during_mix"]
            + passive_counts["early_skip"]
            + passive_counts["queue_override"]
        )
        passive_total = (
            passive_rejects
            + passive_counts["mid_skip"]
            + passive_counts["completed"]
        )

        tr_breakdown = {
            t: rate_summary(counts[0], counts[0] + counts[1])
            for t, counts in sorted(tr_types.items())
        }

        versions_out.append({
            "version": ver,
            "firstSeen": first_seen[ver][:19] if first_seen[ver] else "",
            "explicit": {
                "song": rate_summary(song_up, song_up + song_down),
                "transition": rate_summary(tr_up, tr_up + tr_down),
                "tagsDown": dict(tags_down.most_common()),
                "tagsUp": dict(tags_up.most_common()),
                "transitionTypes": tr_breakdown,
            },
            "passive": {
                "earlyRejection": rate_summary(passive_rejects, passive_total),
                "counts": dict(passive_counts),
                "afkCompleted": afk_completed,
                "fallback": rate_summary(fallbacks, beatmatched_starts + fallbacks),
            },
        })

    exp_ewma = ewma_series([float(x) for x in all_explicit_failures], lam=0.2)
    exp_cusum, exp_alerts = bernoulli_cusum(all_explicit_failures, p0=0.30, p1=0.55, h=4.0)
    pas_ewma = ewma_series([float(x) for x in all_passive_rejections], lam=0.2)
    pas_cusum, pas_alerts = bernoulli_cusum(all_passive_rejections, p0=0.20, p1=0.45, h=4.0)

    return {
        "totals": {
            "explicitRatings": len(all_explicit_failures),
            "passiveActiveEvents": len(all_passive_rejections),
        },
        "versions": versions_out,
        "drift": {
            "explicitFailureEwmaLatest": exp_ewma[-1] if exp_ewma else None,
            "explicitCusumLatest": exp_cusum[-1] if exp_cusum else None,
            "explicitCusumAlerts": len(exp_alerts),
            "passiveRejectionEwmaLatest": pas_ewma[-1] if pas_ewma else None,
            "passiveCusumLatest": pas_cusum[-1] if pas_cusum else None,
            "passiveCusumAlerts": len(pas_alerts),
        },
        "commentedFailures": commented_failures,
        "overridePairs": override_pairs,
    }


def _fmt_rate(r: dict[str, Any]) -> str:
    if r["total"] == 0 or r["rate"] is None or r["wilson95"] is None:
        return "—"
    lo, hi = r["wilson95"]
    return f"{r['positive']}/{r['total']} ({r['rate']*100:.0f}%, 95% [{lo*100:.0f}–{hi*100:.0f}%])"


def format_markdown(summary: dict[str, Any]) -> str:
    lines: list[str] = [
        "# DJ Version Scorecard",
        "",
        f"Explicit ratings: **{summary['totals']['explicitRatings']}** | "
        f"Active passive DJ outcomes: **{summary['totals']['passiveActiveEvents']}**",
        "",
        "## By app version",
        "",
        "| Version | First seen | Song approval (95% Wilson) | Transition approval (95% Wilson) | Passive early-rejection (95% Wilson) | Beat-lock fallback |",
        "|---|---|---|---|---|---|",
    ]
    for v in summary["versions"]:
        exp = v["explicit"]
        pas = v["passive"]
        lines.append(
            f"| `{v['version']}` | {v['firstSeen'][:10] or '—'} | "
            f"{_fmt_rate(exp['song'])} | {_fmt_rate(exp['transition'])} | "
            f"{_fmt_rate(pas['earlyRejection'])} | {_fmt_rate(pas['fallback'])} |"
        )

    lines.extend(["", "## Failure tags & transition types by version", ""])
    for v in summary["versions"]:
        exp = v["explicit"]
        pas = v["passive"]
        lines.append(f"### `{v['version']}`")
        if exp["tagsDown"]:
            tag_str = ", ".join(f"{k}: {n}" for k, n in exp["tagsDown"].items())
            lines.append(f"- Negative tags: {tag_str}")
        else:
            lines.append("- Negative tags: none")
        if exp["transitionTypes"]:
            tr_str = "; ".join(f"{t} {_fmt_rate(r)}" for t, r in exp["transitionTypes"].items())
            lines.append(f"- Transition types: {tr_str}")
        if pas["counts"] or pas["afkCompleted"]:
            cnt = pas["counts"]
            lines.append(
                f"- Passive breakdown (active): skip_during_mix={cnt.get('skip_during_mix', 0)}, "
                f"early_skip={cnt.get('early_skip', 0)}, queue_override={cnt.get('queue_override', 0)}, "
                f"mid_skip={cnt.get('mid_skip', 0)}, completed={cnt.get('completed', 0)} "
                f"(AFK completed excluded: {pas['afkCompleted']})"
            )
        lines.append("")

    d = summary["drift"]
    lines.extend(["## Sequential drift monitor (EWMA & Bernoulli CUSUM)", ""])
    if d["explicitFailureEwmaLatest"] is not None:
        lines.append(
            f"- Explicit thumbs-down EWMA (λ=0.2): **{d['explicitFailureEwmaLatest']*100:.1f}%** "
            f"| CUSUM: {d['explicitCusumLatest']:.2f} (alerts: {d['explicitCusumAlerts']})"
        )
    if d["passiveRejectionEwmaLatest"] is not None:
        lines.append(
            f"- Passive early-rejection EWMA (λ=0.2): **{d['passiveRejectionEwmaLatest']*100:.1f}%** "
            f"| CUSUM: {d['passiveCusumLatest']:.2f} (alerts: {d['passiveCusumAlerts']})"
        )

    if summary["commentedFailures"]:
        lines.extend(["", "## Commented negative ratings (regression candidates)", ""])
        for c in summary["commentedFailures"]:
            tags = f" [{', '.join(c['tags'])}]" if c["tags"] else ""
            lines.append(
                f"- `{c['version']}` {c['ts'][:10]} **{c['target']}** `{c['pair']}`{tags}: {c['comment']}"
            )

    if summary["overridePairs"]:
        lines.extend(["", "## Manual queue overrides (pairwise preferences)", ""])
        for o in summary["overridePairs"]:
            lines.append(
                f"- `{o['version']}` {o['ts'][:10]} after `{o['from']}`: preferred `{o['preferred']}` over `{o['rejected']}` ({o['reason']})"
            )

    return "\n".join(lines) + "\n"
