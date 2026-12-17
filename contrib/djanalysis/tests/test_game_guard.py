import json

from djanalysis.__main__ import allowed_gpu_apps, find_blocking_game, is_current, select_run_mode


def test_is_current_treats_beatless_schema2_as_current_for_stems(tmp_path):
    p = tmp_path / "song.json"
    p.write_text(json.dumps({"schema": 2, "beatless": True, "source": {"size": 123}}))
    assert is_current(p, {"size": 123}, want_stems=True) is True
    p.write_text(json.dumps({"schema": 2, "beatless": False, "source": {"size": 123}}))
    assert is_current(p, {"size": 123}, want_stems=True) is False
    # A track rescued from beatless=True by regrid has bar_energy_db=[] and needs re-analysis.
    p.write_text(json.dumps({"schema": 2, "beatless": False, "bar_energy_db": [], "source": {"size": 123}}))
    assert is_current(p, {"size": 123}, want_stems=False) is False


def test_allowed_gpu_apps_reads_env_and_settings_file(monkeypatch, tmp_path):
    monkeypatch.delenv("DJ_ALLOWED_GPU_APPS", raising=False)
    (tmp_path / "dj.env").write_text("DJ_ALLOWED_GPU_APPS=AppOne.exe, App Two\n")
    monkeypatch.setattr("djanalysis.subsonic.CONFIG_DIR", tmp_path)
    assert allowed_gpu_apps() == ["appone.exe", "app two"]

    monkeypatch.setenv("DJ_ALLOWED_GPU_APPS", "Override.exe")
    assert allowed_gpu_apps() == ["override.exe"]


def test_find_blocking_game_blocks_unknown_and_allows_whitelisted():
    smi = (
        r"S:\steamapps\common\LightGame\LightGame.exe" + "\n"
        r"|    0   N/A  N/A   27238      G   C:\windows\system32\explorer.exe          2MiB |" + "\n"
        r"|    0   N/A  N/A    1234      G   ...common\LightGame\LightGame.exe   600MiB |"
    )
    assert find_blocking_game(smi) is not None
    assert find_blocking_game(smi, ["lightgame.exe"]) is None
    assert find_blocking_game(smi, ["LightGame"]) is None


def test_find_blocking_game_still_blocks_other_games_alongside_whitelisted():
    smi = (
        r"S:\steamapps\common\LightGame\LightGame.exe" + "\n"
        r"S:\steamapps\common\HeavyGame\HeavyGame.exe"
    )
    blocked = find_blocking_game(smi, ["lightgame.exe"])
    assert blocked is not None
    assert "HeavyGame.exe" in blocked


def test_select_run_mode_low_profile_uses_cpu_for_new_songs_and_defers_stems(monkeypatch, tmp_path):
    monkeypatch.setattr("djanalysis.__main__.resolve_device", lambda _: "cuda")
    # s1 already has schema 2 (needs stems only); s2 is unanalysed.
    (tmp_path / "s1.json").write_text(json.dumps({"schema": 2, "beatless": False, "source": {"size": 10}}))
    songs = [{"id": "s1", "size": 10}, {"id": "s2", "size": 20}]

    # With low_profile and a game running: switch to cpu, disable stems, only queue unanalysed s2.
    device, stems, todo, paused = select_run_mode(
        songs, tmp_path,
        requested_device="auto", want_stems=True, force=False,
        ignore_game=False, low_profile=True, blocking_game="PathOfExileSteam.exe",
    )
    assert device == "cpu"
    assert stems is False
    assert [s["id"] for s in todo] == ["s2"]
    assert paused is None

    # When only stem work remains while a game is running, defer cleanly instead of running htdemucs on CPU.
    device, stems, todo, paused = select_run_mode(
        [{"id": "s1", "size": 10}], tmp_path,
        requested_device="auto", want_stems=True, force=False,
        ignore_game=False, low_profile=True, blocking_game="PathOfExileSteam.exe",
    )
    assert todo == []
    assert paused == "PathOfExileSteam.exe"

    # Without low_profile, a game pauses the whole run as before.
    device, stems, todo, paused = select_run_mode(
        songs, tmp_path,
        requested_device="auto", want_stems=True, force=False,
        ignore_game=False, low_profile=False, blocking_game="PathOfExileSteam.exe",
    )
    assert paused == "PathOfExileSteam.exe"
