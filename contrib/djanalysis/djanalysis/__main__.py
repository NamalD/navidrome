"""djanalysis: analyse the Navidrome library for the DJ mixer.

    djanalysis run [--limit N] [--id SONG_ID ...] [--force] [--dry-run]
    djanalysis regrid [--dry-run]
    djanalysis lyrics [--limit N] [--id SONG_ID ...] [--force] [--writer claude|agy] [--model M] [--dry-run]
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

from .analyse import HOME, SCHEMA_VERSION, STEM_PARTS, STEM_SCHEMA_VERSION  # noqa: E402
from .status import (  # noqa: E402
    format_status,
    now_iso,
    query_systemd_timer,
    read_status,
    report_status,
    short_game_name,
    watch_loop,
)
from .subsonic import Client, Uploader, load_settings  # noqa: E402

CACHE = HOME / "cache"
LYRICS = HOME / "lyrics"
STEMS = HOME / "stems"
STEM_MANIFEST = HOME / "uploaded-stems.json"
VOCALS = HOME / "vocals"
TMP = HOME / "tmp"
FEEDBACK_FILE = HOME / "dj-feedback.jsonl"
MIX_LOG_FILE = HOME / "dj-mix-log.jsonl"
EX_TEMPFAIL = 75

# Processes that use the GPU but are not games.
GPU_OK = ("kwin_wayland", "Xwayland", "plasmashell", "firefox", "chrome", "python", "ollama", "mpv", "vlc")


def allowed_gpu_apps() -> list[str]:
    """Comma-separated case-insensitive substrings of GPU apps permitted to run alongside analysis."""
    raw = os.environ.get("DJ_ALLOWED_GPU_APPS")
    if raw is None:
        raw = load_settings().get("DJ_ALLOWED_GPU_APPS", "")
    return [part.strip().lower() for part in raw.split(",") if part.strip()]


# Wine/Proton system helpers (e.g. 2 MiB explorer.exe desktop shell) that accompany any Proton process
# and are not games themselves; real games still show up under their own executable line.
_WINE_SYSTEM_PREFIXES = ("c:\\windows\\system32\\", "c:\\windows\\syswow64\\")


def find_blocking_game(smi_output: str, allowed: list[str] | tuple[str, ...] = ()) -> str | None:
    """First non-whitelisted game line in nvidia-smi output, or None."""
    allow = [a.strip().lower() for a in allowed if a.strip()]
    for line in smi_output.splitlines():
        low = line.lower()
        if ".exe" in low or "steamapps" in low or "wine" in low:
            if any(p in low for p in _WINE_SYSTEM_PREFIXES):
                continue
            if any(a in low for a in allow):
                continue
            return line.strip()
    return None


def game_running() -> str | None:
    """A non-whitelisted game process using the GPU, if any: a Windows .exe under Proton, or anything from steamapps."""
    try:
        out = subprocess.run(
            ["nvidia-smi", "--query-compute-apps=process_name", "--format=csv,noheader"],
            capture_output=True, text=True, errors="replace", timeout=20,
        ).stdout
        gfx = subprocess.run(
            ["nvidia-smi"],
            capture_output=True, text=True, errors="replace", timeout=20,
        ).stdout
    except (OSError, subprocess.TimeoutExpired):
        return None
    return find_blocking_game(out + "\n" + gfx, allowed_gpu_apps())


def is_current(path: Path, song: dict, want_stems: bool = False) -> bool:
    try:
        data = json.loads(path.read_text())
    except (OSError, ValueError):
        return False
    if data.get("source", {}).get("size") != song.get("size"):
        return False
    # A track rescued from a false `beatless: true` classification via `regrid` has an empty `bar_energy_db`
    # and needs a normal analysis pass to populate per-bar energy, vocals, phrases, and sections.
    if not data.get("beatless") and "bar_energy_db" in data and not data["bar_energy_db"]:
        return False
    if want_stems:
        # Beatless tracks intentionally skip stem extraction; schema 2 is already current for them.
        if data.get("beatless") and data.get("schema", 0) >= SCHEMA_VERSION:
            return True
        if data.get("schema", 0) < STEM_SCHEMA_VERSION:
            return False
        parts = set((data.get("stems") or {}).get("parts") or [])
        return set(STEM_PARTS).issubset(parts)
    return data.get("schema", 0) >= SCHEMA_VERSION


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


def release_gpu_memory() -> None:
    """Frees PyTorch CUDA caches when stepping down from GPU to CPU low-profile mode."""
    import gc

    gc.collect()
    try:
        import torch

        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    except Exception:
        pass


def select_run_mode(
    songs: list[dict],
    cache_dir: Path,
    *,
    requested_device: str,
    want_stems: bool,
    force: bool,
    ignore_game: bool,
    low_profile: bool,
    limit: int = 0,
    blocking_game: str | None = None,
) -> tuple[str, bool, list[dict], str | None]:
    """Resolves (device, effective_want_stems, todo, paused_game).

    When `low_profile` is enabled and a game is using the GPU, steps down to CPU-only base analysis (skipping
    heavy htdemucs stems) so new tracks keep analysing with zero GPU/VRAM impact. Returns `paused_game` only
    when nothing should run right now (either low_profile is off, or only stem work remains while gaming).
    """
    device = resolve_device(requested_device)
    if not ignore_game and device == "cuda" and blocking_game:
        if low_profile:
            base_todo = [
                s for s in songs
                if force or not is_current(cache_dir / f"{s['id']}.json", s, want_stems=False)
            ]
            if limit:
                base_todo = base_todo[:limit]
            if base_todo:
                return "cpu", False, base_todo, None
            return "cuda", want_stems, [], blocking_game
        return "cuda", want_stems, [], blocking_game

    todo = [
        s for s in songs
        if force or not is_current(cache_dir / f"{s['id']}.json", s, want_stems=want_stems)
    ]
    if limit:
        todo = todo[:limit]
    return device, want_stems, todo, None


def run(args: argparse.Namespace) -> int:
    CACHE.mkdir(parents=True, exist_ok=True)
    TMP.mkdir(parents=True, exist_ok=True)
    client = Client.from_settings()
    songs = client.songs()
    if args.id:
        songs = [s for s in songs if s["id"] in set(args.id)]
    want_stems = bool(getattr(args, "stems", False))
    ignore_game = bool(getattr(args, "ignore_game", False))
    low_profile = bool(getattr(args, "low_profile", False))
    requested_device = getattr(args, "device", "auto")

    if args.dry_run:
        todo = [s for s in songs if args.force or not is_current(CACHE / f"{s['id']}.json", s, want_stems=want_stems)]
        if args.limit:
            todo = todo[: args.limit]
        print(f"{len(songs)} songs, {len(todo)} to analyse", flush=True)
        return 0

    blocking = None if ignore_game else game_running()
    device, active_stems, todo, paused_game = select_run_mode(
        songs,
        CACHE,
        requested_device=requested_device,
        want_stems=want_stems,
        force=bool(args.force),
        ignore_game=ignore_game,
        low_profile=low_profile,
        limit=int(args.limit or 0),
        blocking_game=blocking,
    )
    if paused_game:
        short_game = short_game_name(paused_game)
        reason = (
            f"a game is using the GPU ({paused_game}); only stem work remains — waiting for GPU"
            if low_profile
            else f"a game is using the GPU ({paused_game}); not starting"
        )
        print(reason, flush=True)
        report_status({
            "state": "paused_game",
            "game": short_game,
            "current": 0,
            "total": len(todo),
            "currentTrack": None,
            "pending": len(todo),
            "totalSongs": len(songs),
            "lastRunAt": now_iso(),
            "lastResult": f"Skipped — game using GPU ({short_game})" if short_game else "Skipped — game using GPU",
        })
        return EX_TEMPFAIL

    if low_profile and blocking and device == "cpu":
        short_game = short_game_name(blocking)
        print(
            f"game using GPU ({short_game or blocking}); running in low-profile CPU mode (stems deferred)",
            flush=True,
        )

    print(f"{len(songs)} songs, {len(todo)} to analyse", flush=True)
    if not todo:
        report_status({
            "state": "idle",
            "game": None,
            "current": 0,
            "total": 0,
            "currentTrack": None,
            "pending": 0,
            "totalSongs": len(songs),
            "failed": 0,
            "lastRunAt": now_iso(),
            "lastResult": "Up to date (0 to analyse)",
        })
        return 0

    from .analyse import Models, analyse, decode, upgrade_to_v2

    models = None
    failed = 0
    upgraded = 0
    skipped_stems = 0
    start = time.time()
    report_status({
        "state": "running",
        "game": short_game_name(blocking) if (low_profile and blocking and device == "cpu") else None,
        "startedAt": now_iso(),
        "current": 0,
        "total": len(todo),
        "currentTrack": None,
        "pending": len(todo),
        "totalSongs": len(songs),
        "failed": 0,
    })
    for n, song in enumerate(todo, 1):
        if not ignore_game and device == "cuda" and (game := game_running()):
            short_game = short_game_name(game)
            if low_profile:
                print(
                    f"game started using GPU ({short_game or game}); releasing GPU and switching to low-profile CPU mode (stems deferred)",
                    flush=True,
                )
                models = None
                release_gpu_memory()
                device = "cpu"
                active_stems = False
            else:
                print(f"a game started using the GPU ({game}); stopping after {n - 1}", flush=True)
                report_status({
                    "state": "paused_game",
                    "game": short_game,
                    "current": n - 1,
                    "total": len(todo),
                    "currentTrack": None,
                    "pending": len(todo) - (n - 1),
                    "totalSongs": len(songs),
                    "failed": failed,
                    "lastRunAt": now_iso(),
                    "lastResult": (
                        f"Paused after {n - 1}/{len(todo)} — game using GPU ({short_game})"
                        if short_game
                        else f"Paused after {n - 1}/{len(todo)} — game using GPU"
                    ),
                })
                return EX_TEMPFAIL
        label = f"{song.get('artist')} - {song.get('title')}"
        out = CACHE / f"{song['id']}.json"
        if not active_stems and not args.force and is_current(out, song, want_stems=False):
            skipped_stems += 1
            continue
        report_status({
            "state": "running",
            "game": None,
            "current": n,
            "total": len(todo),
            "currentTrack": label,
            "pending": len(todo) - (n - 1),
            "totalSongs": len(songs),
            "failed": failed,
        })

        # Fast incremental upgrade from cached schema 1 -> schema 2 without re-running GPU models.
        v1 = None if (args.force or active_stems) else can_upgrade_v1(out, song)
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
                    stems_dir = STEMS / song["id"] if active_stems else None
                    result = analyse(models, f, stems_dir=stems_dir, device=device)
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
    elapsed = int(round(time.time() - start))
    done_count = len(todo) - failed - skipped_stems
    summary = f"Analysed {done_count} {'song' if done_count == 1 else 'songs'} in {elapsed}s"
    if device == "cpu" and low_profile and not active_stems:
        summary += " (low-profile CPU)"
    if failed:
        summary += f" ({failed} failed)"
    report_status({
        "state": "error" if failed else "idle",
        "game": None,
        "current": len(todo),
        "total": len(todo),
        "currentTrack": None,
        "pending": failed + skipped_stems,
        "totalSongs": len(songs),
        "failed": failed,
        "lastRunAt": now_iso(),
        "lastResult": summary,
    })
    print(f"done in {time.time() - start:.0f}s ({upgraded} upgraded, {done_count - upgraded} full, {failed} failed)", flush=True)
    return 1 if failed else 0


def regrid(args: argparse.Namespace) -> int:
    """Refits every cached analysis's beat grid (bpm, grid, beatless, beats_per_bar) from its stored beats,
    after a change to fit_grid or is_beatless_grid.

    Needs no audio and no GPU; the beats themselves are kept. Run `run` (if any previously-beatless tracks were
    rescued and need per-bar energy/vocals) and `upload` afterwards.
    """
    import numpy as np

    from .music import beats_per_bar, fit_grid, is_beatless_grid

    changed = 0
    rescued = 0
    shifts = []
    files = sorted(CACHE.glob("*.json"))
    for f in files:
        data = json.loads(f.read_text())
        beats = np.asarray(data.get("beats") or [], dtype=float)
        downbeats = np.asarray(data.get("downbeats") or [], dtype=float)
        duration = float(data.get("duration") or 0.0)
        grid = fit_grid(beats)
        bpm = grid["bpm"] if grid else 0.0
        beatless = bool(is_beatless_grid(beats, downbeats, duration, grid))
        bpb = beats_per_bar(beats, downbeats) if not beatless else 4
        if (
            grid == data.get("grid")
            and bpm == data.get("bpm")
            and beatless == bool(data.get("beatless"))
            and bpb == data.get("beats_per_bar")
        ):
            continue
        if data.get("bpm") and bpm:
            shifts.append(bpm / data["bpm"] - 1)
        if data.get("beatless") and not beatless:
            rescued += 1
        changed += 1
        if args.dry_run:
            continue
        data["grid"], data["bpm"] = grid, bpm
        data["beatless"], data["beats_per_bar"] = beatless, bpb
        tmp_out = f.with_suffix(".json.tmp")
        tmp_out.write_text(json.dumps(data, separators=(",", ":"), allow_nan=False))
        tmp_out.replace(f)
    s = np.abs(np.array(shifts)) if shifts else np.zeros(1)
    print(f"{len(files)} analyses, {changed} {'would change' if args.dry_run else 'refitted'} "
          f"({rescued} rescued from beatless); "
          f"BPM moved by a median {np.median(s) * 100:.2f}%, over 1% in {int((s > 0.01).sum())}")
    return 0


def lyrics_pass(args: argparse.Namespace) -> int:
    """Adds `lyrics_mood` to cached analyses: songs whose lyrics are new or changed are described by the writer
    (Claude or Antigravity), the descriptions embedded locally, and the analyses updated for `upload`."""
    from . import lyrics as ly
    from .subsonic import load_settings

    settings = load_settings()
    writer = args.writer or os.environ.get("DJ_LYRICS_WRITER") or settings.get("DJ_LYRICS_WRITER") or "claude"
    model = args.model or os.environ.get("DJ_LYRICS_MODEL") or settings.get("DJ_LYRICS_MODEL") or None
    if writer not in ly.WRITERS:
        print(f"unknown writer {writer!r}; want one of {', '.join(ly.WRITERS)}", flush=True)
        return 2
    LYRICS.mkdir(parents=True, exist_ok=True)
    remote = Uploader.from_settings().lyrics()
    docs = {p.stem: p for p in CACHE.glob("*.json")}
    ids = sorted(set(docs) & set(args.id)) if args.id else sorted(docs)

    def load(path: Path) -> dict | None:
        try:
            return json.loads(path.read_text())
        except (OSError, ValueError):
            return None

    def save(path: Path, data: dict) -> None:
        tmp = path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(data, separators=(",", ":"), ensure_ascii=False, allow_nan=False))
        tmp.replace(path)

    entries: dict[str, dict] = {}
    to_describe: list[dict] = []
    for sid in ids:
        lyr = remote.get(sid)
        if not lyr:
            continue
        entry = load(LYRICS / f"{sid}.json")
        if entry and entry.get("sha256") == lyr["sha256"] and not args.force:
            entries[sid] = entry
            continue
        text = ly.clean(lyr["text"])
        if text is None:
            entries[sid] = {"sha256": lyr["sha256"], "instrumental": True}
            save(LYRICS / f"{sid}.json", entries[sid])
            continue
        doc = load(docs[sid]) or {}
        src = doc.get("source") or {}
        to_describe.append({"id": sid, "artist": src.get("artist", ""), "title": src.get("title", ""),
                            "lyrics": text, "sha256": lyr["sha256"], "clean": text})
    if args.limit:
        to_describe = to_describe[: args.limit]
    print(f"{len(ids)} analysed songs, {sum(1 for i in ids if i in remote)} with lyrics, "
          f"{len(to_describe)} to describe with {writer}", flush=True)
    if args.dry_run:
        return 0

    failed = 0
    done = 0
    start = time.time()
    for batch in ly.batches(to_describe):
        try:
            items = ly.describe(batch, writer, model, TMP / "lyrics-writer")
        except ly.WriterError as e:
            # Usually a usage limit or a network failure: keep what is done; the next run carries on.
            print(f"writer failed, stopping: {e}", flush=True)
            failed += len(batch)
            break
        for s in batch:
            it = items.get(s["id"])
            if it is None:
                failed += 1
                print(f"  no valid answer for {s['artist']} - {s['title']}", flush=True)
                continue
            entry = {"sha256": s["sha256"], "valence": it["valence"], "arousal": it["arousal"],
                     "language": it["language"], "themes": it["themes"][:4], "description": it["description"],
                     "instrumental": bool(it["instrumental"]), "lyrics": s["clean"], "writer": writer}
            entries[s["id"]] = entry
            save(LYRICS / f"{s['id']}.json", entry)
        done += len(batch)
        print(f"[{done}/{len(to_describe)}] described", flush=True)

    to_embed = [sid for sid, e in entries.items()
                if not e.get("instrumental") and e.get("embed_model") != ly.EMBED_MODEL]
    if to_embed:
        device = "cpu" if game_running() or (free_vram_mb() or 0) < 2048 else "cuda"
        print(f"embedding {len(to_embed)} songs on {device}", flush=True)
        embed = ly.Embedder(device)
        for i in range(0, len(to_embed), 64):
            chunk = to_embed[i:i + 64]
            descs = embed([entries[s]["description"] for s in chunk], instruct=True)
            texts = embed([entries[s].get("lyrics", "") for s in chunk], instruct=False)
            for sid, d, t in zip(chunk, descs, texts):
                entries[sid].update(desc_embedding=d, text_embedding=t, embed_model=ly.EMBED_MODEL)
                save(LYRICS / f"{sid}.json", entries[sid])

    changed = 0
    for sid in ids:
        doc = load(docs[sid])
        if doc is not None and ly.apply_to_analysis(doc, entries.get(sid) if sid in remote else None):
            save(docs[sid], doc)
            changed += 1
    print(f"done in {time.time() - start:.0f}s: {changed} analyses changed, {failed} songs not described",
          flush=True)
    return 1 if failed else 0


def lyrics_eval_cmd(args: argparse.Namespace) -> int:
    """Builds (or reuses) blind comparison groups of lyric-mood methods, and scores them by an LLM judge and/or
    the listener's rankings from the HTML page."""
    from . import lyrics_eval as ev

    out_dir = HOME / "lyrics-eval"
    out_dir.mkdir(parents=True, exist_ok=True)
    songs: dict[str, dict] = {}
    for f in LYRICS.glob("*.json"):
        entry = json.loads(f.read_text())
        doc_path = CACHE / f.name
        if entry.get("instrumental") or not entry.get("desc_embedding") or not doc_path.exists():
            continue
        doc = json.loads(doc_path.read_text())
        src = doc.get("source") or {}
        songs[f.stem] = {"artist": src.get("artist", ""), "title": src.get("title", ""), "entry": entry,
                         "audio": doc.get("embedding") or []}
    groups_path = out_dir / "groups.json"
    if groups_path.exists() and not args.new:
        groups = json.loads(groups_path.read_text())
    else:
        groups = ev.build_groups(songs, args.anchors, args.seed)
        groups_path.write_text(json.dumps(groups, indent=1))
    print(f"{len(songs)} songs with lyric mood, {len(groups)} groups ({groups_path})", flush=True)
    if args.html:
        page = out_dir / "rank.html"
        ev.write_html(groups, songs, page)
        print(f"rank by hand: open {page}", flush=True)
    if args.judge:
        rankings = ev.judge(groups, songs, args.judge, args.model, TMP / "lyrics-writer")
        (out_dir / f"judge-{args.judge}.json").write_text(json.dumps(rankings))
        print(f"{args.judge} judge, {len(rankings)} groups ranked: {ev.score(groups, rankings)}", flush=True)
    if args.rankings:
        raw = json.loads(Path(args.rankings).read_text())
        rankings = {int(k): v for k, v in raw.items()}
        print(f"your rankings, {len(rankings)} groups: {ev.score(groups, rankings)}", flush=True)
    return 0


