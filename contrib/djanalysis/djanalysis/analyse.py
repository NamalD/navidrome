"""Analyses one audio file for the DJ mixer.

Beats and downbeats come from beat_this (GPU), key from Essentia's KeyExtractor and libkeyfinder (agreement is the
confidence), loudness from pyloudnorm (EBU R128), per-bar band energy, vocal prominence, meter and named sections
from the downbeats, and a sound-similarity embedding from Essentia's Discogs-EffNet model (CPU).

Optional Phase 3 support (`stems_dir`) extracts lossless 16-bit FLAC intro/outro stem clips (vocals,
accompaniment, and drums) via 4-stem `htdemucs`.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from . import harshness, music

SCHEMA_VERSION = 2
STEM_SCHEMA_VERSION = 3
SR = 44100
HOME = Path(os.environ.get("DJANALYSIS_HOME", Path.home() / "hdd" / "djanalysis"))
KEYFINDER = HOME / "keyfinder-pcm"
MODELS_DIR = HOME / "models"
EFFNET = MODELS_DIR / "discogs-effnet-bs64-1.pb"
# Essentia's Discogs style head: 400 Discogs "Genre---Style" labels from the same embeddings. Only for explaining
# picks ("both IDM, Glitch"); the planner does not score it. A song keeps its STYLE_TOP likeliest styles at or above
# STYLE_MIN.
STYLE_HEAD = MODELS_DIR / "genre_discogs400-discogs-effnet-1.pb"
STYLE_LABELS = MODELS_DIR / "genre_discogs400-discogs-effnet-1.json"
STYLE_TOP = 6
STYLE_MIN = 0.05
# Essentia Discogs-EffNet classification heads: (output_field, model_slug, positive_class_index).
# Class indices match each model's published schema JSON on essentia.upf.edu/models/classification-heads/.
MOOD_HEADS = [
    ("sad", "mood_sad", 1),           # ['non_sad', 'sad']
    ("happy", "mood_happy", 0),       # ['happy', 'non_happy']
    ("relaxed", "mood_relaxed", 1),   # ['non_relaxed', 'relaxed']
    ("aggressive", "mood_aggressive", 0),  # ['aggressive', 'not_aggressive']
    ("party", "mood_party", 1),       # ['non_party', 'party']
    ("danceable", "danceability", 0), # ['danceable', 'not_danceable']
]
BANDS = [(20, 150), (150, 2500), (2500, 16000)]  # low, mid, high
STEM_WINDOW_SECONDS = 45.0
STEM_PARTS = (
    "intro_vocals",
    "intro_inst",
    "intro_drums",
    "outro_vocals",
    "outro_inst",
    "outro_drums",
)


def decode(path: Path, sr: int = SR) -> np.ndarray:
    """Decodes any format ffmpeg reads into mono float32 at sr."""
    out = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", str(path), "-ac", "1", "-ar", str(sr), "-f", "f32le", "-"],
        check=True, capture_output=True,
    ).stdout
    return np.frombuffer(out, dtype=np.float32).copy()


@dataclass
class Models:
    """Loaded once and reused across tracks."""

    beats: object
    effnet: object
    mood_heads: dict[str, tuple[object, int]]
    style_head: tuple[object, list[str]] | None = None

    @classmethod
    def load_style_head(cls) -> tuple[object, list[str]] | None:
        """The Discogs style head and its labels, or None when `make setup` has not downloaded them."""
        import essentia.standard as es

        if not (STYLE_HEAD.exists() and STYLE_LABELS.exists()):
            return None
        head = es.TensorflowPredict2D(
            graphFilename=str(STYLE_HEAD), input="serving_default_model_Placeholder", output="PartitionedCall:0"
        )
        return head, json.loads(STYLE_LABELS.read_text())["classes"]

    @classmethod
    def load_effnet_and_moods(cls) -> tuple[object, dict[str, tuple[object, int]]]:
        import essentia
        import essentia.standard as es

        # Essentia warns hundreds of times a song ("No network created..."), which would flood the journal.
        essentia.log.warningActive = False
        essentia.log.infoActive = False

        effnet = es.TensorflowPredictEffnetDiscogs(graphFilename=str(EFFNET), output="PartitionedCall:1")
        heads: dict[str, tuple[object, int]] = {}
        for field, slug, pos_idx in MOOD_HEADS:
            pb = MODELS_DIR / f"{slug}-discogs-effnet-1.pb"
            if pb.exists():
                head = es.TensorflowPredict2D(
                    graphFilename=str(pb),
                    input="model/Placeholder",
                    output="model/Softmax",
                )
                heads[field] = (head, pos_idx)
        return effnet, heads

    @classmethod
    def load(cls, device: str = "cuda") -> "Models":
        from beat_this.inference import Audio2Beats

        effnet, heads = cls.load_effnet_and_moods()
        return cls(
            beats=Audio2Beats(checkpoint_path="final0", device=device, dbn=False),
            effnet=effnet,
            mood_heads=heads,
            style_head=cls.load_style_head(),
        )


def essentia_key(audio: np.ndarray) -> dict:
    import essentia.standard as es

    key, scale, strength = es.KeyExtractor(profileType="edma", sampleRate=SR)(audio)
    return {"pitch_class": music.PITCH_CLASSES[key], "minor": scale == "minor", "strength": float(strength)}


def keyfinder_key(audio: np.ndarray) -> dict | None:
    out = subprocess.run([str(KEYFINDER), str(SR)], input=audio.astype("<f4").tobytes(), check=True,
                         capture_output=True).stdout.decode().split()
    if out == ["silence"]:
        return None
    return {"pitch_class": int(out[0]), "minor": out[1] == "minor"}


def choose_key(ess: dict, kf: dict | None) -> dict:
    """Essentia's EDM profile is the answer; libkeyfinder only sets the confidence: "high" when both agree,
    "medium" when they are relative major and minor (same Camelot number, so they mix the same), else "low"."""
    a = (ess["pitch_class"], ess["minor"])
    if kf is not None and (kf["pitch_class"], kf["minor"]) == a:
        confidence = "high"
    elif kf is not None and music.same_camelot_number(a, (kf["pitch_class"], kf["minor"])):
        confidence = "medium"
    else:
        confidence = "low"
    return {
        "name": music.key_name(*a),
        "camelot": music.camelot(*a),
        "pitch_class": a[0],
        "minor": a[1],
        "confidence": confidence,
        "essentia": {**ess, "name": music.key_name(ess["pitch_class"], ess["minor"])},
        "keyfinder": None if kf is None else {**kf, "name": music.key_name(kf["pitch_class"], kf["minor"])},
    }


def band_energies(audio: np.ndarray, bars: list[tuple[float, float]]) -> np.ndarray:
    """RMS energy in dB per bar for each of BANDS, shape (bars, len(BANDS) + 1); the last column is the full band."""
    out = np.zeros((len(bars), len(BANDS) + 1))
    for i, (a, b) in enumerate(bars):
        seg = audio[int(a * SR):int(b * SR)]
        if len(seg) < 256:
            out[i] = -120
            continue
        spec = np.abs(np.fft.rfft(seg * np.hanning(len(seg)))) ** 2
        freqs = np.fft.rfftfreq(len(seg), 1 / SR)
        for j, (lo, hi) in enumerate(BANDS):
            band = spec[(freqs >= lo) & (freqs < hi)]
            # A bar too short to resolve the band has no bins in it.
            out[i, j] = 10 * np.log10(band.mean() + 1e-12) if len(band) else -120
        out[i, -1] = 10 * np.log10(np.mean(seg ** 2) + 1e-12)
    return out


def vocal_ratios(
    audio: np.ndarray,
    bars: list[tuple[float, float]],
    vocal_audio: np.ndarray | None = None,
) -> list[float]:
    """Per-bar 0..1 vocal prominence.

    Uses exact Demucs vocal-stem RMS ratio when `vocal_audio` is provided; otherwise falls back to a fast
    spectral vocal-band (300-3400 Hz) tonal-energy estimator with zero extra dependencies.
    """
    if not bars:
        return []
    out: list[float] = []
    for a, b in bars:
        i0, i1 = int(a * SR), int(b * SR)
        seg = audio[i0:i1]
        if len(seg) < 256:
            out.append(0.0)
            continue
        full_rms = float(np.sqrt(np.mean(seg ** 2) + 1e-12))
        if full_rms < 1e-4:
            out.append(0.0)
            continue
        if vocal_audio is not None and i1 <= len(vocal_audio):
            vseg = vocal_audio[i0:i1]
            v_rms = float(np.sqrt(np.mean(vseg ** 2) + 1e-12))
            ratio = min(1.0, max(0.0, v_rms / (full_rms + 1e-9)))
            out.append(round(ratio, 3))
            continue

        # Spectral vocal-band (300-3400 Hz) prominence weighted by tonality (1 - spectral flatness),
        # which separates pitched singing/melody from broadband percussion or noise.
        spec = np.abs(np.fft.rfft(seg * np.hanning(len(seg)))) ** 2 + 1e-15
        freqs = np.fft.rfftfreq(len(seg), 1 / SR)
        vband = spec[(freqs >= 300) & (freqs <= 3400)]
        total = float(np.sum(spec))
        if len(vband) == 0 or total <= 0:
            out.append(0.0)
            continue
        band_share = float(np.sum(vband)) / total
        geom = float(np.exp(np.mean(np.log(vband))))
        arith = float(np.mean(vband))
        flatness = min(1.0, max(0.0, geom / (arith + 1e-15)))
        tonality = 1.0 - flatness
        score = min(1.0, max(0.0, band_share * tonality * 1.4))
        out.append(round(score, 3))
    return out


def vocal_cadence(
    audio: np.ndarray | None,
    bars: list[tuple[float, float]],
    vocals: list[float],
    bpb: int = 4,
    vocal_audio: np.ndarray | None = None,
    sr: int = SR,
) -> dict | None:
    """Computes rhythmic vocal flow/cadence fingerprints folded onto the bar subdivision grid.

    Uses the isolated Demucs vocal stem when available, or tonality-weighted vocal-formant (280-3600 Hz)
    spectral flux on the full mix otherwise. Returns normalized 16th-note (or bpb*4) onset histograms for
    intro, outro, and full vocal-active bars, plus syllable onset rate (per beat) and triplet feel share.
    """
    if not bars or not vocals:
        return None
    active = [i for i, (a, b) in enumerate(bars) if i < len(vocals) and vocals[i] >= 0.22 and (b - a) >= 0.4]
    if len(active) < 2:
        return None

    use_stem = vocal_audio is not None and len(vocal_audio) >= 2048
    src = vocal_audio if use_stem else audio
    if src is None or len(src) < 2048:
        return None

    win = 1024
    hop = max(1, int(round(sr * 0.010)))  # 10 ms frame step
    n_frames = 1 + (len(src) - win) // hop
    if n_frames < 8:
        return None

    freqs = np.fft.rfftfreq(win, 1.0 / sr)
    mask = (freqs >= 280.0) & (freqs <= 3600.0)
    if not np.any(mask):
        return None
    hann = np.hanning(win).astype(np.float32)

    # Chunked STFT keeps memory small even on 10-minute tracks.
    frames_view = np.lib.stride_tricks.sliding_window_view(src, win)[::hop]
    flux = np.zeros(n_frames, dtype=np.float64)
    prev_log: np.ndarray | None = None
    chunk = 4096
    for i0 in range(0, n_frames, chunk):
        i1 = min(n_frames, i0 + chunk)
        blk = frames_view[i0:i1].astype(np.float32, copy=False) * hann
        spec = np.abs(np.fft.rfft(blk, axis=1))[:, mask]
        log_s = np.log1p(10.0 * spec)
        if prev_log is None:
            diff = np.zeros_like(log_s)
            if len(log_s) > 1:
                diff[1:] = np.maximum(0.0, log_s[1:] - log_s[:-1])
        else:
            prev_cat = np.vstack([prev_log[None, :], log_s[:-1]])
            diff = np.maximum(0.0, log_s - prev_cat)
        prev_log = log_s[-1]
        raw_flux = diff.mean(axis=1)
        if not use_stem:
            # Weight by vocal-band tonality (1 - spectral flatness) to suppress broadband drum transients.
            pwr = (spec ** 2) + 1e-12
            geom = np.exp(np.mean(np.log(pwr), axis=1))
            arith = np.mean(pwr, axis=1)
            tonality = np.clip(1.0 - geom / (arith + 1e-12), 0.0, 1.0)
            raw_flux = raw_flux * (0.25 + 0.75 * tonality)
        flux[i0:i1] = raw_flux

    # Subtract local 150 ms moving average so steady sustained notes don't create false syllable onsets.
    k = 15
    kernel = np.ones(k, dtype=np.float64) / k
    baseline = np.convolve(flux, kernel, mode="same")
    onset = np.maximum(0.0, flux - baseline)
    frame_t = (np.arange(n_frames, dtype=np.float64) * hop + win * 0.5) / sr

    bpb_clean = max(2, min(12, int(bpb or 4)))
    n_straight = max(8, bpb_clean * 4)  # 16th-note grid (16 bins for 4/4)

    def fold(bar_indices: list[int], n_bins: int) -> np.ndarray:
        hist = np.zeros(n_bins, dtype=np.float64)
        for idx in bar_indices:
            t0, t1 = bars[idx]
            dur = t1 - t0
            if dur <= 0:
                continue
            f0 = int(np.searchsorted(frame_t, t0, side="left"))
            f1 = int(np.searchsorted(frame_t, t1, side="left"))
            if f1 <= f0:
                continue
            phase = (frame_t[f0:f1] - t0) / dur
            bins = np.clip((phase * n_bins).astype(np.int64), 0, n_bins - 1)
            np.add.at(hist, bins, onset[f0:f1])
        return hist

    def norm_vec(v: np.ndarray) -> list[float]:
        n = float(np.linalg.norm(v))
        if n <= 1e-9:
            return []
        return [round(float(x / n), 4) for x in v]

    n_bars = len(bars)
    intro_bars = [i for i in active if i < max(16, int(0.35 * n_bars))]
    if not intro_bars:
        intro_bars = active[: min(12, len(active))]
    outro_bars = [i for i in active if i >= min(n_bars - 16, int(0.65 * n_bars))]
    if not outro_bars:
        outro_bars = active[-min(12, len(active)) :]

    full_straight = fold(active, n_straight)
    intro_straight = fold(intro_bars, n_straight)
    outro_straight = fold(outro_bars, n_straight)

    full_grid = norm_vec(full_straight)
    if not full_grid:
        return None

    # Phase-invariant circular Fourier projection comparing triplet (3/beat) vs duple (2/beat & 4/beat) cadence.
    z2 = 0j
    z3 = 0j
    z4 = 0j
    for idx in active:
        t0, t1 = bars[idx]
        dur = t1 - t0
        if dur <= 0:
            continue
        f0 = int(np.searchsorted(frame_t, t0, side="left"))
        f1 = int(np.searchsorted(frame_t, t1, side="left"))
        if f1 <= f0:
            continue
        phase = (frame_t[f0:f1] - t0) / dur
        w = onset[f0:f1]
        z2 += complex(np.sum(w * np.exp(2j * np.pi * (2 * bpb_clean) * phase)))
        z3 += complex(np.sum(w * np.exp(2j * np.pi * (3 * bpb_clean) * phase)))
        z4 += complex(np.sum(w * np.exp(2j * np.pi * (4 * bpb_clean) * phase)))
    r_duple = max(abs(z2), abs(z4))
    r_triplet = abs(z3)
    triplet_share = round(float(np.clip(r_triplet / (r_triplet + r_duple + 1e-9), 0.0, 1.0)), 3)

    # Syllable onset peak rate across vocal-active bars (minimum 70 ms between peaks).
    active_vals = []
    ranges = []
    for idx in active:
        t0, t1 = bars[idx]
        f0 = int(np.searchsorted(frame_t, t0, side="left"))
        f1 = int(np.searchsorted(frame_t, t1, side="left"))
        if f1 > f0 + 2:
            ranges.append((f0, f1))
            active_vals.append(onset[f0:f1])
    if not active_vals:
        return None
    cat = np.concatenate(active_vals)
    thr = float(np.mean(cat) + 0.75 * np.std(cat))
    min_gap = max(1, int(round(0.070 / (hop / sr))))
    peaks = 0
    for f0, f1 in ranges:
        last_p = -min_gap - 1
        for j in range(max(1, f0), min(n_frames - 1, f1)):
            if onset[j] > thr and onset[j] > onset[j - 1] and onset[j] >= onset[j + 1]:
                if j - last_p >= min_gap:
                    peaks += 1
                    last_p = j
    syl_per_beat = round(float(peaks / max(1, len(active) * bpb_clean)), 2)

    return {
        "intro_grid": norm_vec(intro_straight) or full_grid,
        "outro_grid": norm_vec(outro_straight) or full_grid,
        "full_grid": full_grid,
        "syllables_per_beat": syl_per_beat,
        "triplet_share": triplet_share,
        "vocal_bars": len(active),
        "source": "stem" if use_stem else "spectral",
    }


def find_demucs() -> str | None:
    """Locates the demucs CLI (via DJANALYSIS_DEMUCS, current venv, PATH, or ~/code/demucs/bin/demucs)."""
    if env := os.environ.get("DJANALYSIS_DEMUCS"):
        return env if Path(env).exists() else None
    sibling = Path(sys.executable).with_name("demucs")
    if sibling.exists():
        return str(sibling)
    if found := shutil.which("demucs"):
        return found
    local = Path.home() / "code" / "demucs" / "bin" / "demucs"
    return str(local) if local.exists() else None


def extract_intro_outro_stems(
    path: Path,
    duration: float,
    dest_dir: Path,
    window_sec: float = STEM_WINDOW_SECONDS,
    device: str | None = None,
) -> tuple[dict | None, np.ndarray | None]:
    """Extracts lossless 44.1 kHz / 16-bit FLAC intro and outro stem clips via 4-stem `htdemucs`.

    Produces `intro_vocals`, `intro_inst` (drums + bass + other), `intro_drums`, and matching `outro_*` clips.
    Returns (stem_metadata_dict, full_vocal_mono_array_or_None). Only intro (0..window) and outro
    (duration-window..duration) windows are stored so server disk usage stays compact while keeping stems lossless.
    """
    demucs_bin = find_demucs()
    if not demucs_bin or duration < 10:
        return None, None
    dest_dir.mkdir(parents=True, exist_ok=True)
    intro_end = round(min(window_sec, duration), 3)
    outro_start = round(max(0.0, duration - window_sec), 3)

    env = dict(os.environ)
    env.setdefault("TORCH_HOME", str(HOME / "torch"))
    threads = env.get("DJ_MAX_THREADS", "2")
    for var in ("OMP_NUM_THREADS", "MKL_NUM_THREADS", "OPENBLAS_NUM_THREADS", "NUMEXPR_NUM_THREADS"):
        env.setdefault(var, threads)

    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        demucs_cmd = [demucs_bin, "-n", "htdemucs", "-j", "1"]
        if device:
            demucs_cmd.extend(["-d", device])
        demucs_cmd.extend(["-o", str(tmp_path), str(path)])
        subprocess.run(
            demucs_cmd,
            check=True, capture_output=True, env=env,
        )
        stem_dir = tmp_path / "htdemucs" / path.stem
        vocals_wav = stem_dir / "vocals.wav"
        drums_wav = stem_dir / "drums.wav"
        bass_wav = stem_dir / "bass.wav"
        other_wav = stem_dir / "other.wav"
        if not (vocals_wav.exists() and drums_wav.exists() and bass_wav.exists() and other_wav.exists()):
            return None, None

        def encode_single(part: str, src: Path, ss: float, dur: float) -> None:
            out_flac = dest_dir / f"{part}.flac"
            subprocess.run(
                [
                    "ffmpeg", "-v", "error", "-y", "-threads", threads,
                    "-ss", f"{ss:.3f}", "-t", f"{dur:.3f}", "-i", str(src),
                    "-ar", str(SR), "-sample_fmt", "s16", "-ac", "2",
                    str(out_flac),
                ],
                check=True, capture_output=True,
            )

        def encode_inst(part: str, ss: float, dur: float) -> None:
            out_flac = dest_dir / f"{part}.flac"
            subprocess.run(
                [
                    "ffmpeg", "-v", "error", "-y", "-threads", threads,
                    "-ss", f"{ss:.3f}", "-t", f"{dur:.3f}", "-i", str(drums_wav),
                    "-ss", f"{ss:.3f}", "-t", f"{dur:.3f}", "-i", str(bass_wav),
                    "-ss", f"{ss:.3f}", "-t", f"{dur:.3f}", "-i", str(other_wav),
                    "-filter_complex", "[0:a][1:a][2:a]amix=inputs=3:duration=longest:dropout_transition=0:normalize=0",
                    "-ar", str(SR), "-sample_fmt", "s16", "-ac", "2",
                    str(out_flac),
                ],
                check=True, capture_output=True,
            )

        outro_dur = duration - outro_start
        encode_single("intro_vocals", vocals_wav, 0.0, intro_end)
        encode_inst("intro_inst", 0.0, intro_end)
        encode_single("intro_drums", drums_wav, 0.0, intro_end)
        encode_single("outro_vocals", vocals_wav, outro_start, outro_dur)
        encode_inst("outro_inst", outro_start, outro_dur)
        encode_single("outro_drums", drums_wav, outro_start, outro_dur)

        parts = list(STEM_PARTS)
        vocal_mono = decode(vocals_wav, SR)
        return {"intro_end": intro_end, "outro_start": outro_start, "parts": parts}, vocal_mono


def loudness(audio: np.ndarray) -> float | None:
    import pyloudnorm

    try:
        value = float(pyloudnorm.Meter(SR).integrated_loudness(audio.astype(np.float64)))
    except ValueError:  # shorter than one gating block
        return None
    return None if not np.isfinite(value) else round(value, 2)


def mood_from_frames(frames: np.ndarray, heads: dict[str, tuple[object, int]]) -> dict[str, float] | None:
    """Runs each loaded Essentia Discogs-EffNet classification head on raw frame-level embeddings and returns
    mean probabilities (0..1) per mood tag, or None if no heads are loaded."""
    if not heads or frames.ndim != 2 or len(frames) == 0:
        return None
    f32 = np.ascontiguousarray(frames, dtype=np.float32)
    out: dict[str, float] = {}
    for field, (head, pos_idx) in heads.items():
        preds = np.asarray(head(f32), dtype=float)
        if preds.ndim == 2 and preds.shape[1] > pos_idx and len(preds) > 0:
            out[field] = round(float(np.clip(preds[:, pos_idx].mean(), 0.0, 1.0)), 3)
    return out or None


def styles_from_frames(frames: np.ndarray, style_head: tuple[object, list[str]] | None) -> list[list] | None:
    """The song's likeliest Discogs styles as [["Electronic---IDM", 0.19], ...], best first: the style head's mean
    probability over the frames, the top STYLE_TOP at or above STYLE_MIN. None without the head or frames."""
    if style_head is None or frames.ndim != 2 or len(frames) == 0:
        return None
    head, labels = style_head
    p = np.asarray(head(np.ascontiguousarray(frames, dtype=np.float32)), dtype=float)
    if p.ndim != 2 or p.shape[1] != len(labels):
        return None
    mean = p.mean(axis=0)
    top = [i for i in np.argsort(-mean)[:STYLE_TOP] if mean[i] >= STYLE_MIN]
    return [[labels[i], round(float(mean[i]), 3)] for i in top]


def embedding_mood_styles(effnet: object, heads: dict[str, tuple[object, int]],
                          style_head: tuple[object, list[str]] | None,
                          path: Path) -> tuple[list[float] | None, dict[str, float] | None, list[list] | None]:
    """Computes the unit-length mean Discogs-EffNet embedding, per-mood probabilities and the likeliest styles in
    a single pass over the audio."""
    frames = np.asarray(effnet(decode(path, 16000)))
    if frames.ndim != 2 or len(frames) == 0:
        return None, None, None
    v = frames.mean(axis=0)
    v = v / (np.linalg.norm(v) + 1e-12)
    emb = [round(float(x), 5) for x in v]
    return emb, mood_from_frames(frames, heads), styles_from_frames(frames, style_head)


def embedding_and_mood(effnet: object, heads: dict[str, tuple[object, int]], path: Path) -> tuple[list[float] | None, dict[str, float] | None]:
    """Computes the unit-length mean Discogs-EffNet embedding and per-mood probabilities in a single pass."""
    emb, mood, _ = embedding_mood_styles(effnet, heads, None, path)
    return emb, mood


def embedding(models: Models, path: Path) -> list[float] | None:
    """Mean Discogs-EffNet embedding over the track (1280 numbers), scaled to unit length for cosine similarity.
    None for audio shorter than the model's ~2 s window."""
    emb, _ = embedding_and_mood(models.effnet, {}, path)
    return emb


