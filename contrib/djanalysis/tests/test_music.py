import numpy as np

from djanalysis.music import bars_from_downbeats, camelot, phrase_boundaries, same_camelot_number, tempo_from_beats


def test_camelot_wheel():
    assert camelot(0, False) == "8B"   # C
    assert camelot(9, True) == "8A"    # Am
    assert camelot(7, False) == "9B"   # G
    assert camelot(11, False) == "1B"  # B
    assert camelot(8, True) == "1A"    # G#m
    assert camelot(5, False) == "7B"   # F
    assert camelot(2, True) == "7A"    # Dm
    assert same_camelot_number((0, False), (9, True))
    assert not same_camelot_number((0, False), (7, False))


def test_tempo_from_steady_and_wobbly_beats():
    beats = np.arange(0, 60, 0.5)  # 120 BPM
    bpm, cv = tempo_from_beats(beats)
    assert abs(bpm - 120) < 0.01 and cv < 1e-6
    rng = np.random.default_rng(1)
    wobbly = np.cumsum(0.5 + rng.normal(0, 0.05, 120))
    _, cv = tempo_from_beats(wobbly)
    assert cv > 0.05
    assert tempo_from_beats(np.array([0.0, 1.0]))[0] == 0


def test_bars_from_downbeats():
    bars = bars_from_downbeats(np.array([1.0, 3.0, 5.0]), duration=6.5)
    assert bars == [(1.0, 3.0), (3.0, 5.0), (5.0, 6.5)]


def test_phrase_boundaries_find_section_changes_on_the_grid():
    quiet, loud = [0.1, 0.1, 0.1], [1.0, 0.8, 0.5]
    feats = np.array([quiet] * 16 + [loud] * 32 + [quiet] * 16)
    feats += np.random.default_rng(0).normal(0, 0.01, feats.shape)
    b = phrase_boundaries(feats)
    assert b[0] == 0
    assert 16 in b and 48 in b
    assert all(x % 4 == 0 for x in b)


def test_fit_grid_handles_half_time_switches_and_drift():
    from djanalysis.music import fit_grid

    # 70 BPM, with a stretch the tracker hears in double time.
    p = 60 / 70
    beats = list(np.arange(0, 40) * p)
    beats += list(beats[-1] + np.arange(1, 41) * p / 2)
    beats += list(beats[-1] + np.arange(1, 41) * p)
    g = fit_grid(np.array(beats))
    assert abs(g["bpm"] - 70) < 0.05
    assert g["local_jitter"] < 0.002
    assert 0.2 < g["octave_switch_share"] < 0.5

    # A band speeding up from 120 to 126 BPM over the song: steady locally, drifting globally.
    periods = np.linspace(0.5, 0.5 * 120 / 126, 400)
    g = fit_grid(np.concatenate([[0], np.cumsum(periods)]))
    assert g["local_jitter"] < 0.005
    assert g["drift"] > g["local_jitter"] * 5


def test_fit_grid_is_exact_through_frame_rounded_beats_with_strays_and_an_off_beat_intro():
    from djanalysis.music import fit_grid

    # 139.97 BPM as beat_this writes it (20 ms frames), with a missed beat every 9, two strays, a double-time
    # stretch, and an intro tracked half a beat late. Cumulative counting gave 142.2 on songs like this.
    p = 60 / 139.97
    true = 0.31 + np.arange(500) * p
    beats = [t + (p / 2 if t < 11 else 0) for i, t in enumerate(true) if i % 9 != 4]
    beats += [20.11, 25.5] + list(true[300:340] + p / 2)
    beats = np.round(np.sort(beats) * 50) / 50
    g = fit_grid(beats)
    assert abs(g["bpm"] - 139.97) < 0.01
    assert abs((g["first_beat"] - 0.31 + p / 2) % p - p / 2) < 0.003
    assert 0.6 < g["on_grid"] < 0.95


def test_fit_grid_flags_free_time():
    from djanalysis.music import fit_grid, is_beatless_grid

    rng = np.random.default_rng(3)
    beats = np.cumsum(rng.uniform(0.3, 1.4, 120))
    g = fit_grid(beats)
    assert g["local_jitter"] > 0.03
    assert is_beatless_grid(beats, beats[::4], float(beats[-1]), g)


def test_fit_grid_does_not_mark_steady_electronic_track_with_breakdown_gaps_beatless():
    from djanalysis.music import fit_grid, is_beatless_grid

    # 120 BPM electronic track where beat_this occasionally inserts a 0.75-beat glitch or drops a beat
    # during breakdowns (as on Flume - Never Be Like You): majority_grid still fits cleanly.
    p = 0.5
    true = 0.06 + np.arange(320) * p
    beats = [t for i, t in enumerate(true) if i not in (30, 31, 95, 160, 161, 220)]
    beats += [true[30] + 0.37 * p, true[160] + 0.38 * p]
    beats = np.round(np.sort(beats) * 50) / 50
    downbeats = beats[::4]
    g = fit_grid(beats)
    assert g["local_jitter"] < 0.025
    assert g["on_grid"] > 0.9
    assert not is_beatless_grid(beats, downbeats, float(beats[-1]), g)

    # Swung club tracks with high on_grid (>0.85) tolerate 25..35 ms jitter; low on_grid stays beatless.
    assert not is_beatless_grid(
        beats, downbeats, float(beats[-1]),
        {"bpm": 140.0, "local_jitter": 0.031, "on_grid": 0.94, "octave_switch_share": 0.1},
    )
    assert is_beatless_grid(
        beats, downbeats, float(beats[-1]),
        {"bpm": 140.0, "local_jitter": 0.031, "on_grid": 0.55, "octave_switch_share": 0.1},
    )


def test_beats_per_bar_detects_waltz_and_four_four():
    from djanalysis.music import beats_per_bar, is_beatless_grid

    beats4 = np.arange(0, 32, 0.5)
    down4 = beats4[::4]
    assert beats_per_bar(beats4, down4) == 4

    # Splintered 1-beat/2-beat downbeats in a 4/4 track must not mislabel it 3/4.
    splintered = np.sort(np.concatenate([down4, beats4[1::8]]))
    assert beats_per_bar(beats4, splintered) == 4

    beats3 = np.arange(0, 24, 0.5)
    down3 = beats3[::3]
    assert beats_per_bar(beats3, down3) == 3

    # Hallucinated >210 BPM ambient grid with high octave hopping -> beatless.
    assert is_beatless_grid(
        beats4, down4, 32.0,
        {"bpm": 238.9, "local_jitter": 0.011, "on_grid": 0.83, "octave_switch_share": 0.36},
    )


def test_classify_sections_labels_intro_drop_breakdown_and_outro():
    from djanalysis.music import classify_sections

    # 64 bars: quiet intro (0-8), verse (8-24), breakdown (24-32), drop/chorus (32-48), outro (48-64).
    intro = [[-32, -26, -26, -24]] * 8
    verse = [[-16, -14, -16, -13]] * 16
    brk = [[-30, -16, -16, -18]] * 8
    drop = [[-10, -10, -12, -9]] * 16
    outro = [[-30, -24, -24, -22]] * 16
    energy = np.array(intro + verse + brk + drop + outro, dtype=float)
    phrases = [0, 8, 24, 32, 48]
    vocals = [0.05] * 8 + [0.4] * 16 + [0.2] * 8 + [0.7] * 16 + [0.05] * 16

    secs = classify_sections(energy, phrases, vocals)
    labels = [s["label"] for s in secs]
    assert labels[0] == "intro"
    assert labels[2] == "breakdown"
    assert labels[3] == "drop"
    assert labels[-1] == "outro"
