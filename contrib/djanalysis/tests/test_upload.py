import argparse
import hashlib
import json

from djanalysis import __main__ as cli


class FakeUploader:
    def __init__(self, checksums=None, remote_stems=None):
        self._checksums = dict(checksums or {})
        self._remote_stems = remote_stems
        self.put_calls: list[str] = []
        self.put_stem_calls: list[tuple[str, str, bytes]] = []
        self.status_calls: list[dict] = []

    def checksums(self):
        return dict(self._checksums)

    def stems(self):
        if self._remote_stems is None:
            return None
        return {sid: dict(parts) for sid, parts in self._remote_stems.items()}

    def put(self, song_id: str, body: bytes):
        self.put_calls.append(song_id)
        self._checksums[song_id] = hashlib.sha256(body).hexdigest()

    def put_stem(self, song_id: str, part: str, body: bytes):
        self.put_stem_calls.append((song_id, part, body))
        if self._remote_stems is not None:
            self._remote_stems.setdefault(song_id, {})[part] = len(body)

    def put_status(self, payload: dict):
        self.status_calls.append(payload)


def _setup_dirs(tmp_path, monkeypatch):
    cache = tmp_path / "cache"
    stems = tmp_path / "stems"
    manifest = tmp_path / "uploaded-stems.json"
    cache.mkdir()
    stems.mkdir()
    monkeypatch.setattr(cli, "CACHE", cache)
    monkeypatch.setattr(cli, "STEMS", stems)
    monkeypatch.setattr(cli, "STEM_MANIFEST", manifest)
    monkeypatch.setattr(cli, "report_status", lambda *a, **kw: None)
    return cache, stems, manifest


def test_metadata_only_edit_skips_unchanged_stems_via_server_manifest(tmp_path, monkeypatch):
    cache, stems, manifest = _setup_dirs(tmp_path, monkeypatch)
    (cache / "s1.json").write_text(json.dumps({"schema": 3, "vocal_harshness": 0.2}))
    stem_dir = stems / "s1"
    stem_dir.mkdir()
    (stem_dir / "intro_vocals.flac").write_bytes(b"fLaC-vocals-1")
    (stem_dir / "outro_inst.flac").write_bytes(b"fLaC-inst-12345")

    up = FakeUploader(
        checksums={"s1": "old-json-sha"},
        remote_stems={"s1": {"intro_vocals": len(b"fLaC-vocals-1"), "outro_inst": len(b"fLaC-inst-12345")}},
    )
    monkeypatch.setattr(cli.Uploader, "from_settings", classmethod(lambda cls: up))

    rc = cli.upload(argparse.Namespace())
    assert rc == 0
    assert up.put_calls == ["s1"]
    assert up.put_stem_calls == []
    # Backfilled local manifest for future content-only change detection.
    saved = json.loads(manifest.read_text())
    assert "intro_vocals" in saved["s1"]
    assert "outro_inst" in saved["s1"]


def test_metadata_only_edit_skips_unchanged_stems_via_local_manifest_fallback(tmp_path, monkeypatch):
    cache, stems, _ = _setup_dirs(tmp_path, monkeypatch)
    (cache / "s1.json").write_text(json.dumps({"schema": 3, "v": 1}))
    stem_dir = stems / "s1"
    stem_dir.mkdir()
    (stem_dir / "intro_vocals.flac").write_bytes(b"fLaC-vocals-1")

    # Older server without /stems endpoint (returns None).
    up = FakeUploader(checksums={}, remote_stems=None)
    monkeypatch.setattr(cli.Uploader, "from_settings", classmethod(lambda cls: up))

    # First upload sends both JSON and stem.
    assert cli.upload(argparse.Namespace()) == 0
    assert up.put_calls == ["s1"]
    assert [(sid, part) for sid, part, _ in up.put_stem_calls] == [("s1", "intro_vocals")]

    # Metadata-only JSON edit: second upload sends ONLY the JSON and skips the unchanged stem.
    up.put_calls.clear()
    up.put_stem_calls.clear()
    (cache / "s1.json").write_text(json.dumps({"schema": 3, "v": 2, "vocal_harshness": 0.7}))

    assert cli.upload(argparse.Namespace()) == 0
    assert up.put_calls == ["s1"]
    assert up.put_stem_calls == []


def test_new_and_changed_stems_still_upload(tmp_path, monkeypatch):
    cache, stems, _ = _setup_dirs(tmp_path, monkeypatch)
    (cache / "s1.json").write_text(json.dumps({"schema": 3}))
    stem_dir = stems / "s1"
    stem_dir.mkdir()
    (stem_dir / "intro_vocals.flac").write_bytes(b"fLaC-AAAA")
    (stem_dir / "outro_inst.flac").write_bytes(b"fLaC-BBBB")

    up = FakeUploader(checksums={}, remote_stems={})
    monkeypatch.setattr(cli.Uploader, "from_settings", classmethod(lambda cls: up))
    assert cli.upload(argparse.Namespace()) == 0
    assert len(up.put_stem_calls) == 2

    # Same-size content edit to intro_vocals + brand new outro_drums; outro_inst untouched, JSON untouched.
    up.put_calls.clear()
    up.put_stem_calls.clear()
    (stem_dir / "intro_vocals.flac").write_bytes(b"fLaC-XXXX")
    (stem_dir / "outro_drums.flac").write_bytes(b"fLaC-DRUMS-NEW")

    assert cli.upload(argparse.Namespace()) == 0
    assert up.put_calls == []
    uploaded_parts = sorted(part for _, part, _ in up.put_stem_calls)
    assert uploaded_parts == ["intro_vocals", "outro_drums"]


def test_missing_server_stem_reuploads_even_if_in_local_manifest(tmp_path, monkeypatch):
    cache, stems, _ = _setup_dirs(tmp_path, monkeypatch)
    (cache / "s1.json").write_text(json.dumps({"schema": 3}))
    stem_dir = stems / "s1"
    stem_dir.mkdir()
    (stem_dir / "intro_vocals.flac").write_bytes(b"fLaC-vocals")

    up = FakeUploader(checksums={}, remote_stems={})
    monkeypatch.setattr(cli.Uploader, "from_settings", classmethod(lambda cls: up))
    assert cli.upload(argparse.Namespace()) == 0
    assert len(up.put_stem_calls) == 1

    # Simulate server losing its stem file while local manifest still records it.
    up.put_calls.clear()
    up.put_stem_calls.clear()
    up._remote_stems.clear()

    assert cli.upload(argparse.Namespace()) == 0
    assert up.put_calls == []
    assert [(sid, part) for sid, part, _ in up.put_stem_calls] == [("s1", "intro_vocals")]
