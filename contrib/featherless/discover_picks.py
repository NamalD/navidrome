"""Step 3: Deep 'Picks for You' album discovery pipeline (#38) via Featherless + MusicBrainz.

Mines your local 49k+ Last.fm scrobble history (history.db) across multiple distinct
listening slices (recent obsessions, late-night rotation, seasonal deep-cut phases,
all-time anchors, and cross-scene bridges), asks Featherless for non-obvious real
studio albums, verifies EVERY album against MusicBrainz (eliminating hallucinations),
filters out owned or already-heard albums, and saves a multi-month stockpile JSON
compatible with Navidrome's `PUT /api/suggestions/upload`.

Strictly NO AI liner notes or editorial prose—only verified metadata and seed links.
"""

from __future__ import annotations

import argparse
import json
import re
import sqlite3
import sys
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .client import FeatherlessClient

DEFAULT_HISTORY_DB = Path.home() / ".local" / "share" / "nowplaylist" / "history.db"
DEFAULT_CACHE_DIR = Path.home() / "hdd" / "djanalysis" / "cache"
DEFAULT_OUT_FILE = Path.home() / "hdd" / "djanalysis" / "featherless" / "picks_stockpile.json"
DEFAULT_DISCOVER_MODELS = (
    "google/gemma-4-31B-it",
    "google/gemma-4-26B-A4B-it",
)

DISCOVER_SYSTEM = (
    "You are a knowledgeable record-store curator recommending real, acclaimed or cult studio albums "
    "based on a listener's play history. Recommend ONLY real albums that definitely exist. "
    "Never invent albums. Never write editorial notes or essays. Return ONLY valid JSON."
)

_EDITION_RE = re.compile(
    r"\s*[\(\[]\s*(?:deluxe|expanded|remaster(?:ed)?|anniversary|special|bonus|collector|edition|ep|lp|version).*?[\)\]]",
    re.I,
)


def normalize_key(text: str) -> str:
    s = unicodedata.normalize("NFKD", text)
    s = "".join(ch for ch in s if not unicodedata.combining(ch))
    s = _EDITION_RE.sub("", s)
    s = re.sub(r"^\s*the\s+", "", s, flags=re.I)
    s = re.sub(r"[^a-z0-9]+", " ", s.lower()).strip()
    return s


def album_key(artist: str, title: str) -> str:
    return f"{normalize_key(artist)}||{normalize_key(title)}"


def load_owned_and_heard(cache_dir: Path, history_db: Path) -> tuple[set[str], set[str]]:
    """Return (owned_or_heard_album_keys, owned_or_heard_track_keys) to exclude from picks."""
    excluded_albums: set[str] = set()
    excluded_tracks: set[str] = set()

    if cache_dir.exists():
        for p in cache_dir.glob("*.json"):
            try:
                src = json.loads(p.read_text(encoding="utf-8")).get("source") or {}
                a = str(src.get("artist") or "")
                alb = str(src.get("album") or "")
                t = str(src.get("title") or "")
                if a and alb:
                    excluded_albums.add(album_key(a, alb))
                if a and t:
                    excluded_tracks.add(album_key(a, t))
            except Exception:
                continue

    if history_db.exists():
        conn = sqlite3.connect(history_db)
        try:
            for artist, album, cnt in conn.execute(
                "SELECT artist, album, COUNT(*) FROM scrobbles WHERE album != '' GROUP BY artist, album HAVING COUNT(*) >= 3"
            ):
                excluded_albums.add(album_key(artist, album))
            for artist, track, cnt in conn.execute(
                "SELECT artist, track, COUNT(*) FROM scrobbles GROUP BY artist, track HAVING COUNT(*) >= 3"
            ):
                excluded_tracks.add(album_key(artist, track))
        finally:
            conn.close()

    return excluded_albums, excluded_tracks