def upgrade_to_v2(existing: dict, audio: np.ndarray | None) -> dict:
    """Upgrades a cached schema 1 analysis to schema 2 without re-running beat_this, key or embedding models."""
    out = dict(existing)
    beatless = bool(out.get("beatless"))
    beats = np.asarray(out.get("beats") or [], dtype=float)
    downbeats = np.asarray(out.get("downbeats") or [], dtype=float)
    duration = float(out.get("duration") or 0.0)
    bpb = music.beats_per_bar(beats, downbeats) if not beatless else 4
    bars = music.bars_from_downbeats(downbeats, duration) if not beatless else []
    energy = np.asarray(out.get("bar_energy_db") or [], dtype=float)
    phrases = list(out.get("phrases") or [])
    vocals = vocal_ratios(audio, bars) if (bars and audio is not None) else []
    cadence = vocal_cadence(audio, bars, vocals, bpb=bpb) if (bars and audio is not None) else None
    sections = music.classify_sections(energy, phrases, vocals) if (len(energy) and len(bars)) else []
    out["schema"] = SCHEMA_VERSION
    out["beats_per_bar"] = bpb
    out["bar_vocal_ratio"] = vocals
    out["sections"] = sections
    if cadence:
        out["vocal_cadence"] = cadence
    return out


