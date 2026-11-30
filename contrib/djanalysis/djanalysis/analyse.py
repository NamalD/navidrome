"""Analyses one audio file for the DJ mixer.

Beats and downbeats come from beat_this (GPU), key from Essentia's KeyExtractor and libkeyfinder (agreement is the
confidence), loudness from pyloudnorm (EBU R128), per-bar band energy, vocal prominence, meter and named sections
from the downbeats, and a sound-similarity embedding from Essentia's Discogs-EffNet model (CPU).

Optional Phase 3 support (`stems_dir`) extracts intro/outro 2-stem clips (vocals + accompaniment) via Demucs.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from . import music

SCHEMA_VERSION = 2
STEM_SCHEMA_VERSION = 3
SR = 44100
HOME = Path(os.environ.get("DJANALYSIS_HOME", Path.home() / "hdd" / "djanalysis"))
KEYFINDER = HOME / "keyfinder-pcm"
MODELS_DIR = HOME / "models"
EFFNET = MODELS_DIR / "discogs-effnet-bs64-1.pb"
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
) -> tuple[dict | None, np.ndarray | None]:
    """Extracts 44.1 kHz / 16-bit FLAC intro and outro 2-stem clips (vocals + accompaniment) using Demucs.

    Returns (stem_metadata_dict, full_vocal_mono_array_or_None). Only intro (0..window) and outro
    (duration-window..duration) windows are stored, keeping server disk usage ~1-2 MB per track.
    """
    demucs_bin = find_demucs()
    if not demucs_bin or duration < 10:
        return None, None
    dest_dir.mkdir(parents=True, exist_ok=True)
    intro_end = round(min(window_sec, duration), 3)
    outro_start = round(max(0.0, duration - window_sec), 3)

    env = dict(os.environ)
    env.setdefault("TORCH_HOME", str(HOME / "torch"))

    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        subprocess.run(
            [demucs_bin, "--two-stems", "vocals", "-n", "htdemucs", "-o", str(tmp_path), str(path)],
            check=True, capture_output=True, env=env,
        )
        stem_dir = tmp_path / "htdemucs" / path.stem
        vocals_wav = stem_dir / "vocals.wav"
        inst_wav = stem_dir / "no_vocals.wav"
        if not vocals_wav.exists() or not inst_wav.exists():
            return None, None

        parts: list[str] = []
        clips = [
            ("intro_vocals", vocals_wav, 0.0, intro_end),
            ("intro_inst", inst_wav, 0.0, intro_end),
            ("outro_vocals", vocals_wav, outro_start, duration - outro_start),
            ("outro_inst", inst_wav, outro_start, duration - outro_start),
        ]
        for part, src, ss, dur in clips:
            out_flac = dest_dir / f"{part}.flac"
            subprocess.run(
                [
                    "ffmpeg", "-v", "error", "-y",
                    "-ss", f"{ss:.3f}", "-t", f"{dur:.3f}", "-i", str(src),
                    "-ar", str(SR), "-sample_fmt", "s16", "-ac", "2",
                    str(out_flac),
                ],
                check=True, capture_output=True,
            )
            parts.append(part)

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


def embedding_and_mood(effnet: object, heads: dict[str, tuple[object, int]], path: Path) -> tuple[list[float] | None, dict[str, float] | None]:
    """Computes the unit-length mean Discogs-EffNet embedding and per-mood probabilities in a single pass."""
    frames = np.asarray(effnet(decode(path, 16000)))
    if frames.ndim != 2 or len(frames) == 0:
        return None, None
    v = frames.mean(axis=0)
    v = v / (np.linalg.norm(v) + 1e-12)
    emb = [round(float(x), 5) for x in v]
    mood = mood_from_frames(frames, heads)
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
    sections = music.classify_sections(energy, phrases, vocals) if (len(energy) and len(bars)) else []
    out["schema"] = SCHEMA_VERSION
    out["beats_per_bar"] = bpb
    out["bar_vocal_ratio"] = vocals
    out["sections"] = sections
    return out


def analyse(models: Models, path: Path, stems_dir: Path | None = None) -> dict:
    audio = decode(path)
    duration = len(audio) / SR
    beats, downbeats = models.beats(audio, SR)
    beats, downbeats = np.asarray(beats, dtype=float), np.asarray(downbeats, dtype=float)
    grid = music.fit_grid(beats)
    # Beatless: under one beat every four seconds, or beats that don't sit on a steady grid even over a few bars
    # (ambient, rubato). Those get long crossfades, never a beatmatched blend.
    beatless = grid is None or len(beats) < duration / 4 or grid["local_jitter"] > 0.025 or len(downbeats) < 4
    bpb = music.beats_per_bar(beats, downbeats) if not beatless else 4
    bars = music.bars_from_downbeats(downbeats, duration) if not beatless else []
    energy = band_energies(audio, bars) if bars else np.zeros((0, len(BANDS) + 1))
    phrases = music.phrase_boundaries(energy) if len(bars) else []

    stems_meta = None
    vocal_audio = None
    if stems_dir is not None and not beatless:
        try:
            stems_meta, vocal_audio = extract_intro_outro_stems(path, duration, stems_dir)
        except subprocess.CalledProcessError as e:
            err = (e.stderr or b"").decode(errors="replace").strip().splitlines()
            print(f"  stems failed: {err[-1] if err else e}", flush=True)
            stems_meta, vocal_audio = None, None

    vocals = vocal_ratios(audio, bars, vocal_audio) if bars else []
    sections = music.classify_sections(energy, phrases, vocals) if len(bars) else []
    emb, mood = embedding_and_mood(models.effnet, models.mood_heads, path)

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
    if mood:
        doc["mood"] = mood
    if stems_meta:
        doc["stems"] = stems_meta
    return doc
