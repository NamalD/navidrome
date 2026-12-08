from djanalysis.metrics import (
    bernoulli_cusum,
    ewma_series,
    format_markdown,
    summarise_metrics,
    wilson_interval,
)


def test_wilson_interval_bounds_and_coverage():
    assert wilson_interval(0, 0) == (0.0, 0.0)
    lo, hi = wilson_interval(16, 20)
    assert 0.58 <= lo <= 0.59
    assert 0.91 <= hi <= 0.93
    # Extreme 0/n and n/n stay strictly inside [0, 1].
    lo0, hi0 = wilson_interval(0, 10)
    assert lo0 == 0.0 and 0.25 < hi0 < 0.35
    lo1, hi1 = wilson_interval(10, 10)
    assert 0.65 < lo1 < 0.75 and abs(hi1 - 1.0) < 1e-12


def test_ewma_and_bernoulli_cusum_detect_sustained_regression():
    ew = ewma_series([0.0, 0.0, 1.0, 1.0], lam=0.5, initial=0.0)
    assert ew == [0.0, 0.0, 0.5, 0.75]

    # Stable low failure rate stays below CUSUM alert threshold.
    _, alerts_ok = bernoulli_cusum([0, 0, 1, 0, 0, 0, 1, 0, 0, 0], p0=0.20, p1=0.50, h=3.5)
    assert alerts_ok == []

    # Sustained burst of failures crosses the CUSUM control limit.
    _, alerts_bad = bernoulli_cusum([0, 0, 1, 1, 1, 1, 1, 1], p0=0.20, p1=0.50, h=3.5)
    assert len(alerts_bad) >= 1


def test_summarise_metrics_groups_by_version_and_excludes_afk_completions():
    feedback = [
        {
            "createdAt": "2026-12-04T10:00:00Z",
            "appVersion": "0.64.2 (aaa1111)",
            "target": "song",
            "rating": 1,
            "tags": ["great pick"],
            "comment": "",
            "context": {"from": {"label": "A"}, "to": {"label": "B"}},
        },
        {
            "createdAt": "2026-12-04T10:05:00Z",
            "appVersion": "0.64.2 (aaa1111)",
            "target": "transition",
            "rating": -1,
            "tags": ["too abrupt"],
            "comment": "cut into vocals",
            "context": {
                "from": {"label": "A"},
                "to": {"label": "B"},
                "client": {"plan": {"transition": {"type": "cut"}}, "mix": {"actualType": "cut"}},
            },
        },
        {
            "createdAt": "2026-12-05T10:00:00Z",
            "appVersion": "0.64.2 (bbb2222)",
            "target": "transition",
            "rating": 1,
            "tags": ["seamless"],
            "comment": "",
            "context": {
                "from": {"label": "C"},
                "to": {"label": "D"},
                "client": {"plan": {"transition": {"type": "reverb"}}, "mix": {"actualType": "reverb"}},
            },
        },
    ]
    logs = [
        {
            "ts": "2026-12-05T10:01:00Z",
            "appVersion": "0.64.2 (bbb2222)",
            "kind": "mix_start",
            "plannedType": "blend",
            "actualType": "blend",
        },
        {
            "ts": "2026-12-05T10:02:00Z",
            "appVersion": "0.64.2 (bbb2222)",
            "kind": "mix_fallback",
            "plannedType": "blend",
            "actualType": "reverb",
        },
        {
            "ts": "2026-12-05T10:03:00Z",
            "appVersion": "0.64.2 (bbb2222)",
            "kind": "play_outcome",
            "outcome": "early_skip",
            "autoAdded": True,
            "activeSession": True,
        },
        {
            "ts": "2026-12-05T10:04:00Z",
            "appVersion": "0.64.2 (bbb2222)",
            "kind": "play_outcome",
            "outcome": "completed",
            "autoAdded": True,
            "activeSession": True,
        },
        # AFK completion must not inflate active completion denominator.
        {
            "ts": "2026-12-05T12:00:00Z",
            "appVersion": "0.64.2 (bbb2222)",
            "kind": "play_outcome",
            "outcome": "completed",
            "autoAdded": True,
            "activeSession": False,
        },
        {
            "ts": "2026-12-05T10:05:00Z",
            "appVersion": "0.64.2 (bbb2222)",
            "kind": "queue_override",
            "fromId": "c",
            "from": "C",
            "toId": "x",
            "to": "X",
            "replacedById": "y",
            "replacedBy": "Y",
            "reason": "replaced",
        },
    ]

    summary = summarise_metrics(feedback, logs)
    assert [v["version"] for v in summary["versions"]] == [
        "0.64.2 (aaa1111)",
        "0.64.2 (bbb2222)",
    ]

    v1 = summary["versions"][0]
    assert v1["explicit"]["song"]["positive"] == 1
    assert v1["explicit"]["transition"]["positive"] == 0
    assert v1["explicit"]["tagsDown"] == {"too abrupt": 1}

    v2 = summary["versions"][1]
    assert v2["explicit"]["transition"]["positive"] == 1
    # Active passive events: early_skip (1) + queue_override (1) rejected out of 3 total (excl. AFK).
    assert v2["passive"]["earlyRejection"]["positive"] == 2
    assert v2["passive"]["earlyRejection"]["total"] == 3
    assert v2["passive"]["afkCompleted"] == 1
    assert v2["passive"]["fallback"]["positive"] == 1
    assert v2["passive"]["fallback"]["total"] == 2

    assert len(summary["commentedFailures"]) == 1
    assert summary["overridePairs"][0]["preferred"] == "Y"
    assert summary["overridePairs"][0]["rejected"] == "X"

    md = format_markdown(summary)
    assert "0.64.2 (aaa1111)" in md
    assert "0.64.2 (bbb2222)" in md
    assert "too abrupt: 1" in md
    assert "preferred `Y` over `X`" in md


