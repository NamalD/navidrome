"""djanalysis: analyse the Navidrome library for the DJ mixer.

    djanalysis run [--limit N] [--id SONG_ID ...] [--force] [--dry-run]
    djanalysis regrid [--dry-run]
    djanalysis upload

Downloads each song that has no current analysis, analyses it on the GPU, saves the result as
<cache>/<song id>.json and deletes the download. A song is analysed again when its file size or the analysis
schema changes. Stops (exit code 75) when a game starts using the GPU, so a timer can try again later.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

# TensorFlow (inside Essentia) logs its GPU probing to stderr unless told not to; set before it loads.
os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "3")

from .analyse import HOME, SCHEMA_VERSION, STEM_SCHEMA_VERSION  # noqa: E402
from .subsonic import Client, Uploader  # noqa: E402

CACHE = HOME / "cache"
STEMS = HOME / "stems"
TMP = HOME / "tmp"
EX_TEMPFAIL = 75

# Processes that use the GPU but are not games.
GPU_OK = ("kwin_wayland", "Xwayland", "plasmashell", "firefox", "chrome", "python", "ollama", "mpv", "vlc")


def game_running() -> str | None:
    """A game process using the GPU, if any: a Windows .exe under Proton, or anything from steamapps."""
    try:
        out = subprocess.run(["nvidia-smi", "--query-compute-apps=process_name", "--format=csv,noheader"],
                             capture_output=True, text=True, timeout=20).stdout
        gfx = subprocess.run(["nvidia-smi"], capture_output=True, text=True, timeout=20).stdout
    except (OSError, subprocess.TimeoutExpired):
        return None
    for line in (out + "\n" + gfx).splitlines():
        low = line.lower()
        if ".exe" in low or "steamapps" in low or "wine" in low:
            return line.strip()
    return None


def is_current(path: Path, song: dict, want_stems: bool = False) -> bool:
    try:
        data = json.loads(path.read_text())
    except (OSError, ValueError):
        return False
    want_schema = STEM_SCHEMA_VERSION if want_stems else SCHEMA_VERSION
    return (
        data.get("schema", 0) >= want_schema
        and data.get("source", {}).get("size") == song.get("size")
        and (not want_stems or bool(data.get("stems")))
    )


def free_vram_mb() -> int | None:
    try:
        out = subprocess.run(
            ["nvidia-smi", "--query-gpu=memory.free", "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=10,
        ).stdout.strip()
        return int(out.splitlines()[0].strip()) if out else None
    except (OSError, ValueError, IndexError, subprocess.TimeoutExpired):
        return None


def resolve_device(requested: str) -> str:
    if requested != "auto":
        return requested
    free = free_vram_mb()
    if free is not None and free >= 1024:
        return "cuda"
    return "cpu"


def can_upgrade_v1(path: Path, song: dict) -> dict | None:
    try:
        data = json.loads(path.read_text())
    except (OSError, ValueError):
        return None
    if data.get("schema") == 1 and data.get("source", {}).get("size") == song.get("size"):
        return data
    return None


def run(args: argparse.Namespace) -> int:
    CACHE.mkdir(parents=True, exist_ok=True)
    TMP.mkdir(parents=True, exist_ok=True)
    client = Client.from_settings()
    songs = client.songs()
    if args.id:
        songs = [s for s in songs if s["id"] in set(args.id)]
    want_stems = bool(getattr(args, "stems", False))
    todo = [s for s in songs if args.force or not is_current(CACHE / f"{s['id']}.json", s, want_stems=want_stems)]
    if args.limit:
        todo = todo[: args.limit]
    print(f"{len(songs)} songs, {len(todo)} to analyse", flush=True)
    if not todo or args.dry_run:
        return 0
    ignore_game = bool(getattr(args, "ignore_game", False))
    device = resolve_device(getattr(args, "device", "auto"))
    if not ignore_game and device == "cuda" and (game := game_running()):
        print(f"a game is using the GPU ({game}); not starting", flush=True)
        return EX_TEMPFAIL

    from .analyse import Models, analyse, decode, upgrade_to_v2

    models = None
    failed = 0
    upgraded = 0
    start = time.time()
    for n, song in enumerate(todo, 1):
        if not ignore_game and device == "cuda" and n % 10 == 0 and (game := game_running()):
            print(f"a game started using the GPU ({game}); stopping after {n - 1}", flush=True)
            return EX_TEMPFAIL
        label = f"{song.get('artist')} - {song.get('title')}"
        out = CACHE / f"{song['id']}.json"

        # Fast incremental upgrade from cached schema 1 -> schema 2 without re-running GPU models.
        v1 = None if (args.force or want_stems) else can_upgrade_v1(out, song)
        if v1 is not None:
            try:
                audio = None
                if not v1.get("beatless"):
                    with tempfile.TemporaryDirectory(dir=TMP) as tmp:
                        f = client.download(song["id"], Path(tmp) / f"track.{song.get('suffix', 'bin')}")
                        audio = decode(f)
                result = upgrade_to_v2(v1, audio)
                upgraded += 1
            except Exception as e:
                failed += 1
                print(f"[{n}/{len(todo)}] FAILED upgrade {label}: {e}", flush=True)
                continue
        else:
            if models is None:
                print(f"loading models on {device}...", flush=True)
                models = Models.load(device=device)
            with tempfile.TemporaryDirectory(dir=TMP) as tmp:
                try:
                    f = client.download(song["id"], Path(tmp) / f"track.{song.get('suffix', 'bin')}")
                    stems_dir = STEMS / song["id"] if want_stems else None
                    result = analyse(models, f, stems_dir=stems_dir)
                except Exception as e:  # one bad file must not stop the run
                    failed += 1
                    print(f"[{n}/{len(todo)}] FAILED {label}: {e}", flush=True)
                    continue
            result["source"] = {k: song.get(k) for k in ("id", "size", "suffix", "artist", "title", "album", "duration")}

        tmp_out = out.with_suffix(".json.tmp")
        # allow_nan=False: NaN is not JSON, and Navidrome would refuse the upload.
        tmp_out.write_text(json.dumps(result, separators=(",", ":"), allow_nan=False))
        tmp_out.replace(out)
        k = result["key"]
        tag = "upgraded" if v1 is not None else "analysed"
        print(f"[{n}/{len(todo)}] ({tag}) {label}: {result['bpm']:.1f} BPM{' (beatless)' if result['beatless'] else ''}, "
              f"{k['name']} {k['camelot']} ({k['confidence']})", flush=True)
    print(f"done in {time.time() - start:.0f}s ({upgraded} upgraded, {len(todo) - upgraded - failed} full, {failed} failed)", flush=True)
    return 1 if failed else 0


def regrid(args: argparse.Namespace) -> int:
    """Refits every cached analysis's beat grid (bpm, grid) from its stored beats, after a change to fit_grid.

    Needs no audio and no GPU; the beats themselves are kept. Run `upload` afterwards.
    """
    import numpy as np

    from .music import fit_grid

    changed = 0
    shifts = []
    files = sorted(CACHE.glob("*.json"))
    for f in files:
        data = json.loads(f.read_text())
        beats = np.asarray(data.get("beats") or [], dtype=float)
        grid = fit_grid(beats)
        bpm = grid["bpm"] if grid else 0.0
        if grid == data.get("grid") and bpm == data.get("bpm"):
            continue
        if data.get("bpm") and bpm:
            shifts.append(bpm / data["bpm"] - 1)
        changed += 1
        if args.dry_run:
            continue
        data["grid"], data["bpm"] = grid, bpm
        tmp_out = f.with_suffix(".json.tmp")
        tmp_out.write_text(json.dumps(data, separators=(",", ":"), allow_nan=False))
        tmp_out.replace(f)
    s = np.abs(np.array(shifts)) if shifts else np.zeros(1)
    print(f"{len(files)} analyses, {changed} {'would change' if args.dry_run else 'refitted'}; "
          f"BPM moved by a median {np.median(s) * 100:.2f}%, over 1% in {int((s > 0.01).sum())}")
    return 0


def upload(_: argparse.Namespace) -> int:
    """Sends every cached analysis whose checksum differs from the one Navidrome holds."""
    import hashlib
    import urllib.error

    up = Uploader.from_settings()
    remote = up.checksums()
    sent = failed = 0
    files = sorted(CACHE.glob("*.json"))
    for f in files:
        body = f.read_bytes()
        if remote.get(f.stem) == hashlib.sha256(body).hexdigest():
            continue
        try:
            up.put(f.stem, body)
            sent += 1
            # Upload cached intro/outro stem clips alongside updated schema 3 analyses.
            stem_dir = STEMS / f.stem
            if stem_dir.is_dir():
                for clip in sorted(stem_dir.glob("*.flac")):
                    up.put_stem(f.stem, clip.stem, clip.read_bytes())
        except urllib.error.HTTPError as e:
            # 404: the song has gone from the library since it was analysed.
            failed += 1
            print(f"upload {f.stem}: HTTP {e.code} {e.read(200).decode(errors='replace')}", flush=True)
    print(f"{len(files)} analyses, {sent} uploaded, {len(files) - sent - failed} unchanged, {failed} failed")
    return 1 if failed else 0


def mood_pass(args: argparse.Namespace) -> int:
    """Computes Essentia Discogs-EffNet mood probabilities for cached songs missing `mood` (CPU-only, no GPU)."""
    from .analyse import Models, embedding_and_mood

    CACHE.mkdir(parents=True, exist_ok=True)
    TMP.mkdir(parents=True, exist_ok=True)
    client = Client.from_settings()
    songs = client.songs()
    if args.id:
        songs = [s for s in songs if s["id"] in set(args.id)]

    todo = []
    for s in songs:
        p = CACHE / f"{s['id']}.json"
        if not p.exists():
            continue
        try:
            data = json.loads(p.read_text())
        except (OSError, ValueError):
            continue
        if args.force or not data.get("mood"):
            todo.append((s, p, data))
    if args.limit:
        todo = todo[: args.limit]
    print(f"{len(songs)} songs, {len(todo)} need mood tags", flush=True)
    if not todo or args.dry_run:
        return 0

    effnet, heads = Models.load_effnet_and_moods()
    if not heads:
        print("no mood head .pb files found in ~/hdd/djanalysis/models; run `make setup` first", flush=True)
        return 1

    failed = 0
    start = time.time()
    for n, (song, out, data) in enumerate(todo, 1):
        label = f"{song.get('artist')} - {song.get('title')}"
        with tempfile.TemporaryDirectory(dir=TMP) as tmp:
            try:
                f = client.download(song["id"], Path(tmp) / f"track.{song.get('suffix', 'bin')}")
                emb, mood = embedding_and_mood(effnet, heads, f)
            except Exception as e:
                failed += 1
                print(f"[{n}/{len(todo)}] FAILED mood {label}: {e}", flush=True)
                continue
        if emb:
            data["embedding"] = emb
        if mood:
            data["mood"] = mood
        tmp_out = out.with_suffix(".json.tmp")
        tmp_out.write_text(json.dumps(data, separators=(",", ":"), allow_nan=False))
        tmp_out.replace(out)
        top = ", ".join(f"{k}={v:.2f}" for k, v in (mood or {}).items() if v >= 0.5) or "neutral"
        print(f"[{n}/{len(todo)}] (mood) {label}: {top}", flush=True)
    print(f"done in {time.time() - start:.0f}s, {failed} failed", flush=True)
    return 1 if failed else 0


def main() -> int:
    p = argparse.ArgumentParser(prog="djanalysis")
    sub = p.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run", help="analyse songs that have no current analysis")
    r.add_argument("--limit", type=int, default=0)
    r.add_argument("--id", action="append", default=[])
    r.add_argument("--force", action="store_true")
    r.add_argument("--stems", action="store_true", help="also extract intro/outro vocal+instrumental stem clips via Demucs")
    r.add_argument("--ignore-game", action="store_true", help="run even if a game is using the GPU")
    r.add_argument("--device", choices=["auto", "cuda", "cpu"], default="auto", help="torch device for beat_this (auto falls back to cpu when VRAM < 1 GB)")
    r.add_argument("-n", "--dry-run", action="store_true", help="only say how many songs need analysing")
    m = sub.add_parser("mood", help="populate Essentia mood classification tags on cached analyses (CPU-only)")
    m.add_argument("--limit", type=int, default=0)
    m.add_argument("--id", action="append", default=[])
    m.add_argument("--force", action="store_true")
    m.add_argument("-n", "--dry-run", action="store_true")
    g = sub.add_parser("regrid", help="refit cached beat grids from their beats (no audio needed)")
    g.add_argument("-n", "--dry-run", action="store_true", help="only say how many would change")
    sub.add_parser("upload", help="send new and changed analyses to Navidrome")
    args = p.parse_args()
    return {"run": run, "mood": mood_pass, "regrid": regrid, "upload": upload}[args.cmd](args)


if __name__ == "__main__":
    sys.exit(main())
