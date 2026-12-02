from datetime import datetime, timezone

from djanalysis.status import _parse_systemd_utc, format_status, report_status, short_game_name


def test_short_game_name_strips_paths():
    assert short_game_name(r"S:\steamapps\common\Game\Game.exe") == "Game.exe"
    assert short_game_name("| 0 N/A N/A 1234 G C:\\Program Files\\Test\\TestApp.exe 900MiB |") == "TestApp.exe"
    assert short_game_name(None) is None


def test_parse_systemd_utc():
    assert _parse_systemd_utc("Wed 2026-12-02 00:31:34 UTC") == "2026-12-02T00:31:34Z"
    assert _parse_systemd_utc("n/a") is None
    assert _parse_systemd_utc("") is None


def test_report_status_writes_local_and_pushes_clean_payload(tmp_path, monkeypatch):
    pushed = []

    class FakeUploader:
        def put_status(self, payload):
            pushed.append(payload)

    monkeypatch.setattr(
        "djanalysis.status.query_systemd_timer",
        lambda: {"timerActive": True, "nextRunAt": "2026-12-02T00:31:34Z", "lastTriggerAt": None, "serviceState": None},
    )

    status_file = tmp_path / "status.json"
    doc = report_status(
        {"state": "paused_game", "game": "Game.exe", "pending": 11, "totalSongs": 882},
        path=status_file,
        uploader=FakeUploader(),
    )
    assert status_file.exists()
    assert doc["nextRunAt"] == "2026-12-02T00:31:34Z"
    assert len(pushed) == 1
    assert "pid" not in pushed[0]
    assert pushed[0]["state"] == "paused_game"
    assert pushed[0]["game"] == "Game.exe"


def test_format_status_shows_running_and_schedule():
    now = datetime(2026, 12, 1, 21, 45, 0, tzinfo=timezone.utc)
    doc = {
        "state": "running",
        "current": 4,
        "total": 11,
        "currentTrack": "Artist - Song",
        "startedAt": "2026-12-01T21:44:40Z",
        "pid": None,
    }
    timer = {"timerActive": True, "nextRunAt": "2026-12-02T00:30:00Z", "lastTriggerAt": None}
    out = format_status(doc, timer, library_counts=(882, 8), now=now)
    assert "Analysing — 4 / 11 (36%)" in out
    assert "Track:      Artist - Song" in out
    assert "874 / 882 songs analysed (8 pending)" in out
    assert "in 2h 45m" in out