def test_pull_telemetry_and_metrics_cli(tmp_path, monkeypatch, capsys):
    import argparse
    import json

    from djanalysis import __main__ as cli

    class FakeUploader:
        def feedback(self) -> bytes:
            return (
                json.dumps({
                    "createdAt": "2026-12-08T10:00:00Z",
                    "appVersion": "0.64.2 (ccc3333)",
                    "target": "song",
                    "rating": 1,
                    "tags": ["great pick"],
                    "comment": "",
                    "context": {"from": {"label": "A"}, "to": {"label": "B"}},
                })
                + "\n"
            ).encode()

        def logs(self) -> bytes:
            return (
                json.dumps({
                    "ts": "2026-12-08T10:01:00Z",
                    "appVersion": "0.64.2 (ccc3333)",
                    "kind": "play_outcome",
                    "outcome": "completed",
                    "autoAdded": True,
                    "activeSession": True,
                })
                + "\n"
            ).encode()

    monkeypatch.setattr(cli, "HOME", tmp_path)
    monkeypatch.setattr(cli, "FEEDBACK_FILE", tmp_path / "dj-feedback.jsonl")
    monkeypatch.setattr(cli, "MIX_LOG_FILE", tmp_path / "dj-mix-log.jsonl")
    monkeypatch.setattr(cli.Uploader, "from_settings", classmethod(lambda cls: FakeUploader()))

    fb_path, log_path, fb_n, log_n = cli.pull_telemetry(out_dir=tmp_path)
    assert fb_path == tmp_path / "dj-feedback.jsonl"
    assert log_path == tmp_path / "dj-mix-log.jsonl"
    assert fb_n == 1
    assert log_n == 1

    rc = cli.metrics_cmd(
        argparse.Namespace(pull=True, feedback=[], logs=[], out="", json=True)
    )
    assert rc == 0
    captured = capsys.readouterr()
    data = json.loads(captured.out)
    assert data["totals"]["explicitRatings"] == 1
    assert data["totals"]["passiveActiveEvents"] == 1
    assert data["versions"][0]["version"] == "0.64.2 (ccc3333)"
