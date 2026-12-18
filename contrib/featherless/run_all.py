"""Run all three Featherless Navidrome steps in order (Step 1 -> Step 2 -> Step 3).

1. One-pass library enrichment over all djanalysis songs (resumable, updates SQLite FTS5 every 25 songs)
2. UI Design Tournament Round 1 for all 3 Navidrome screens (dj-hud, stage, picks) + unified hub
3. Deep Picks for You album discovery from Last.fm history + MusicBrainz verification (zero AI liner notes)

Sends KDE Plasma notifications via `mercury` as each step finishes.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from . import discover_picks, enrich, ui_tournament
from .mercury import ProgressBar, notify
from .status import build_status_snapshot, write_status_file


def write_tournament_hub(out_dir: Path, round_num: int = 1) -> Path:
    """Create a simple dark-mode hub linking all 3 UI Tournament arenas."""
    hub_path = out_dir / "ui-tournament" / "index.html"
    hub_path.parent.mkdir(parents=True, exist_ok=True)
    cards = []
    for screen, label, desc in (
        ("dj-hud", "DJ Transition HUD", "Live blend countdown, EQ/stem cues, Why? pills, and quick thumbs up/down."),
        ("stage", "Now Playing Stage", "Full-screen ambient view, album artwork, synced lyrics, and Original/Translated toggle."),
        ("picks", "Picks for You Wall", "Clean record-store discovery wall with filter chips, seed tags, and Find action (no AI notes)."),
    ):
        arena = f"{screen}/round_{round_num}/arena.html"
        manifest = out_dir / "ui-tournament" / screen / f"round_{round_num}" / "manifest.json"
        count = 0
        if manifest.exists():
            try:
                count = len(json.loads(manifest.read_text(encoding="utf-8")))
            except Exception:
                count = 0
        cards.append(
            f"""<a class="card" href="{arena}">
              <div class="tag">Round {round_num} · {count} variants</div>
              <h2>{label}</h2>
              <p>{desc}</p>
              <span class="cta">Open Left-vs-Right Arena →</span>
            </a>"""
        )

    html = f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Navidrome UI Design Tournament — All 3 Screens</title>
<style>
  :root {{
    --bg: #0c0e14; --surface: #151924; --border: #283044;
    --text: #edf2f9; --muted: #94a0b8; --accent: #7c9cff; --green: #3ddc97;
  }}
  * {{ box-sizing: border-box; margin: 0; padding: 0; }}
  body {{
    font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    background: var(--bg); color: var(--text); padding: 48px 24px; line-height: 1.5;
  }}
  .wrap {{ max-width: 980px; margin: 0 auto; }}
  h1 {{ font-size: 1.7rem; margin-bottom: 8px; }}
  .sub {{ color: var(--muted); margin-bottom: 28px; }}
  .grid {{ display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 16px; }}
  a.card {{
    display: flex; flex-direction: column; gap: 10px; text-decoration: none; color: inherit;
    background: var(--surface); border: 1px solid var(--border); border-radius: 14px; padding: 20px;
    transition: border-color 0.15s ease, transform 0.15s ease;
  }}
  a.card:hover {{ border-color: var(--accent); transform: translateY(-2px); }}
  .tag {{ font-size: 0.75rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; color: var(--green); }}
  h2 {{ font-size: 1.15rem; }}
  p {{ font-size: 0.9rem; color: var(--muted); flex: 1; }}
  .cta {{ font-size: 0.85rem; font-weight: 600; color: var(--accent); margin-top: 6px; }}
</style>
</head>
<body>
<div class="wrap">
  <h1>Navidrome UI Design Tournament</h1>
  <p class="sub">Pick a screen below to start Left-vs-Right voting (keys A/← and D/→). Save Winners JSON when done to evolve Round 2.</p>
  <div class="grid">{''.join(cards)}</div>
</div>
</body>
</html>"""
    hub_path.write_text(html, encoding="utf-8")
    return hub_path


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run all 3 Featherless Navidrome pipelines in order")
    parser.add_argument("--out-dir", default=str(enrich.DEFAULT_OUT_DIR))
    parser.add_argument("--enrich-workers", type=int, default=2)
    parser.add_argument("--ui-count", type=int, default=8, help="Variants per screen (up to 12)")
    parser.add_argument("--ui-workers", type=int, default=2)
    parser.add_argument("--skip-step1", action="store_true")
    parser.add_argument("--skip-step2", action="store_true")
    parser.add_argument("--skip-step3", action="store_true")
    args = parser.parse_args(argv)

    out_dir = Path(args.out_dir)
    status_path = out_dir / "status.json"
    cache_dir = enrich.DEFAULT_CACHE_DIR

    def _write_step(step_num: int, eta_text: str = "—") -> None:
        try:
            snap = build_status_snapshot(
                cache_dir=cache_dir,
                out_dir=out_dir,
                active_step=step_num,
                eta_text=eta_text,
                ui_target=args.ui_count * 3,
            )
            write_status_file(status_path, snap)
        except Exception:
            pass

    # STEP 1: Library Enrichment
    if not args.skip_step1:
        print("\n========== STEP 1/3: Library Enrichment ==========", flush=True)
        _write_step(1)
        rc1 = enrich.main([
            "run",
            "--out-dir", str(out_dir),
            "--status-file", str(status_path),
            "--workers", str(args.enrich_workers),
        ])
        if rc1 == 0:
            notify("Step 1 done: Navidrome library enrichment complete", open_path=out_dir)
        else:
            notify("Step 1 finished with some song errors (resumable)", open_path=out_dir, failed=True)
            print(f"Step 1 exited with {rc1}; continuing to Step 2 (re-run Step 1 later to retry failed songs).", file=sys.stderr, flush=True)

    # STEP 2: UI Design Tournament (all 3 screens)
    if not args.skip_step2:
        print("\n========== STEP 2/3: Navidrome UI Tournament (all 3 screens) ==========", flush=True)
        _write_step(2, "~5m")
        bar2 = ProgressBar("Navidrome UI Tournament (3 screens)", total=3)
        rc2 = 0
        for idx, scr in enumerate(("dj-hud", "stage", "picks"), 1):
            bar2.update(idx - 1, status=f"Generating {scr} ({args.ui_count} variants)")
            r = ui_tournament.main([
                "generate",
                "--screen", scr,
                "--count", str(args.ui_count),
                "--workers", str(args.ui_workers),
                "--out-dir", str(out_dir / "ui-tournament"),
            ])
            if r != 0:
                rc2 = r
            bar2.update(idx, status=f"Finished {scr}")
            _write_step(2, f"~{max(0, 3 - idx) * 2}m")
        hub = write_tournament_hub(out_dir, round_num=1)
        if rc2 == 0:
            bar2.finish("All 3 UI Tournament arenas ready")
            notify("Step 2 done: Navidrome UI Tournament ready (all 3 screens)", open_path=hub)
        else:
            bar2.fail("Some UI variants failed")
            notify("Step 2 finished with partial UI variants", open_path=hub, failed=True)

    # STEP 3: Picks for You Discovery Stockpile
    if not args.skip_step3:
        print("\n========== STEP 3/3: Deep Picks for You Stockpile ==========", flush=True)
        _write_step(3, "~4m")
        bar3 = ProgressBar("Navidrome Picks for You discovery + MusicBrainz verify")
        picks_file = out_dir / "picks_stockpile.json"
        rc3 = discover_picks.main(["run", "--out-file", str(picks_file)])
        if rc3 == 0:
            bar3.finish("Verified Picks for You stockpile saved")
            notify("Step 3 done: Verified Picks for You stockpile saved", open_path=picks_file)
        else:
            bar3.fail("Picks discovery failed")
            notify("Step 3 failed: Picks for You discovery", failed=True)
            return rc3

    _write_step(4, "0m")
    print("\n========== ALL 3 STEPS COMPLETE ==========", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
