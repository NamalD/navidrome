import numpy as np

from djanalysis.analyse import SR, band_energies, vocal_ratios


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