def _load_stem_manifest(path: Path) -> dict[str, dict[str, dict[str, object]]]:
    try:
        data = json.loads(path.read_text())
        if isinstance(data, dict):
            return data
    except (OSError, ValueError):
        pass
    return {}


def _save_stem_manifest(path: Path, data: dict[str, dict[str, dict[str, object]]]) -> None:
    _write_atomic_bytes(path, json.dumps(data, separators=(",", ":"), sort_keys=True).encode("utf-8"))


def _file_sha256(path: Path) -> str:
    import hashlib

    h = hashlib.sha256()
    with path.open("rb") as fp:
        for chunk in iter(lambda: fp.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _stem_needs_upload(
    song_id: str,
    part: str,
    local_size: int,
    local_sha256: str,
    remote_stems: dict[str, dict[str, int]] | None,
    manifest: dict[str, dict[str, dict[str, object]]],
) -> bool:
    entry = (manifest.get(song_id) or {}).get(part)
    manifest_sha = entry.get("sha256") if isinstance(entry, dict) else None
    if remote_stems is not None:
        remote_size = (remote_stems.get(song_id) or {}).get(part)
        if remote_size is None or remote_size != local_size:
            return True
        if manifest_sha and manifest_sha != local_sha256:
            return True
        return False
    return manifest_sha != local_sha256


def upload(_: argparse.Namespace) -> int:
    """Sends every cached analysis whose checksum differs from the one Navidrome holds,
    skipping FLAC stem clips that are already unchanged on the server."""
    import hashlib
    import urllib.error

    up = Uploader.from_settings()
    remote = up.checksums()
    remote_stems = up.stems()
    manifest = _load_stem_manifest(STEM_MANIFEST)
    manifest_dirty = False

    sent = failed = stems_sent = stems_skipped = 0
    files = sorted(CACHE.glob("*.json"))
    # Collect work per song: (path, json_bytes_or_None, [(part, clip_path, size, sha256), ...])
    to_upload: list[tuple[Path, bytes | None, list[tuple[str, Path, int, str]]]] = []
    for f in files:
        sid = f.stem
        body = f.read_bytes()
        json_changed = remote.get(sid) != hashlib.sha256(body).hexdigest()
        stem_dir = STEMS / sid
        pending_stems: list[tuple[str, Path, int, str]] = []
        if stem_dir.is_dir():
            for clip in sorted(stem_dir.glob("*.flac")):
                if clip.stem not in STEM_PARTS:
                    continue
                local_size = clip.stat().st_size
                local_sha = _file_sha256(clip)
                if _stem_needs_upload(sid, clip.stem, local_size, local_sha, remote_stems, manifest):
                    pending_stems.append((clip.stem, clip, local_size, local_sha))
                else:
                    stems_skipped += 1
                    # Backfill local manifest when server already holds a matching stem clip.
                    song_entry = manifest.setdefault(sid, {})
                    if not isinstance(song_entry.get(clip.stem), dict) or song_entry[clip.stem].get("sha256") != local_sha:
                        song_entry[clip.stem] = {"sha256": local_sha, "size": local_size}
                        manifest_dirty = True
        if json_changed or pending_stems:
            to_upload.append((f, body if json_changed else None, pending_stems))

    if to_upload:
        report_status({
            "state": "uploading",
            "current": 0,
            "total": len(to_upload),
            "currentTrack": None,
        }, uploader=up)
    for idx, (f, body, pending_stems) in enumerate(to_upload, 1):
        sid = f.stem
        try:
            if body is not None:
                up.put(sid, body)
                sent += 1
            for part, clip, local_size, local_sha in pending_stems:
                up.put_stem(sid, part, clip.read_bytes())
                manifest.setdefault(sid, {})[part] = {"sha256": local_sha, "size": local_size}
                manifest_dirty = True
                stems_sent += 1
        except urllib.error.HTTPError as e:
            # 404: the song has gone from the library since it was analysed.
            failed += 1
            print(f"upload {sid}: HTTP {e.code} {e.read(200).decode(errors='replace')}", flush=True)
        if idx % 5 == 0 or idx == len(to_upload):
            if manifest_dirty:
                _save_stem_manifest(STEM_MANIFEST, manifest)
                manifest_dirty = False
            report_status({
                "state": "uploading",
                "current": idx,
                "total": len(to_upload),
                "currentTrack": None,
            }, uploader=up)
    if manifest_dirty:
        _save_stem_manifest(STEM_MANIFEST, manifest)
    if to_upload:
        report_status({
            "state": "error" if failed else "idle",
            "current": len(to_upload),
            "total": len(to_upload),
            "currentTrack": None,
            "lastUploadAt": now_iso(),
        }, uploader=up)
    unchanged = max(0, len(files) - sent - failed)
    print(
        f"{len(files)} analyses, {sent} uploaded "
        f"({stems_sent} stems uploaded, {stems_skipped} stems skipped), "
        f"{unchanged} unchanged, {failed} failed"
    )
    return 1 if failed else 0


def status_cmd(args: argparse.Namespace) -> int:
    """Shows local analysis progress, pending count, and next scheduled timer run."""
    library_counts: tuple[int, int] | None = None
    if not args.offline:
        try:
            songs = Client.from_settings().songs()
            pending = sum(1 for s in songs if not is_current(CACHE / f"{s['id']}.json", s))
            library_counts = (len(songs), pending)
        except Exception:
            library_counts = None

    if args.sync:
        existing = read_status()
        updates = {"state": existing.get("state") or "idle"}
        if library_counts is not None:
            updates["totalSongs"] = library_counts[0]
            updates["pending"] = library_counts[1]
        report_status(updates, push=True)

    def render() -> str:
        doc = read_status()
        timer = query_systemd_timer()
        cached_count = len(list(CACHE.glob("*.json"))) if CACHE.exists() else 0
        if args.json:
            payload = {
                "status": doc,
                "timer": timer,
                "cachedCount": cached_count,
            }
            if library_counts is not None:
                payload["library"] = {
                    "totalSongs": library_counts[0],
                    "analysedSongs": max(library_counts[0] - library_counts[1], 0),
                    "pendingSongs": library_counts[1],
                }
            return json.dumps(payload, indent=2)
        return format_status(doc, timer, cached_count=cached_count, library_counts=library_counts)

    if args.watch and not args.json:
        return watch_loop(render)
    print(render())
    return 0


def mood_pass(args: argparse.Namespace) -> int:
    """Computes Essentia Discogs-EffNet mood probabilities and Discogs styles for cached songs missing either
    (CPU-only, no GPU)."""
    from .analyse import STYLE_HEAD, Models, embedding_mood_styles

    want_styles = STYLE_HEAD.exists()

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
        if args.force or not data.get("mood") or (want_styles and "styles" not in data):
            todo.append((s, p, data))
    if args.limit:
        todo = todo[: args.limit]
    print(f"{len(songs)} songs, {len(todo)} need mood tags or styles", flush=True)
    if not todo or args.dry_run:
        return 0

    effnet, heads = Models.load_effnet_and_moods()
    style_head = Models.load_style_head()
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
                emb, mood, styles = embedding_mood_styles(effnet, heads, style_head, f)
            except Exception as e:
                failed += 1
                print(f"[{n}/{len(todo)}] FAILED mood {label}: {e}", flush=True)
                continue
        if emb:
            data["embedding"] = emb
        if mood:
            data["mood"] = mood
        if style_head is not None:
            data["styles"] = styles or []
        tmp_out = out.with_suffix(".json.tmp")
        tmp_out.write_text(json.dumps(data, separators=(",", ":"), allow_nan=False))
        tmp_out.replace(out)
        top = ", ".join(f"{k}={v:.2f}" for k, v in (mood or {}).items() if v >= 0.5) or "neutral"
        style = ", ".join(s.split("---")[-1] for s, _ in (styles or [])[:3])
        print(f"[{n}/{len(todo)}] (mood) {label}: {top}; {style}", flush=True)
    print(f"done in {time.time() - start:.0f}s, {failed} failed", flush=True)
    return 1 if failed else 0


def harshness_pass(args: argparse.Namespace) -> int:
    """Backfills `vocal_harshness` (0..1) on cached analyses from existing Demucs vocal stems (CPU-only, offline)."""
    import numpy as np

    from . import harshness
    from .analyse import Models

    model = harshness.load_model()
    if model is None:
        print(f"vocal harshness model not found at {harshness.MODEL_PATH}", flush=True)
        return 1

    want_ids = set(args.id) if args.id else None
    todo: list[tuple[str, Path, dict, str]] = []
    for p in sorted(CACHE.glob("*.json")):
        sid = p.stem
        if want_ids and sid not in want_ids:
            continue
        try:
            data = json.loads(p.read_text())
        except (OSError, ValueError):
            continue
        if not args.force and "vocal_harshness" in data:
            continue
        if (STEMS / sid / "intro_vocals.flac").exists():
            todo.append((sid, p, data, "stems"))
        elif (VOCALS / f"{sid}.npz").exists():
            todo.append((sid, p, data, "vocals"))

    if args.limit:
        todo = todo[: args.limit]
    print(f"{len(todo)} cached songs with vocal stems to score for vocal_harshness", flush=True)
    if not todo or args.dry_run:
        return 0

    effnet = None
    if any(src == "stems" for _, _, _, src in todo):
        effnet, _ = Models.load_effnet_and_moods()

    failed = 0
    scored = 0
    start = time.time()
    for n, (sid, out, data, src) in enumerate(todo, 1):
        meta = data.get("source") or {}
        label = f"{meta.get('artist', '?')} - {meta.get('title', sid)}"
        try:
            if src == "stems":
                score = harshness.score_stem_dir(effnet, STEMS / sid, data.get("stems"), model=model)
            else:
                v = np.load(VOCALS / f"{sid}.npz")
                rms = np.nan_to_num(v["hand"][:, 3]) if "hand" in v else None
                score = harshness.score_frames(model, v["emb"], rms)
        except Exception as e:
            failed += 1
            print(f"[{n}/{len(todo)}] FAILED harshness {label}: {e}", flush=True)
            continue
        data["vocal_harshness"] = score
        tmp_out = out.with_suffix(".json.tmp")
        tmp_out.write_text(json.dumps(data, separators=(",", ":"), allow_nan=False))
        tmp_out.replace(out)
        if score is not None:
            scored += 1
        tag = f"{score:.3f}" if score is not None else "none (instrumental)"
        print(f"[{n}/{len(todo)}] (harshness/{src}) {label}: {tag}", flush=True)
    print(f"done in {time.time() - start:.0f}s ({scored} scored, {len(todo) - scored - failed} skipped/instrumental, {failed} failed)", flush=True)
    return 1 if failed else 0


def cadence_pass(args: argparse.Namespace) -> int:
    """Backfills rhythmic `vocal_cadence` vectors on cached analyses (CPU-only, no GPU models required)."""
    import numpy as np

    from . import music
    from .analyse import decode, vocal_cadence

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
        if data.get("beatless") or not data.get("downbeats") or not data.get("bar_vocal_ratio"):
            continue
        if args.force or not data.get("vocal_cadence"):
            todo.append((s, p, data))
    if args.limit:
        todo = todo[: args.limit]
    print(f"{len(songs)} songs, {len(todo)} need vocal cadence", flush=True)
    if not todo or args.dry_run:
        return 0

    failed = 0
    updated = 0
    start = time.time()
    for n, (song, out, data) in enumerate(todo, 1):
        label = f"{song.get('artist')} - {song.get('title')}"
        downbeats = np.asarray(data.get("downbeats") or [], dtype=float)
        duration = float(data.get("duration") or 0.0)
        bpb = int(data.get("beats_per_bar") or 4)
        vocals = list(data.get("bar_vocal_ratio") or [])
        bars = music.bars_from_downbeats(downbeats, duration)
        with tempfile.TemporaryDirectory(dir=TMP) as tmp:
            try:
                f = client.download(song["id"], Path(tmp) / f"track.{song.get('suffix', 'bin')}")
                audio = decode(f)
                cad = vocal_cadence(audio, bars, vocals, bpb=bpb)
            except Exception as e:
                failed += 1
                print(f"[{n}/{len(todo)}] FAILED cadence {label}: {e}", flush=True)
                continue
        if cad:
            data["vocal_cadence"] = cad
            updated += 1
        else:
            data.pop("vocal_cadence", None)
        tmp_out = out.with_suffix(".json.tmp")
        tmp_out.write_text(json.dumps(data, separators=(",", ":"), allow_nan=False))
        tmp_out.replace(out)
        if cad:
            print(
                f"[{n}/{len(todo)}] (cadence) {label}: "
                f"{cad['syllables_per_beat']:.2f} syl/beat, triplet={cad['triplet_share']:.2f} ({cad['vocal_bars']} bars)",
                flush=True,
            )
        else:
            print(f"[{n}/{len(todo)}] (cadence) {label}: instrumental", flush=True)
    print(f"done in {time.time() - start:.0f}s ({updated} vocal, {failed} failed)", flush=True)
    return 1 if failed else 0


def micromix_cmd(args: argparse.Namespace) -> int:
    """Renders offline micro-mix excerpts and an HTML listening bench for human-in-the-loop verification."""
    from .micromix import plan_and_timeline, render_chain_mix, render_pair_excerpt, write_html_bench

    pairs = []
    for raw in args.pair:
        if ":" not in raw:
            print(f"invalid --pair {raw!r}; expected FROM_ID:TO_ID", flush=True)
            return 2
        a, b = raw.split(":", 1)
        pairs.append((a.strip(), b.strip()))

    allowed = [t.strip() for t in args.types.split(",") if t.strip()] if args.types else None
    items = plan_and_timeline(pairs, allowed_types=allowed)
    out_dir = Path(args.out).expanduser()
    out_dir.mkdir(parents=True, exist_ok=True)
    cards = []

    if args.chain and len(items) == 2:
        mp3 = out_dir / "showcase.mp3"
        render_chain_mix(items, mp3, drum_duck_indices={1} if args.drum_duck else None)
        tr1, tr2 = items[0]["timeline"], items[1]["timeline"]
        cards.append({
            "badge": f"{tr1['type']} + {tr2['type']}",
            "title": f"{items[0]['fromLabel']} -> {items[0]['toLabel']} -> {items[1]['toLabel']}",
            "meta": f"1: {tr1['type']} ({items[0]['aBpm']:.1f}->{items[0]['bBpm']:.1f} BPM) | 2: {tr2['type']} ({items[1]['aBpm']:.1f}->{items[1]['bBpm']:.1f} BPM)",
            "note": "Continuous 3-track showcase mini-mix.",
            "file": mp3.name,
        })
    else:
        for i, item in enumerate(items, 1):
            tl = item["timeline"]
            mp3 = out_dir / f"{i:02d}_{item['from']}_to_{item['to']}.mp3"
            render_pair_excerpt(item, mp3, drum_duck=args.drum_duck)
            warp = item.get("warp")
            lock_str = (
                f"locked rate={warp['rate']:.4f} moved={warp['aMovedMs']}/{warp['bMovedMs']}ms"
                if warp
                else ("fallback->echo" if item.get("fellBack") else "non-blend")
            )
            cards.append({
                "badge": tl["type"],
                "title": f"{item['fromLabel']} -> {item['toLabel']}",
                "meta": f"{item['aBpm']:.1f}->{item['bBpm']:.1f} BPM | {item['aKey']} -> {item['bKey']} | bars={item['plan']['transition'].get('bars', 0)} | {lock_str}",
                "note": f"outStart={item['plan']['transition']['outStart']:.1f}s, inStart={item['plan']['transition']['inStart']:.1f}s, score={item['plan']['score']['total']:.2f}",
                "file": mp3.name,
            })

    index = write_html_bench(out_dir, args.title or "DJ Micro-Mix Bench", cards)
    print(f"Rendered {len(cards)} mix(es) -> {index}", flush=True)
    return 0


def _write_atomic_bytes(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_bytes(data)
    tmp.replace(path)


def _count_jsonl_lines(data: bytes) -> int:
    return sum(1 for line in data.splitlines() if line.strip())


def pull_telemetry(
    out_dir: Path | None = None,
    uploader: Uploader | None = None,
) -> tuple[Path, Path, int, int]:
    """Downloads latest dj-feedback.jsonl and dj-mix-log.jsonl from Navidrome via DJ_UPLOAD_KEY."""
    up = uploader or Uploader.from_settings()
    target_dir = out_dir or HOME
    fb_path = target_dir / "dj-feedback.jsonl"
    log_path = target_dir / "dj-mix-log.jsonl"
    fb_bytes = up.feedback()
    log_bytes = up.logs()
    _write_atomic_bytes(fb_path, fb_bytes)
    _write_atomic_bytes(log_path, log_bytes)
    return fb_path, log_path, _count_jsonl_lines(fb_bytes), _count_jsonl_lines(log_bytes)


def pull_cmd(args: argparse.Namespace) -> int:
    """Download latest DJ ratings and passive listening logs from Navidrome."""
    import urllib.error

    out_dir = Path(args.out_dir).expanduser() if args.out_dir else HOME
    try:
        fb_path, log_path, fb_count, log_count = pull_telemetry(out_dir=out_dir)
    except urllib.error.HTTPError as e:
        if e.code == 404:
            print(
                f"pull failed (HTTP 404): {e.url} is not available on the server yet; deploy the latest Navidrome build first.",
                file=sys.stderr,
                flush=True,
            )
            return 1
        raise
    print(f"Downloaded {fb_count} ratings -> {fb_path}", flush=True)
    print(f"Downloaded {log_count} log events -> {log_path}", flush=True)
    return 0


def metrics_cmd(args: argparse.Namespace) -> int:
    """Summarise versioned DJ ratings and passive playback outcomes with 95% Wilson bounds and drift monitors."""
    import urllib.error

    from .metrics import format_markdown, load_jsonl, summarise_metrics

    fb_paths = [Path(p).expanduser() for p in args.feedback]
    log_paths = [Path(p).expanduser() for p in args.logs]
    if getattr(args, "pull", False):
        try:
            fb_path, log_path, fb_count, log_count = pull_telemetry()
        except urllib.error.HTTPError as e:
            if e.code == 404:
                print(
                    f"pull failed (HTTP 404): {e.url} is not available on the server yet; deploy the latest Navidrome build first.",
                    file=sys.stderr,
                    flush=True,
                )
                return 1
            raise
        print(f"Pulled {fb_count} ratings and {log_count} log events into {HOME}", file=sys.stderr, flush=True)
        if not fb_paths:
            fb_paths = [fb_path]
        if not log_paths:
            log_paths = [log_path]
    else:
        if not fb_paths and FEEDBACK_FILE.exists():
            fb_paths = [FEEDBACK_FILE]
        if not log_paths and MIX_LOG_FILE.exists():
            log_paths = [MIX_LOG_FILE]

    summary = summarise_metrics(load_jsonl(fb_paths), load_jsonl(log_paths))
    out = json.dumps(summary, indent=2) + "\n" if args.json else format_markdown(summary)
    if args.out:
        Path(args.out).expanduser().write_text(out, encoding="utf-8")
        print(f"Wrote scorecard -> {args.out}", flush=True)
    else:
        print(out, end="")
    return 0


def golden_cmd(args: argparse.Namespace) -> int:
    """Import or run golden regression cases against the live Go DJ planner and cached library analyses."""
    import urllib.error

    from .golden import DEFAULT_GOLDEN_PATH, format_golden_report, import_golden_file, run_golden_suite

    cases_path = Path(args.cases).expanduser() if args.cases else DEFAULT_GOLDEN_PATH
    if args.action == "import":
        fb_paths = [Path(p).expanduser() for p in args.feedback]
        log_paths = [Path(p).expanduser() for p in args.logs]
        if getattr(args, "pull", False):
            try:
                fb_path, log_path, fb_count, log_count = pull_telemetry()
            except urllib.error.HTTPError as e:
                if e.code == 404:
                    print(
                        f"pull failed (HTTP 404): {e.url} is not available on the server yet; deploy the latest Navidrome build first.",
                        file=sys.stderr,
                        flush=True,
                    )
                    return 1
                raise
            print(f"Pulled {fb_count} ratings and {log_count} log events into {HOME}", file=sys.stderr, flush=True)
            if not fb_paths:
                fb_paths = [fb_path]
            if not log_paths:
                log_paths = [log_path]
        else:
            if not fb_paths and FEEDBACK_FILE.exists():
                fb_paths = [FEEDBACK_FILE]
            if not log_paths and MIX_LOG_FILE.exists():
                log_paths = [MIX_LOG_FILE]

        total, added = import_golden_file(cases_path, fb_paths, log_paths)
        print(f"Golden fixtures: {added} added, {total} total -> {cases_path}", flush=True)
        return 0

    results = run_golden_suite(cases_path, Path(args.cache).expanduser() if args.cache else CACHE)
    if args.json:
        print(json.dumps(results, indent=2))
    else:
        print(format_golden_report(results), end="")
    return 1 if any(not r.get("passed") for r in results) else 0


def main() -> int:
    p = argparse.ArgumentParser(prog="djanalysis")
    sub = p.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run", help="analyse songs that have no current analysis")
    r.add_argument("--limit", type=int, default=0)
    r.add_argument("--id", action="append", default=[])
    r.add_argument("--force", action="store_true")
    r.add_argument("--stems", action="store_true", help="also extract lossless intro/outro vocal, instrumental, and drum FLAC clips via htdemucs")
    r.add_argument("--ignore-game", action="store_true", help="run even if a game is using the GPU")
    r.add_argument("--low-profile", action="store_true", help="when a game uses the GPU, switch to CPU-only base analysis (0%% GPU/VRAM) and defer stems")
    r.add_argument("--device", choices=["auto", "cuda", "cpu"], default="auto", help="torch device for beat_this (auto falls back to cpu when VRAM < 1 GB)")
    r.add_argument("-n", "--dry-run", action="store_true", help="only say how many songs need analysing")
    m = sub.add_parser("mood", help="populate Essentia mood tags and Discogs styles on cached analyses (CPU-only)")
    m.add_argument("--limit", type=int, default=0)
    m.add_argument("--id", action="append", default=[])
    m.add_argument("--force", action="store_true")
    m.add_argument("-n", "--dry-run", action="store_true")
    c = sub.add_parser("cadence", help="populate rhythmic vocal_cadence vectors on cached analyses (CPU-only)")
    c.add_argument("--limit", type=int, default=0)
    c.add_argument("--id", action="append", default=[])
    c.add_argument("--force", action="store_true")
    c.add_argument("-n", "--dry-run", action="store_true")
    vh = sub.add_parser("harshness", help="populate vocal_harshness (0..1) from cached Demucs vocal stems (CPU-only)")
    vh.add_argument("--limit", type=int, default=0)
    vh.add_argument("--id", action="append", default=[])
    vh.add_argument("--force", action="store_true")
    vh.add_argument("-n", "--dry-run", action="store_true")
    g = sub.add_parser("regrid", help="refit cached beat grids from their beats (no audio needed)")
    g.add_argument("-n", "--dry-run", action="store_true", help="only say how many would change")
    ly = sub.add_parser("lyrics", help="describe lyric moods (Claude or Antigravity) and add them to cached analyses")
    ly.add_argument("--limit", type=int, default=0, help="describe at most N songs")
    ly.add_argument("--id", action="append", default=[])
    ly.add_argument("--force", action="store_true", help="describe again even if the lyrics did not change")
    ly.add_argument("--writer", choices=["claude", "agy"], default=None,
                    help="who writes the descriptions (default DJ_LYRICS_WRITER, else claude)")
    ly.add_argument("--model", default=None, help="writer model (default DJ_LYRICS_MODEL, else sonnet for claude)")
    ly.add_argument("-n", "--dry-run", action="store_true", help="only say how many songs need describing")
    le = sub.add_parser("lyrics-eval", help="compare lyric-mood methods blind (LLM judge and/or your rankings)")
    le.add_argument("--anchors", type=int, default=40, help="songs to find a follower for")
    le.add_argument("--seed", type=int, default=1)
    le.add_argument("--new", action="store_true", help="build new groups instead of reusing the saved ones")
    le.add_argument("--judge", choices=["claude", "agy"], default=None, help="have an LLM rank the groups")
    le.add_argument("--model", default=None, help="judge model")
    le.add_argument("--html", action="store_true", help="write a page to rank the groups by hand")
    le.add_argument("--rankings", default=None, help="JSON copied from the page, to score your rankings")
    sub.add_parser("upload", help="send new and changed analyses to Navidrome")
    st = sub.add_parser("status", help="show local analysis progress, pending tracks, and next scheduled run")
    st.add_argument("-w", "--watch", action="store_true", help="refresh live every 2 seconds")
    st.add_argument("--offline", action="store_true", help="skip querying Navidrome for the live library count")
    st.add_argument("--sync", action="store_true", help="push current local status and next schedule to Navidrome")
    st.add_argument("--json", action="store_true", help="print status as JSON")
    mm = sub.add_parser("micromix", help="render offline HITL micro-mix excerpts and an HTML listening bench")
    mm.add_argument("--pair", action="append", required=True, help="FROM_ID:TO_ID (repeatable)")
    mm.add_argument("--out", required=True, help="output directory for MP3s and index.html")
    mm.add_argument("--types", default="", help="comma-separated allowlist of transition types")
    mm.add_argument("--chain", action="store_true", help="render 2 pairs (3 songs) as one continuous mini-mix")
    mm.add_argument("--drum-duck", action="store_true", help="use Demucs drum-stem envelope to sidechain-duck outgoing track")
    mm.add_argument("--title", default="", help="HTML listening bench page title")
    pl = sub.add_parser("pull", help="download latest dj-feedback.jsonl and dj-mix-log.jsonl from Navidrome")
    pl.add_argument("--out-dir", default="", help="destination directory (default ~/hdd/djanalysis)")
    mt = sub.add_parser("metrics", help="generate a versioned DJ scorecard from dj-feedback.jsonl and dj-mix-log.jsonl")
    mt.add_argument("--pull", action="store_true", help="download latest ratings and logs from Navidrome first")
    mt.add_argument("--feedback", action="append", default=[], help="path to dj-feedback.jsonl (repeatable; defaults to ~/hdd/djanalysis/dj-feedback.jsonl)")
    mt.add_argument("--logs", action="append", default=[], help="path to dj-mix-log.jsonl (repeatable; defaults to ~/hdd/djanalysis/dj-mix-log.jsonl)")
    mt.add_argument("--out", default="", help="write report to file instead of stdout")
    mt.add_argument("--json", action="store_true", help="output JSON instead of Markdown")
    gl = sub.add_parser("golden", help="import or run golden DJ regression fixtures against the live Go planner")
    gl.add_argument("action", choices=["import", "run"], help="import ratings into fixtures, or run the suite")
    gl.add_argument("--pull", action="store_true", help="download latest ratings and logs from Navidrome before importing")
    gl.add_argument("--cases", default="", help="path to golden fixtures JSON (default ~/hdd/djanalysis/golden.json)")
    gl.add_argument("--cache", default="", help="path to cached analyses dir (default ~/hdd/djanalysis/cache)")
    gl.add_argument("--feedback", action="append", default=[], help="path to dj-feedback.jsonl (for import)")
    gl.add_argument("--logs", action="append", default=[], help="path to dj-mix-log.jsonl (for import)")
    gl.add_argument("--json", action="store_true", help="output JSON results (for run)")
    args = p.parse_args()
    return {
        "run": run,
        "mood": mood_pass,
        "harshness": harshness_pass,
        "cadence": cadence_pass,
        "regrid": regrid,
        "lyrics": lyrics_pass,
        "lyrics-eval": lyrics_eval_cmd,
        "upload": upload,
        "status": status_cmd,
        "micromix": micromix_cmd,
        "pull": pull_cmd,
        "metrics": metrics_cmd,
        "golden": golden_cmd,
    }[args.cmd](args)


if __name__ == "__main__":
    sys.exit(main())
