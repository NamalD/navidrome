from djanalysis.__main__ import allowed_gpu_apps, find_blocking_game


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
