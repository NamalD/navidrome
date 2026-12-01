import numpy as np

from djanalysis.analyse import (
    SCHEMA_VERSION,
    SR,
    band_energies,
    mood_from_frames,
    upgrade_to_v2,
    vocal_cadence,
    vocal_ratios,
)


def test_band_energies_are_finite_for_short_and_silent_bars():
    audio = np.concatenate([np.zeros(SR), np.sin(np.arange(SR) * 2 * np.pi * 60 / SR)]).astype(np.float32)
    bars = [(0.0, 1.0), (1.0, 2.0), (1.0, 1.0 + 300 / SR), (1.5, 1.5)]
    e = band_energies(audio, bars)
    assert np.isfinite(e).all()
    assert e[1, 0] > e[1, 2] + 20  # a 60 Hz tone is low band


def test_vocal_ratios_distinguish_vocal_band_from_sub_bass_and_use_stem_when_given():
    t = np.arange(SR) / SR
    sub = np.sin(2 * np.pi * 60 * t).astype(np.float32)
    mid_tone = np.sin(2 * np.pi * 880 * t).astype(np.float32)
    audio = np.concatenate([sub, mid_tone])
    bars = [(0.0, 1.0), (1.0, 2.0)]

    # Spectral fallback scores 880 Hz tonal signal much higher than 60 Hz sub-bass.
    ratios = vocal_ratios(audio, bars)
    assert ratios[1] > ratios[0] + 0.5

    # Stem mode uses exact vocal RMS / full RMS.
    vocal_stem = np.concatenate([np.zeros(SR, dtype=np.float32), mid_tone * 0.5])
    stem_ratios = vocal_ratios(audio, bars, vocal_audio=vocal_stem)
    assert stem_ratios[0] < 0.01
    assert abs(stem_ratios[1] - 0.5) < 0.05


def test_upgrade_to_v2_preserves_v1_fields_and_adds_meter_vocals_sections():
    v1 = {
        "schema": 1,
        "duration": 8.0,
        "bpm": 120.0,
        "beatless": False,
        "beats": [i * 0.5 for i in range(16)],
        "downbeats": [0.0, 2.0, 4.0, 6.0],
        "key": {"name": "C", "camelot": "8B", "pitch_class": 0, "minor": False, "confidence": "high"},
        "bar_energy_db": [[-28, -24, -24, -22], [-14, -12, -14, -10], [-14, -12, -14, -10], [-28, -24, -24, -22]],
        "phrases": [0, 1, 3],
        "embedding": [0.1, 0.2],
    }
    t = np.arange(int(8 * SR)) / SR
    audio = np.sin(2 * np.pi * 880 * t).astype(np.float32)
    v2 = upgrade_to_v2(v1, audio)
    assert v2["schema"] == SCHEMA_VERSION
    assert v2["beats_per_bar"] == 4
    assert len(v2["bar_vocal_ratio"]) == 4
    assert len(v2["sections"]) >= 2
    assert v2["embedding"] == [0.1, 0.2]


def test_mood_from_frames_averages_positive_class_probabilities():
    frames = np.ones((4, 1280), dtype=np.float32)
    heads = {
        "sad": (lambda x: np.tile([0.2, 0.8], (len(x), 1)), 1),
        "happy": (lambda x: np.tile([0.15, 0.85], (len(x), 1)), 0),
    }
    mood = mood_from_frames(frames, heads)
    assert mood == {"sad": 0.8, "happy": 0.15}
    assert mood_from_frames(frames, {}) is None


def test_vocal_cadence_captures_straight_vs_triplet_flow_and_skips_instrumentals():
    # 8 bars at 120 BPM (2.0 s per bar = 16 s total).
    dur = 16.0
    n = int(dur * SR)
    bars = [(i * 2.0, (i + 1) * 2.0) for i in range(8)]
    vocals = [0.75] * 8

    def synth_flow(subdivs_per_bar: int, phase_offset: float = 0.0) -> np.ndarray:
        sig = np.zeros(n, dtype=np.float32)
        pulse_len = int(0.05 * SR)
        tt = np.arange(pulse_len) / SR
        burst = (np.sin(2 * np.pi * 720 * tt) * np.exp(-tt / 0.015)).astype(np.float32)
        for bar_i in range(8):
            for s in range(subdivs_per_bar):
                t0 = bar_i * 2.0 + ((s + phase_offset) / subdivs_per_bar) * 2.0
                idx = int(t0 * SR)
                if idx + pulse_len <= n:
                    sig[idx : idx + pulse_len] += burst
        return sig

    # Straight 8th-note vocal cadence (8 syllables/bar = 2 syl/beat) vs triplet cadence (12 syllables/bar = 3 syl/beat).
    straight_audio = synth_flow(8)
    triplet_audio = synth_flow(12)
    onbeat_quarter = synth_flow(4, phase_offset=0.0)
    offbeat_quarter = synth_flow(4, phase_offset=0.5)

    c_straight = vocal_cadence(straight_audio, bars, vocals, bpb=4, vocal_audio=straight_audio)
    c_triplet = vocal_cadence(triplet_audio, bars, vocals, bpb=4, vocal_audio=triplet_audio)
    c_on = vocal_cadence(onbeat_quarter, bars, vocals, bpb=4, vocal_audio=onbeat_quarter)
    c_off = vocal_cadence(offbeat_quarter, bars, vocals, bpb=4, vocal_audio=offbeat_quarter)

    assert c_straight is not None and c_triplet is not None and c_on is not None and c_off is not None
    assert len(c_straight["full_grid"]) == 16
    assert c_straight["source"] == "stem"
    assert c_straight["syllables_per_beat"] < c_triplet["syllables_per_beat"]
    assert c_triplet["triplet_share"] > c_straight["triplet_share"] + 0.3

    # On-beat cadence aligns closely with itself and much less with an off-beat shifted cadence.
    same_cos = float(np.dot(c_on["full_grid"], c_on["outro_grid"]))
    shifted_cos = float(np.dot(c_on["full_grid"], c_off["full_grid"]))
    assert same_cos > 0.9
    assert shifted_cos < 0.35

    # Purely instrumental tracks return None.
    assert vocal_cadence(straight_audio, bars, [0.05] * 8, bpb=4) is None
