from pathlib import Path
from unittest.mock import patch

import numpy as np
import pytest

from djanalysis import harshness


def test_bundled_model_loads_valid_weights():
    m = harshness.load_model()
    assert m is not None
    assert m.weights.shape == (1280,)
    assert np.all(np.isfinite(m.weights))
    assert np.isfinite(m.bias)
    assert m.rms_min > 0
    assert m.min_active_frames >= 5


def test_score_frames_rms_gating_and_median():
    m = harshness.HarshnessModel(
        weights=np.array([10.0, 0.0], dtype=np.float32),
        bias=0.0,
        rms_min=0.025,
        min_active_frames=4,
    )
    # Mostly silent (instrumental) -> None even if embeddings look harsh
    silent_frames = np.full((10, 2), [1.0, 0.0], dtype=np.float32)
    silent_rms = np.array([0.001] * 7 + [0.05] * 3, dtype=np.float32)
    assert harshness.score_frames(m, silent_frames, silent_rms) is None

    # Active frames: 6 clean (-1.0) and 2 noisy outliers (+1.0) -> median is clean (~0.0)
    mixed_frames = np.array([[-1.0, 0.0]] * 6 + [[1.0, 0.0]] * 2, dtype=np.float32)
    active_rms = np.full(8, 0.1, dtype=np.float32)
    assert harshness.score_frames(m, mixed_frames, active_rms) == pytest.approx(0.0, abs=1e-3)

    # Active frames: 6 screamed (+1.0) and 2 clean (-1.0) -> median is screamed (~1.0)
    screamed_frames = np.array([[1.0, 0.0]] * 6 + [[-1.0, 0.0]] * 2, dtype=np.float32)
    assert harshness.score_frames(m, screamed_frames, active_rms) == pytest.approx(1.0, abs=1e-3)


def test_frame_rms_tracks_loud_and_quiet_sections():
    sr = harshness.EFFNET_SR
    quiet = np.zeros(sr * 5, dtype=np.float32)
    loud = np.full(sr * 5, 0.2, dtype=np.float32)
    audio = np.concatenate([quiet, loud])
    rms = harshness.frame_rms(audio, 9)
    assert rms.shape == (9,)
    assert rms[0] < 0.01
    assert rms[-1] == pytest.approx(0.2, abs=0.01)


def test_score_vocal_audio_handles_short_and_active_audio():
    m = harshness.HarshnessModel(
        weights=np.array([5.0, 0.0], dtype=np.float32),
        bias=0.0,
        rms_min=0.025,
        min_active_frames=3,
    )
    fake_effnet = lambda a: np.full((6, 2), [1.0, 0.0], dtype=np.float32)

    # Too short (< 2.048 s) -> None
    assert harshness.score_vocal_audio(fake_effnet, np.ones(1000, dtype=np.float32), sr=16000, model=m) is None

    # Active 10 s vocal clip -> high harshness
    loud = np.full(16000 * 10, 0.15, dtype=np.float32)
    assert harshness.score_vocal_audio(fake_effnet, loud, sr=16000, model=m) == pytest.approx(0.993, abs=0.005)


def test_score_stem_dir_trims_overlapping_outro(tmp_path: Path):
    m = harshness.HarshnessModel(
        weights=np.array([5.0, 0.0], dtype=np.float32),
        bias=0.0,
        rms_min=0.025,
        min_active_frames=4,
    )
    (tmp_path / "intro_vocals.flac").write_bytes(b"fake")
    (tmp_path / "outro_vocals.flac").write_bytes(b"fake")

    seen_lengths: list[int] = []

    def fake_decode(path: Path, sr: int = 16000) -> np.ndarray:
        return np.full(sr * 45, 0.1, dtype=np.float32)

    def fake_effnet(audio: np.ndarray) -> np.ndarray:
        seen_lengths.append(len(audio))
        n = max(1, len(audio) // 16384)
        return np.full((n, 2), [1.0, 0.0], dtype=np.float32)

    # Song is 60 s long: intro 0..45 s, outro 15..60 s -> 30 s overlap trimmed from outro (leaves 15 s)
    with patch("djanalysis.analyse.decode", side_effect=fake_decode):
        score = harshness.score_stem_dir(
            fake_effnet,
            tmp_path,
            stems_meta={"intro_end": 45.0, "outro_start": 15.0},
            model=m,
        )
    assert score == pytest.approx(0.993, abs=0.005)
    assert seen_lengths == [16000 * 45, 16000 * 15]
