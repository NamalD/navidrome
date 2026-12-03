import json
import subprocess

import pytest

from djanalysis import lyrics as ly


def test_clean_drops_timestamps_sections_and_extra_repeats():
    text = "[00:01.00]Hold on\n[Chorus]\nHold on\n\n(Verse 2)\nHOLD ON!\nLet go\n[00:09.50] Let go"
    assert ly.clean(text) == "Hold on\nHold on\nLet go\nLet go"


@pytest.mark.parametrize("text", ["", "Instrumental", "[Instrumental]", "  instrumental  \n", "(No lyrics)"])
def test_clean_treats_placeholders_as_no_lyrics(text):
    assert ly.clean(text) is None


def test_clean_keeps_short_real_lyrics():
    assert ly.clean("Oh, oh") == "Oh, oh"


def test_batches_respect_song_and_character_limits():
    songs = [{"id": str(i), "lyrics": "x" * 10} for i in range(45)]
    assert [len(b) for b in ly.batches(songs)] == [20, 20, 5]
    big = [{"id": str(i), "lyrics": "x" * 10_000} for i in range(30)]
    out = list(ly.batches(big))
    assert all(sum(len(s["lyrics"]) for s in b) <= ly.BATCH_CHARS for b in out)
    assert all(len(s["lyrics"]) == ly.MAX_SONG_CHARS for b in out for s in b)
    assert sum(len(b) for b in out) == 30


def test_writer_commands():
    cmd, stdin = ly.writer_command("claude", None, "PROMPT")
    assert cmd[:4] == ["claude", "-p", "--model", "sonnet"]
    assert stdin == "PROMPT"
    assert "--json-schema" in cmd and "--tools" in cmd
    cmd, stdin = ly.writer_command("agy", "gemini-x", "PROMPT")
    assert cmd[0] == "agy" and cmd[-1] == "-p=PROMPT" and stdin is None
    assert "--model" in cmd
    with pytest.raises(ValueError):
        ly.writer_command("other", None, "P")


def item(sid, **kw):
    base = {"id": sid, "valence": -0.5, "arousal": 0.1, "language": "en", "themes": ["loss"],
            "description": "A resigned, aching sadness that softens into acceptance.", "instrumental": False}
    return {**base, **kw}


def fake_runner(stdout, returncode=0, seen=None):
    def run(cmd, **kw):
        if seen is not None:
            seen.append((cmd, kw))
        return subprocess.CompletedProcess(cmd, returncode, stdout=stdout, stderr="boom")
    return run


def test_describe_reads_claude_structured_output_and_drops_bad_items(tmp_path):
    out = json.dumps({"is_error": False, "result": "...", "structured_output": {"songs": [
        item("a"), item("b", valence=3), item("stranger"), {"id": "c"},
    ]}})
    seen = []
    batch = [{"id": i, "artist": "A", "title": "T", "lyrics": "la"} for i in "abc"]
    got = ly.describe(batch, "claude", None, tmp_path / "w", runner=fake_runner(out, seen=seen))
    assert list(got) == ["a"]
    cmd, kw = seen[0]
    assert '"id": "a"' in kw["input"] and kw["cwd"] == tmp_path / "w"


def test_describe_reads_agy_text_answer(tmp_path):
    out = json.dumps({"status": "SUCCESS", "response": json.dumps({"songs": [item("a")]})})
    got = ly.describe([{"id": "a", "lyrics": "la"}], "agy", None, tmp_path, runner=fake_runner(out))
    assert got["a"]["valence"] == -0.5


@pytest.mark.parametrize("stdout,code", [
    ("", 1),
    ("not json", 0),
    (json.dumps({"is_error": True, "result": "usage limit reached"}), 1),
    (json.dumps({"status": "ERROR", "error": "quota"}), 1),
])
def test_describe_raises_when_the_call_fails(tmp_path, stdout, code):
    with pytest.raises(ly.WriterError):
        ly.describe([{"id": "a", "lyrics": "la"}], "claude", None, tmp_path, runner=fake_runner(stdout, code))


def test_apply_to_analysis_sets_and_removes_lyrics_mood():
    entry = {**item("a"), "sha256": "h", "desc_embedding": [0.6, 0.8], "text_embedding": [1, 0], "lyrics": "la"}
    doc = {"schema": 3}
    assert ly.apply_to_analysis(doc, entry)
    assert doc["lyrics_mood"] == {"sha256": "h", "valence": -0.5, "arousal": 0.1, "language": "en",
                                  "themes": ["loss"], "description": item("a")["description"],
                                  "embedding": [0.6, 0.8]}
    assert not ly.apply_to_analysis(doc, entry)  # unchanged
    assert ly.apply_to_analysis(doc, {"sha256": "h", "instrumental": True})
    assert "lyrics_mood" not in doc
    assert not ly.apply_to_analysis(doc, None)