def build_listening_slices(history_db: Path) -> list[dict[str, Any]]:
    """Extract 5 distinct taste slices from the local Last.fm scrobble database."""
    conn = sqlite3.connect(history_db)
    try:
        max_ts = conn.execute("SELECT MAX(played_at) FROM scrobbles").fetchone()[0] or int(time.time())
        recent_cutoff = max_ts - 90 * 86400
        mid_cutoff = max_ts - 365 * 86400

        def top_artists(where_sql: str, params: tuple[Any, ...] = (), limit: int = 18) -> list[dict[str, Any]]:
            rows = conn.execute(
                f"SELECT artist, COUNT(*) as c FROM scrobbles WHERE {where_sql} "
                "GROUP BY artist ORDER BY c DESC LIMIT ?",
                (*params, limit),
            ).fetchall()
            return [{"artist": r[0], "plays": r[1]} for r in rows]

        def top_albums(where_sql: str, params: tuple[Any, ...] = (), limit: int = 14) -> list[dict[str, Any]]:
            rows = conn.execute(
                f"SELECT artist, album, COUNT(*) as c FROM scrobbles WHERE album != '' AND {where_sql} "
                "GROUP BY artist, album ORDER BY c DESC LIMIT ?",
                (*params, limit),
            ).fetchall()
            return [{"artist": r[0], "album": r[1], "plays": r[2]} for r in rows]

        slices = [
            {
                "id": "recent-90d",
                "label": "Recent 90-day obsessions",
                "angle": "Suggest albums by adjacent or deeper-cut artists that extend this current listening streak without repeating the same obvious top-40 picks.",
                "artists": top_artists("played_at >= ?", (recent_cutoff,)),
                "albums": top_albums("played_at >= ?", (recent_cutoff,)),
            },
            {
                "id": "late-night",
                "label": "Late-night rotation (22:00–04:00 UTC)",
                "angle": "Focus on atmospheric, nocturnal, headphone-deep, or hypnotic records that fit late-night listening.",
                "artists": top_artists("CAST(strftime('%H', played_at, 'unixepoch') AS INTEGER) IN (22,23,0,1,2,3)"),
                "albums": top_albums("CAST(strftime('%H', played_at, 'unixepoch') AS INTEGER) IN (22,23,0,1,2,3)"),
            },
            {
                "id": "all-time-deep",
                "label": "All-time anchors (deep lineage & roots)",
                "angle": "Trace backward to seminal influences, shared producers, sister scenes, and lesser-known cult albums behind these favorite artists.",
                "artists": top_artists("1=1", (), 24),
                "albums": top_albums("1=1", (), 16),
            },
            {
                "id": "cross-scene",
                "label": "Cross-scene & international bridges",
                "angle": "Recommend acclaimed non-English, experimental, electronic, or genre-blending albums that sit at the intersection of these artists.",
                "artists": top_artists("played_at >= ?", (mid_cutoff,), 24),
                "albums": top_albums("played_at >= ?", (mid_cutoff,), 14),
            },
            {
                "id": "forgotten-favorites",
                "label": "Earlier-year obsessions (over 1 year ago)",
                "angle": "Surface great albums connected to artists this listener loved in earlier years, focusing on under-explored peers and newer records in that vein.",
                "artists": top_artists("played_at < ?", (mid_cutoff,), 20),
                "albums": top_albums("played_at < ?", (mid_cutoff,), 14),
            },
        ]
        return [s for s in slices if s["artists"]]
    finally:
        conn.close()


def build_slice_prompt(slice_data: dict[str, Any], count: int = 18) -> str:
    return (
        f"Listening slice: {slice_data['label']}\n"
        f"Curation angle: {slice_data['angle']}\n\n"
        f"Top artists:\n{json.dumps(slice_data['artists'], ensure_ascii=False)}\n\n"
        f"Top albums:\n{json.dumps(slice_data['albums'], ensure_ascii=False)}\n\n"
        f"Recommend {count} real full-length studio albums NOT listed above.\n"
        "Rules:\n"
        "- Include at most 1 album per recommended artist.\n"
        "- Prioritize genuine musical/production/scene kinship over generic mainstream filler.\n"
        "- NO editorial descriptions, reviews, or liner notes.\n"
        "- Return ONLY valid JSON with exact schema:\n"
        '{\n'
        '  "albums": [\n'
        '    {\n'
        '      "artist": "Exact Artist Name",\n'
        '      "title": "Exact Studio Album Title",\n'
        '      "year": 2019,\n'
        '      "seeds": ["1-2 artists from the input list that connect to this pick"],\n'
        '      "tags": ["2-3 short lowercase scene/genre tags"]\n'
        '    }\n'
        '  ]\n'
        '}'
    )


