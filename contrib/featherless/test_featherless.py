"""Unit tests for the offline Featherless Navidrome pipelines (no live network calls)."""

from __future__ import annotations

import http.server
import json
import sqlite3
import tempfile
import threading
import unittest
from pathlib import Path

from .client import FeatherlessClient, extract_json, load_api_key
from .discover_picks import album_key, build_listening_slices, load_owned_and_heard, to_navidrome_suggestions
from .enrich import enrich_song, load_song_record, rebuild_sqlite_index, search_vibe
from .status import build_status_snapshot, write_status_file
from .ui_tournament import extract_html, lint_studio_noir, render_arena_html, run_generate


class _FakeFeatherlessHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, format: str, *args: object) -> None:  # pragma: no cover
        return

    def do_GET(self) -> None:
        if self.path.endswith("/models"):
            body = json.dumps({"data": [{"id": "mock/70b"}, {"id": "mock/32b"}]}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(body)
            return
        self.send_response(404)
        self.end_headers()

    def do_POST(self) -> None:
        length = int(self.headers.get("Content-Length", "0"))
        req = json.loads(self.rfile.read(length).decode("utf-8"))
        user_msg = req["messages"][-1]["content"]
        sys_msg = req["messages"][0]["content"]

        if "HTML5 prototype" in sys_msg:
            content = "<!DOCTYPE html><html><body><h1>Mock Variant</h1></body></html>"
        elif "Translate these" in user_msg:
            content = "1: Hello world"
        elif "Score the emotional mood" in user_msg:
            content = json.dumps({
                "valence": 0.4,
                "arousal": 0.6,
                "language": "es",
                "stance": "defiant joy",
                "description": "Sharp defiant pulse with rising energy. Stays taut throughout.",
            })
        else:
            content = json.dumps({
                "culture": {
                    "scenes": ["nuevo flamenco", "experimental pop"],
                    "era": "2020s",
                    "region": "Spain",
                    "textures": ["handclaps", "sub-bass", "chopped vocals"],
                    "contexts": ["late-night walk", "club peak"],
                    "bridges_well_into": ["uk garage", "art pop"],
                    "clashes_with": ["country ballads"],
                },
                "vibe": {
                    "mood_words": ["defiant", "kinetic", "nocturnal", "sharp"],
                    "imagery": ["neon asphalt", "chrome flash"],
                    "arc": "sudden drop",
                },
            })

        body = json.dumps({"choices": [{"message": {"content": content}}]}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(body)


class FeatherlessPipelineTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _FakeFeatherlessHandler)
        cls.port = cls.server.server_address[1]
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.shutdown()
        cls.server.server_close()

    def _client(self) -> FeatherlessClient:
        return FeatherlessClient(api_key="test-key", base_url=f"http://127.0.0.1:{self.port}/v1")

    def test_extract_json_handles_fences_and_think(self) -> None:
        raw = '<think>reasoning</think>\n```json\n{"a": 1, "b": "ok"}\n```'
        self.assertEqual(extract_json(raw), {"a": 1, "b": "ok"})

    def test_load_api_key_from_file(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            kf = Path(td) / "featherless.env"
            kf.write_text("# comment\nFEATHERLESS_API_KEY='secret-123'\n", encoding="utf-8")
            self.assertEqual(load_api_key(kf), "secret-123")

    def test_enrich_song_and_sqlite_vibe_search(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            cache_dir = root / "cache"
            lyrics_dir = root / "lyrics"
            enrich_dir = root / "enrichment"
            cache_dir.mkdir()
            lyrics_dir.mkdir()
            enrich_dir.mkdir()

            (cache_dir / "song1.json").write_text(
                json.dumps({
                    "bpm": 102.0,
                    "key": {"camelot": "6A"},
                    "styles": [["Electronic---Experimental", 0.5]],
                    "mood": {"party": 0.7},
                    "source": {"id": "song1", "artist": "ROSALÍA", "title": "SAOKO", "album": "MOTOMAMI"},
                }),
                encoding="utf-8",
            )
            (lyrics_dir / "song1.json").write_text(
                json.dumps({"lyrics": "Hola mundo", "language": "es", "instrumental": False, "sha256": "abc"}),
                encoding="utf-8",
            )

            song = load_song_record(cache_dir / "song1.json", lyrics_dir)
            rec = enrich_song(
                self._client(),
                song,
                atlas_model="mock/70b",
                consensus_models=("mock/32b", "mock/70b"),
                translate_model="mock/32b",
            )
            self.assertIn("nuevo flamenco", rec["culture"]["scenes"])
            self.assertEqual(rec["lyric_consensus"]["valence"], 0.4)
            self.assertEqual(rec["translation"]["lines"][0]["en"], "Hello world")

            (enrich_dir / "song1.json").write_text(json.dumps(rec), encoding="utf-8")
            db_path = root / "lib.sqlite"
            self.assertEqual(rebuild_sqlite_index(enrich_dir, db_path), 1)
            hits = search_vibe(db_path, "neon asphalt")
            self.assertEqual(len(hits), 1)
            self.assertEqual(hits[0]["artist"], "ROSALÍA")

    def test_ui_tournament_extract_and_arena(self) -> None:
        html = extract_html("<think>ok</think>```html\n<!DOCTYPE html><html><body>Hi</body></html>\n```")
        self.assertTrue(html.startswith("<!DOCTYPE html>"))
        arena = render_arena_html(
            "dj-hud",
            1,
            [
                {"id": "r1_v01", "name": "Variant 01", "direction": "Hardware", "file": "r1_v01.html"},
                {"id": "r1_v02", "name": "Variant 02", "direction": "Swiss", "file": "r1_v02.html"},
            ],
        )
        self.assertIn("r1_v01.html", arena)
        self.assertIn("Navidrome DJ Transition HUD", arena)
        self.assertEqual(lint_studio_noir("<style>body{background:#19191b}</style>"), [])
        self.assertTrue(len(lint_studio_noir("<style>body{background:linear-gradient(red,blue)}</style>")) >= 2)

    def test_discover_slices_and_suggestion_format(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            db = root / "history.db"
            conn = sqlite3.connect(db)
            conn.execute(
                "CREATE TABLE scrobbles (played_at INTEGER, artist TEXT, track TEXT, album TEXT)"
            )
            now = 1_760_000_000
            for i in range(5):
                conn.execute("INSERT INTO scrobbles VALUES (?, ?, ?, ?)", (now - i * 3600, "Tim Hecker", f"Track {i}", "Virgins"))
            conn.commit()
            conn.close()

            slices = build_listening_slices(db)
            self.assertTrue(any(s["id"] == "recent-90d" for s in slices))
            excl_alb, _ = load_owned_and_heard(root / "empty", db)
            self.assertIn(album_key("Tim Hecker", "Virgins (Deluxe Edition)"), excl_alb)

            upload = to_navidrome_suggestions(
                [{"artist": "Loscil", "title": "Plume", "year": 2006, "seeds": ["Tim Hecker"], "score": 2.0}]
            )
            self.assertEqual(upload["albums"][0]["reason"], "Similar to Tim Hecker")
            self.assertEqual(upload["albums"][0]["source"], "featherless")

    def test_status_snapshot_and_atomic_write(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            cache_dir = root / "cache"
            out_dir = root / "out"
            enrich_dir = out_dir / "enrichment"
            cache_dir.mkdir()
            enrich_dir.mkdir(parents=True)
            (cache_dir / "s1.json").write_text("{}", encoding="utf-8")
            (cache_dir / "s2.json").write_text("{}", encoding="utf-8")
            (enrich_dir / "s1.json").write_text(
                json.dumps({
                    "id": "s1",
                    "artist": "ROSALÍA",
                    "title": "SAOKO",
                    "culture": {"scenes": ["nuevo flamenco", "art pop"]},
                    "lyric_consensus": {"valence": 0.5, "arousal": 0.8},
                    "translation": {"lines": [{"orig": "a", "en": "b"}]},
                }),
                encoding="utf-8",
            )
            snap = build_status_snapshot(cache_dir=cache_dir, out_dir=out_dir, active_step=1, eta_text="~10m", err_count=0)
            self.assertEqual(snap["enriched_count"], 1)
            self.assertEqual(snap["total_songs"], 2)
            self.assertEqual(snap["s1_pct"], 50.0)
            self.assertEqual(snap["translations"], 1)
            status_file = out_dir / "status.json"
            write_status_file(status_file, snap)
            loaded = json.loads(status_file.read_text(encoding="utf-8"))
            self.assertEqual(loaded["s1_pct"], 50.0)


if __name__ == "__main__":
    unittest.main()