def analyse(models: Models, path: Path, stems_dir: Path | None = None, device: str | None = None) -> dict:
    audio = decode(path)
    duration = len(audio) / SR
    beats, downbeats = models.beats(audio, SR)
    beats, downbeats = np.asarray(beats, dtype=float), np.asarray(downbeats, dtype=float)
    grid = music.fit_grid(beats)
    # Beatless: under one beat every four seconds, beats that don't hold a steady grid, or ambient/glitch
    # hallucinations (e.g. >210 BPM with high octave hopping or mostly 1-beat bars).
    beatless = music.is_beatless_grid(beats, downbeats, duration, grid)
    bpb = music.beats_per_bar(beats, downbeats) if not beatless else 4
    bars = music.bars_from_downbeats(downbeats, duration) if not beatless else []
    energy = band_energies(audio, bars) if bars else np.zeros((0, len(BANDS) + 1))
    phrases = music.phrase_boundaries(energy) if len(bars) else []

    stems_meta = None
    vocal_audio = None
    if stems_dir is not None and not beatless:
        try:
            stems_meta, vocal_audio = extract_intro_outro_stems(path, duration, stems_dir, device=device)
        except subprocess.CalledProcessError as e:
            err = (e.stderr or b"").decode(errors="replace").strip().splitlines()
            print(f"  stems failed: {err[-1] if err else e}", flush=True)
            stems_meta, vocal_audio = None, None

    vocals = vocal_ratios(audio, bars, vocal_audio) if bars else []
    cadence = vocal_cadence(audio, bars, vocals, bpb=bpb, vocal_audio=vocal_audio) if bars else None
    vocal_harsh = harshness.score_vocal_audio(models.effnet, vocal_audio, sr=SR) if vocal_audio is not None else None
    sections = music.classify_sections(energy, phrases, vocals) if len(bars) else []
    emb, mood, styles = embedding_mood_styles(models.effnet, models.mood_heads, models.style_head, path)

    doc = {
        "schema": STEM_SCHEMA_VERSION if stems_meta else SCHEMA_VERSION,
        "duration": round(duration, 3),
        "bpm": grid["bpm"] if grid else 0.0,
        "beats_per_bar": bpb,
        # first_beat, local_jitter (s off a straight line over 32 beats), drift (s off one line for the whole
        # track), octave_switch_share (how often the tracker hopped between half and double time).
        "grid": grid,
        "beatless": bool(beatless),
        "beats": [round(float(b), 4) for b in beats],
        "downbeats": [round(float(d), 4) for d in downbeats],
        "key": choose_key(essentia_key(audio), keyfinder_key(audio)),
        "loudness_lufs": loudness(audio),
        "bar_energy_db": [[round(float(x), 2) for x in row] for row in energy],
        "bar_energy_bands": ["low", "mid", "high", "full"],
        "bar_vocal_ratio": vocals,
        # Bar indices (into downbeats) where a section starts.
        "phrases": phrases,
        "sections": sections,
        "embedding": emb,
    }
    if cadence:
        doc["vocal_cadence"] = cadence
    if mood:
        doc["mood"] = mood
    if styles:
        doc["styles"] = styles
    if stems_meta:
        doc["stems"] = stems_meta
    if vocal_audio is not None:
        doc["vocal_harshness"] = vocal_harsh
    return doc