def verify_musicbrainz(artist: str, title: str, timeout: int = 15, max_retries: int = 4) -> dict[str, Any] | None:
    """Verify an album exists as a MusicBrainz release-group; retries on 503/429."""
    queries = [
        f'releasegroup:"{title}" AND artist:"{artist}" AND primarytype:album',
        f"releasegroup:{title} AND artist:{artist} AND primarytype:album",
    ]
    target_a = normalize_key(artist)
    target_t = normalize_key(title)

    for q in queries:
        url = "https://musicbrainz.org/ws/2/release-group?" + urllib.parse.urlencode(
            {"query": q, "fmt": "json", "limit": 8}
        )
        data = None
        for attempt in range(max_retries):
            req = urllib.request.Request(
                url,
                headers={
                    "User-Agent": "NavidromePersonalDiscovery/1.0 (https://github.com/navidrome/navidrome)",
                    "Accept": "application/json",
                },
            )
            try:
                with urllib.request.urlopen(req, timeout=timeout) as resp:
                    data = json.loads(resp.read().decode("utf-8"))
                break
            except urllib.error.HTTPError as e:
                if e.code in (429, 500, 502, 503, 504) and attempt + 1 < max_retries:
                    time.sleep(min(2.0 * (2**attempt), 15.0))
                    continue
                break
            except Exception:
                if attempt + 1 < max_retries:
                    time.sleep(2.0 * (attempt + 1))
                    continue
                break

        if not data:
            continue

        for rg in data.get("release-groups") or []:
            rg_title = str(rg.get("title") or "")
            credits = rg.get("artist-credit") or []
            rg_artist = "".join(
                str(c.get("name") or "") + str(c.get("joinphrase") or "")
                for c in credits
                if isinstance(c, dict)
            ).strip()
            if not rg_title or not rg_artist:
                continue
            nt = normalize_key(rg_title)
            na = normalize_key(rg_artist)
            if (nt == target_t or (len(target_t) >= 5 and (target_t in nt or nt in target_t))) and (
                na == target_a or target_a in na or na in target_a
            ):
                mbid = rg.get("id", "")
                first_date = str(rg.get("first-release-date") or "")
                year = int(first_date[:4]) if len(first_date) >= 4 and first_date[:4].isdigit() else 0
                return {
                    "mbid": mbid,
                    "artist": rg_artist,
                    "title": rg_title,
                    "year": year,
                    "infoUrl": f"https://musicbrainz.org/release-group/{mbid}" if mbid else "",
                    "artworkUrl": f"https://coverartarchive.org/release-group/{mbid}/front-250" if mbid else "",
                }
        time.sleep(1.3)
    return None


def to_navidrome_suggestions(picks: list[dict[str, Any]], limit: int = 40) -> dict[str, Any]:
    """Format verified picks into Navidrome's exact PUT /api/suggestions/upload schema."""
    albums = []
    for p in picks[:limit]:
        seeds = p.get("seeds") or []
        reason = f"Similar to {' and '.join(seeds[:2])}" if seeds else ""
        entry: dict[str, Any] = {
            "title": p["title"],
            "artist": p["artist"],
            "source": "featherless",
            "score": round(float(p.get("score", 1.0)), 3),
        }
        if p.get("year"):
            entry["year"] = int(p["year"])
        if p.get("artworkUrl"):
            entry["artworkUrl"] = p["artworkUrl"]
        if p.get("infoUrl"):
            entry["infoUrl"] = p["infoUrl"]
        if reason:
            entry["reason"] = reason
        if seeds:
            entry["seeds"] = seeds[:3]
        albums.append(entry)
    return {
        "generatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "albums": albums,
    }


