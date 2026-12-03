import json
import subprocess

from djanalysis import lyrics_eval as ev


def song(artist, desc, text, valence, arousal, audio):
    return {"artist": artist, "title": artist, "audio": audio,
            "entry": {"desc_embedding": desc, "text_embedding": text, "valence": valence, "arousal": arousal,
                      "lyrics": f"{artist} line 1\n{artist} line 2"}}


SONGS = {
    "a": song("A", [1, 0], [1, 0], -0.8, 0.0, [1, 0]),
    "a2": song("A", [1, 0], [1, 0], -0.8, 0.0, [1, 0]),       # same artist: never proposed
    "d": song("D", [0.9, 0.1], [0, 1], 0.5, 0.5, [0, 1]),      # closest description
    "t": song("T", [0, 1], [0.95, 0.05], 0.9, 0.9, [0, 1]),    # closest raw lyrics
    "v": song("V", [0, 1], [0, 1], -0.8, 0.1, [0, 1]),         # closest valence/arousal
    "s": song("S", [0, 1], [0, 1], 0.9, -0.9, [1, 0.01]),      # closest sound
}


def test_each_method_proposes_its_nearest_other_artist_song():
    p = ev.proposals(SONGS, "a")
    assert p["desc"] == "d"
    assert p["text"] == "t"
    assert p["va"] == "v"
    assert p["sound"] == "s"
    assert set(p) == set(ev.METHODS)
    assert "a2" not in p.values()


def test_groups_merge_shared_proposals_and_score_rankings():
    groups = ev.build_groups(SONGS, 1, seed=3)
    g = groups[0]
    proposed = [m for c in g["candidates"] for m in c["methods"]]
    assert sorted(proposed) == sorted(ev.METHODS)
    # Rank the candidate proposed by "desc" first, the rest in order.
    first = next(i for i, c in enumerate(g["candidates"], 1) if "desc" in c["methods"])
    ranking = [first] + [i for i in range(1, len(g["candidates"]) + 1) if i != first]
    scores = ev.score(groups, {0: ranking})
    assert scores["desc"] == 1.0
    assert all(0 <= v <= 1 for v in scores.values())
    assert ev.score(groups, {0: [1, 1]}) == {}  # an invalid ranking is skipped


def test_judge_reads_the_rankings(tmp_path):
    groups = [{"anchor": "a", "candidates": [{"id": "d", "methods": ["desc"]}, {"id": "s", "methods": ["sound"]}]}]
    seen = []

    def runner(cmd, **kw):
        seen.append(kw["input"])
        out = {"structured_output": {"groups": [{"group": 0, "ranking": [2, 1]}]}}
        return subprocess.CompletedProcess(cmd, 0, stdout=json.dumps(out), stderr="")

    got = ev.judge(groups, SONGS, "claude", None, tmp_path, runner=runner)
    assert got == {0: [2, 1]}
    assert "Candidate 2" in seen[0] and "S line 1" in seen[0]


def test_html_page_lists_every_candidate(tmp_path):
    groups = ev.build_groups(SONGS, 2, seed=1)
    page = tmp_path / "rank.html"
    ev.write_html(groups, SONGS, page)
    text = page.read_text()
    assert text.count('type="number"') == sum(len(g["candidates"]) for g in groups)


def test_score_skips_methods_no_longer_compared():
    groups = [{"anchor": "a", "candidates": [{"id": "d", "methods": ["desc", "combined"]},
                                             {"id": "s", "methods": ["sound"]}]}]
    assert ev.score(groups, {0: [1, 2]}) == {"desc": 1.0, "sound": 0.0}
