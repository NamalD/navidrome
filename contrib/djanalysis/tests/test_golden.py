from djanalysis.golden import (
    feedback_to_case,
    format_golden_report,
    merge_golden_cases,
    override_to_case,
)


def test_feedback_to_case_derives_sensible_assertions():
    bad_cut = feedback_to_case({
        "id": "fb-1",
        "target": "transition",
        "rating": -1,
        "fromId": "a",
        "toId": "b",
        "tags": ["too abrupt"],
        "comment": "abrupt cut",
        "context": {
            "from": {"label": "Artist A - Song A"},
            "to": {"label": "Artist B - Song B"},
            "client": {"plan": {"transition": {"type": "cut", "bars": 0}}},
        },
    })
    assert bad_cut["kind"] == "transition"
    assert bad_cut["expect"] == "bad"
    assert bad_cut["forbidTypes"] == ["cut"]

    bad_vocal = feedback_to_case({
        "id": "fb-2",
        "target": "transition",
        "rating": -1,
        "fromId": "a",
        "toId": "c",
        "tags": ["vocals overlapped"],
        "context": {
            "client": {"plan": {"transition": {"type": "blend", "bars": 16}}},
        },
    })
    assert bad_vocal["maxBars"] == 8

    bad_song = feedback_to_case({
        "id": "fb-3",
        "target": "song",
        "rating": -1,
        "fromId": "a",
        "toId": "d",
        "tags": ["wrong vibe"],
    })
    assert bad_song["minRank"] == 5

    good_song = feedback_to_case({
        "id": "fb-4",
        "target": "song",
        "rating": 1,
        "fromId": "a",
        "toId": "e",
    })
    assert good_song["maxRankPct"] == 0.25


def test_merge_golden_cases_deduplicates_and_preserves_custom_edits():
    existing = [{
        "id": "fb-1",
        "kind": "song",
        "expect": "bad",
        "fromId": "a",
        "toId": "b",
        "minRank": 12,  # custom stricter threshold
    }]
    feedback = [
        {"id": "fb-1", "target": "song", "rating": -1, "fromId": "a", "toId": "b"},
        {"id": "fb-2", "target": "song", "rating": 1, "fromId": "a", "toId": "c"},
    ]
    logs = [
        {
            "kind": "queue_override",
            "fromId": "a",
            "toId": "x",
            "replacedById": "y",
            "from": "A",
            "to": "X",
            "replacedBy": "Y",
        },
    ]
    merged, added = merge_golden_cases(existing, feedback, logs)
    assert added == 2
    assert len(merged) == 3
    # Hand-edited threshold on existing case is preserved.
    assert merged[0]["minRank"] == 12
    assert override_to_case(logs[0])["preferOverId"] == "y"


def test_format_golden_report_lists_pass_and_fail_clearly():
    text = format_golden_report([
        {
            "id": "1",
            "kind": "song",
            "expect": "bad",
            "pair": "A -> B",
            "passed": True,
            "rank": 42,
            "candidates": 900,
            "score": 0.61,
        },
        {
            "id": "2",
            "kind": "transition",
            "expect": "bad",
            "pair": "C -> D",
            "passed": False,
            "transition": {"type": "cut", "bars": 0},
            "outFrac": 0.63,
            "reason": 'planned forbidden type "cut"',
        },
    ])
    assert "1/2 passed, 1 failed" in text
    assert "[PASS]" in text
    assert "[FAIL]" in text
    assert 'planned forbidden type "cut"' in text
