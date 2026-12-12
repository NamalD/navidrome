"""Vocal harshness (delivery) classifier for the DJ mixer (0 = clean/rapped/laid-back, 1 = screamed).

Scores a song's isolated Demucs vocal stem using the same Essentia Discogs-EffNet model (`discogs-effnet-bs64-1.pb`)
already loaded by `analyse.py`. A tiny folded linear head (`vocal_harshness_model.json`, 1280 weights + bias) maps
active vocal frames (RMS-gated to ignore instrumental passages and bleed) to per-frame scream probabilities and takes
their median. Pure numpy at inference time — no extra runtime dependencies.

Trained on EMVD (Extreme Metal Vocal Dataset, ClearVoice vs. harsh techniques) plus Demucs vocal stems of non-screamed
library songs (including rap and grime MCs so energetic rapping is not confused with screaming).
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path

import numpy as np

MODEL_PATH = Path(__file__).with_name("vocal_harshness_model.json")
EFFNET_SR = 16000
EFFNET_PATCH_SAMPLES = 32768  # 128 mel frames * 256 hop = 2.048 s at 16 kHz
DEFAULT_RMS_MIN = 0.025
DEFAULT_MIN_ACTIVE_FRAMES = 8

# EMVD technique classes treated as harsh/screamed vocals (vs. ClearVoice = 0).
EMVD_HARSH_CLASSES = frozenset({
    "BlackShriek",
    "DeathGrowl",
    "DeepGutturals",
    "GrindInhale",
    "HardcoreScream",
    "PigSqueal",
    "TunnelThroat",
})


@dataclass(frozen=True)
class HarshnessModel:
    """Folded logistic regression model (StandardScaler absorbed into weights and bias)."""

    weights: np.ndarray  # float32, shape (1280,)
    bias: float
    rms_min: float = DEFAULT_RMS_MIN
    min_active_frames: int = DEFAULT_MIN_ACTIVE_FRAMES
    version: int = 1


_cached_model: HarshnessModel | None = None


def load_model(path: Path = MODEL_PATH) -> HarshnessModel | None:
    """Loads the bundled vocal harshness weights, or None when the file is absent."""
    global _cached_model
    if path == MODEL_PATH and _cached_model is not None:
        return _cached_model
    if not path.exists():
        return None
    raw = json.loads(path.read_text())
    weights = np.asarray(raw["weights"], dtype=np.float32)
    model = HarshnessModel(
        weights=weights,
        bias=float(raw["bias"]),
        rms_min=float(raw.get("rms_min", DEFAULT_RMS_MIN)),
        min_active_frames=int(raw.get("min_active_frames", DEFAULT_MIN_ACTIVE_FRAMES)),
        version=int(raw.get("version", 1)),
    )
    if path == MODEL_PATH:
        _cached_model = model
    return model


def frame_rms(audio_16k: np.ndarray, n_frames: int) -> np.ndarray:
    """Per-frame RMS aligned with Discogs-EffNet's overlapping 2.048 s patches."""
    if n_frames <= 0 or len(audio_16k) == 0:
        return np.zeros(0, dtype=np.float32)
    if n_frames == 1 or len(audio_16k) <= EFFNET_PATCH_SAMPLES:
        val = float(np.sqrt(np.mean(audio_16k.astype(np.float64) ** 2)))
        return np.full(n_frames, val, dtype=np.float32)
    hop = max(1, (len(audio_16k) - EFFNET_PATCH_SAMPLES) // (n_frames - 1))
    out = np.empty(n_frames, dtype=np.float32)
    for i in range(n_frames):
        s0 = i * hop
        seg = audio_16k[s0 : s0 + EFFNET_PATCH_SAMPLES]
        out[i] = float(np.sqrt(np.mean(seg.astype(np.float64) ** 2))) if len(seg) else 0.0
    return out


def score_frames(
    model: HarshnessModel,
    frames: np.ndarray,
    rms: np.ndarray | None = None,
) -> float | None:
    """Scores EffNet vocal frames (N, 1280) into a 0..1 vocal harshness, or None if too few active frames."""
    if frames.ndim != 2 or len(frames) == 0 or frames.shape[1] != len(model.weights):
        return None
    f32 = np.asarray(frames, dtype=np.float32)
    if rms is not None:
        if len(rms) != len(f32):
            return None
        active = np.asarray(rms, dtype=np.float32) >= model.rms_min
        if int(active.sum()) < model.min_active_frames:
            return None
        f32 = f32[active]
    elif len(f32) < model.min_active_frames:
        return None
    logits = f32 @ model.weights + model.bias
    probs = 1.0 / (1.0 + np.exp(-np.clip(logits, -60.0, 60.0)))
    score = float(np.clip(np.median(probs), 0.0, 1.0))
    return round(score, 3)


def _extract_chunk_frames(effnet: object, audio_16k: np.ndarray) -> tuple[np.ndarray, np.ndarray] | None:
    if len(audio_16k) < EFFNET_PATCH_SAMPLES:
        return None
    a = np.ascontiguousarray(audio_16k, dtype=np.float32)
    frames = np.asarray(effnet(a), dtype=np.float32)
    if frames.ndim != 2 or len(frames) == 0:
        return None
    return frames, frame_rms(a, len(frames))


def score_vocal_audio(
    effnet: object,
    vocal_audio: np.ndarray,
    sr: int = 44100,
    model: HarshnessModel | None = None,
) -> float | None:
    """Scores a mono vocal stem array (e.g. from Demucs) into 0..1 vocal harshness, or None for instrumentals."""
    m = model or load_model()
    if m is None or vocal_audio is None or len(vocal_audio) == 0:
        return None
    if sr != EFFNET_SR:
        import soxr

        audio_16k = soxr.resample(np.asarray(vocal_audio, dtype=np.float32), sr, EFFNET_SR)
    else:
        audio_16k = np.asarray(vocal_audio, dtype=np.float32)
    extracted = _extract_chunk_frames(effnet, audio_16k)
    if extracted is None:
        return None
    frames, rms = extracted
    return score_frames(m, frames, rms)


def score_stem_dir(
    effnet: object,
    stem_dir: Path,
    stems_meta: dict | None = None,
    model: HarshnessModel | None = None,
) -> float | None:
    """Scores cached `intro_vocals.flac` and `outro_vocals.flac` stems without re-running Demucs."""
    from .analyse import decode

    m = model or load_model()
    if m is None:
        return None
    intro_p = stem_dir / "intro_vocals.flac"
    outro_p = stem_dir / "outro_vocals.flac"
    chunks: list[np.ndarray] = []
    if intro_p.exists():
        chunks.append(decode(intro_p, EFFNET_SR))
    if outro_p.exists():
        outro = decode(outro_p, EFFNET_SR)
        if stems_meta and intro_p.exists():
            intro_end = float(stems_meta.get("intro_end") or 0.0)
            outro_start = float(stems_meta.get("outro_start") or 0.0)
            overlap = max(0.0, intro_end - outro_start)
            skip = int(round(overlap * EFFNET_SR))
            if skip > 0:
                outro = outro[skip:]
        if len(outro) >= EFFNET_PATCH_SAMPLES:
            chunks.append(outro)
    if not chunks:
        return None

    frame_parts: list[np.ndarray] = []
    rms_parts: list[np.ndarray] = []
    for ch in chunks:
        extracted = _extract_chunk_frames(effnet, ch)
        if extracted is not None:
            f, r = extracted
            frame_parts.append(f)
            rms_parts.append(r)
    if not frame_parts:
        return None
    return score_frames(m, np.vstack(frame_parts), np.concatenate(rms_parts))


def train_model(
    emvd_feats: Path,
    vocals_dir: Path,
    cache_dir: Path,
    neg_artists: set[str],
    out_path: Path = MODEL_PATH,
    c: float = 0.005,
    rms_min: float = DEFAULT_RMS_MIN,
    min_active_frames: int = DEFAULT_MIN_ACTIVE_FRAMES,
) -> HarshnessModel:
    """Trains the folded logistic regression model on EMVD + non-screamed library vocal stems and saves JSON."""
    from sklearn.linear_model import LogisticRegression
    from sklearn.preprocessing import StandardScaler

    emvd = np.load(emvd_feats, allow_pickle=True)
    emb_e = emvd["emb"].astype(np.float32)
    cls_e = emvd["meta"][:, 2]
    keep_e = (cls_e == "ClearVoice") | np.isin(cls_e, list(EMVD_HARSH_CLASSES))
    x_emvd = emb_e[keep_e]
    y_emvd = np.isin(cls_e[keep_e], list(EMVD_HARSH_CLASSES)).astype(np.int64)

    neg_frames: list[np.ndarray] = []
    for vp in sorted(vocals_dir.glob("*.npz")):
        cp = cache_dir / f"{vp.stem}.json"
        if not cp.exists():
            continue
        art = (json.loads(cp.read_text()).get("source") or {}).get("artist", "")
        a_main = art.split("•")[0].strip()
        if a_main not in neg_artists:
            continue
        v = np.load(vp)
        ve = v["emb"].astype(np.float32)
        vh = np.nan_to_num(v["hand"].astype(np.float32))
        act = vh[:, 3] >= rms_min
        if int(act.sum()) >= min_active_frames:
            neg_frames.append(ve[act])

    if not neg_frames:
        raise ValueError("no negative library vocal frames matched neg_artists")

    x_neg = np.vstack(neg_frames)
    x_all = np.vstack([x_emvd, x_neg])
    y_all = np.concatenate([y_emvd, np.zeros(len(x_neg), dtype=np.int64)])

    scaler = StandardScaler().fit(x_all)
    clf = LogisticRegression(C=c, max_iter=500, tol=1e-4).fit(scaler.transform(x_all), y_all)

    coef = clf.coef_[0].astype(np.float64)
    scale = np.where(scaler.scale_ == 0, 1.0, scaler.scale_).astype(np.float64)
    mean = scaler.mean_.astype(np.float64)
    w_eff = coef / scale
    b_eff = float(clf.intercept_[0] - np.dot(w_eff, mean))

    payload = {
        "version": 1,
        "rms_min": rms_min,
        "min_active_frames": min_active_frames,
        "bias": round(b_eff, 6),
        "weights": [round(float(x), 6) for x in w_eff],
    }
    out_path.write_text(json.dumps(payload, separators=(",", ":")) + "\n")
    global _cached_model
    if out_path == MODEL_PATH:
        _cached_model = None
    return load_model(out_path)  # type: ignore[return-value]