def run_discover(args: argparse.Namespace) -> int:
    history_db = Path(args.history_db)
    cache_dir = Path(args.cache_dir)
    out_file = Path(args.out_file)

    if not history_db.exists():
        print(f"History DB not found: {history_db}", file=sys.stderr)
        return 1

    slices = build_listening_slices(history_db)
    excluded_albums, excluded_tracks = load_owned_and_heard(cache_dir, history_db)
    print(f"Loaded {len(slices)} listening slices | excluding {len(excluded_albums)} owned/heard albums")

    if args.dry_run:
        for sl in slices:
            top3 = ", ".join(a["artist"] for a in sl["artists"][:5])
            print(f"  [dry-run] {sl['id']}: {sl['label']} -> {top3}")
        return 0

    client = FeatherlessClient.from_env(Path(args.key_file) if args.key_file else None)
    models = [m.strip() for m in args.models.split(",") if m.strip()]

    candidates: dict[str, dict[str, Any]] = {}
    for sl in slices:
        prompt = build_slice_prompt(sl, count=args.per_slice)
        for model in models:
            print(f"Mining slice '{sl['id']}' with {model}...", flush=True)
            try:
                res = client.chat_json(model, DISCOVER_SYSTEM, prompt, temperature=0.5, max_tokens=2200)
            except Exception as e:
                print(f"[ERR] {sl['id']} ({model}): {e}", file=sys.stderr)
                continue
            for item in res.get("albums") or []:
                if not isinstance(item, dict):
                    continue
                artist = str(item.get("artist") or "").strip()
                title = str(item.get("title") or "").strip()
                if not artist or not title:
                    continue
                key = album_key(artist, title)
                if key in excluded_albums or key in excluded_tracks:
                    continue
                seeds = [str(s).strip() for s in (item.get("seeds") or []) if str(s).strip()][:3]
                tags = [str(t).strip().lower() for t in (item.get("tags") or []) if str(t).strip()][:4]
                if key not in candidates:
                    candidates[key] = {
                        "artist": artist,
                        "title": title,
                        "year": int(item["year"]) if str(item.get("year", "")).isdigit() else 0,
                        "seeds": seeds,
                        "tags": tags,
                        "slices": [sl["id"]],
                        "votes": 1,
                    }
                else:
                    c = candidates[key]
                    c["votes"] += 1
                    if sl["id"] not in c["slices"]:
                        c["slices"].append(sl["id"])
                    for s in seeds:
                        if s not in c["seeds"] and len(c["seeds"]) < 3:
                            c["seeds"].append(s)

    ranked = sorted(candidates.values(), key=lambda x: (x["votes"], len(x["slices"])), reverse=True)
    print(f"Collected {len(ranked)} unique unowned candidate albums. Verifying via MusicBrainz...")

    verified: list[dict[str, Any]] = []
    seen_artists: set[str] = set()
    for idx, cand in enumerate(ranked, 1):
        if args.max_verify and idx > args.max_verify:
            break
        akey = normalize_key(cand["artist"])
        if akey in seen_artists:
            continue
        if args.skip_verify:
            verified.append({**cand, "score": float(cand["votes"])})
            seen_artists.add(akey)
            continue
        mb = verify_musicbrainz(cand["artist"], cand["title"])
        time.sleep(1.4)  # MusicBrainz public API rate limit (~1 req/sec)
        if not mb:
            print(f"  [skip unverified] {cand['artist']} - {cand['title']}", flush=True)
            continue
        # Re-check exclusion against canonical MusicBrainz title/artist
        if album_key(mb["artist"], mb["title"]) in excluded_albums:
            continue
        seen_artists.add(normalize_key(mb["artist"]))
        merged = {
            **cand,
            **mb,
            "score": round(cand["votes"] + 0.25 * len(cand["slices"]), 3),
        }
        verified.append(merged)
        print(f"  [verified #{len(verified)}] {mb['artist']} - {mb['title']} ({mb['year'] or '?'})", flush=True)

    out_file.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "total_verified": len(verified),
        "picks": verified,
        "navidrome_upload_preview": to_navidrome_suggestions(verified, limit=40),
    }
    out_file.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Saved {len(verified)} verified album picks -> {out_file}")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Deep Picks for You album discovery via Featherless + MusicBrainz")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_run = sub.add_parser("run", help="Mine history.db, discover albums, verify on MusicBrainz, and save stockpile")
    p_run.add_argument("--history-db", default=str(DEFAULT_HISTORY_DB))
    p_run.add_argument("--cache-dir", default=str(DEFAULT_CACHE_DIR))
    p_run.add_argument("--out-file", default=str(DEFAULT_OUT_FILE))
    p_run.add_argument("--key-file", default="")
    p_run.add_argument("--models", default=",".join(DEFAULT_DISCOVER_MODELS))
    p_run.add_argument("--per-slice", type=int, default=18)
    p_run.add_argument("--max-verify", type=int, default=150)
    p_run.add_argument("--skip-verify", action="store_true")
    p_run.add_argument("--dry-run", action="store_true")

    args = parser.parse_args(argv)
    if args.cmd == "run":
        return run_discover(args)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
