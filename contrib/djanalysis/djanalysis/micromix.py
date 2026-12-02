"""Human-in-the-loop (HITL) DJ micro-mix renderer & listening bench.

Uses the real Go `core/djmix` planner (`plan_cli.go`) and real browser `warp.js` + `timeline.js`
logic to render short playable audio excerpts (lead-in -> full DJ transition -> lead-out) and an
interactive HTML listening bench so transitions can be auditioned and verified offline before or
after planner changes.
"""

from __future__ import annotations

import html
import json
import math
import os
import subprocess
import tempfile
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy.signal import fftconvolve, sosfilt, sosfilt_zi

from .analyse import HOME, SR, find_demucs
from .subsonic import Client

REPO_ROOT = Path(__file__).resolve().parents[3]
CACHE_DIR = HOME / "cache"
STEMS_DIR = HOME / "stems"
AUDIO_CACHE = HOME / "tmp" / "micromix-audio"
TARGET_LUFS = -14.0
BLOCK_SIZE = 256


def level_for(lufs: float | None) -> float:
    if lufs is None or not math.isfinite(lufs):
        return 10 ** (-4.0 / 20.0)
    db = max(-12.0, min(3.0, TARGET_LUFS - lufs))
    return 10 ** (db / 20.0)


def ensure_audio(song_id: str, client: Client | None = None) -> Path:
    """Returns a cached local 44.1 kHz stereo WAV for song_id, downloading via Subsonic if needed."""
    AUDIO_CACHE.mkdir(parents=True, exist_ok=True)
    wav = AUDIO_CACHE / f"{song_id}.wav"
    if wav.exists() and wav.stat().st_size > 4096:
        return wav
    if client is None:
        client = Client.from_settings()
    with tempfile.TemporaryDirectory(dir=AUDIO_CACHE) as tmp:
        raw = client.download(song_id, Path(tmp) / "orig.bin")
        tmp_wav = wav.with_suffix(".tmp.wav")
        subprocess.run(
            ["ffmpeg", "-v", "error", "-y", "-i", str(raw), "-ar", str(SR), "-ac", "2", "-c:a", "pcm_f32le", str(tmp_wav)],
            check=True,
        )
        tmp_wav.replace(wav)
    return wav


def read_slice(wav_path: Path, start_sec: float, dur_sec: float) -> np.ndarray:
    """Reads stereo float32 slice [start_sec, start_sec+dur_sec) padded with zeros if past EOF."""
    info = sf.info(str(wav_path))
    sr = info.samplerate
    s0 = max(0, int(round(start_sec * sr)))
    n_want = max(1, int(round(dur_sec * sr)))
    data, _ = sf.read(str(wav_path), start=s0, frames=n_want, dtype="float32", always_2d=True)
    if data.shape[1] == 1:
        data = np.repeat(data, 2, axis=1)
    if len(data) < n_want:
        pad = np.zeros((n_want - len(data), 2), dtype=np.float32)
        data = np.vstack([data, pad])
    return data


def stretch_and_pitch(audio: np.ndarray, rate: float, semitones: int) -> np.ndarray:
    """Time-stretches (playback rate = rate) and pitch-shifts audio using rubberband --formant."""
    if abs(rate - 1.0) < 1e-4 and semitones == 0:
        return audio.copy()
    with tempfile.TemporaryDirectory() as tmp:
        inp = Path(tmp) / "in.wav"
        out = Path(tmp) / "out.wav"
        sf.write(str(inp), audio, SR, subtype="FLOAT")
        # rubberband -t is duration multiplier (= 1 / playback_rate).
        time_ratio = 1.0 / max(0.5, min(2.0, rate))
        cmd = ["rubberband", "-q", "--formant", "-t", f"{time_ratio:.6f}"]
        if semitones != 0:
            cmd += ["-p", str(semitones)]
        cmd += [str(inp), str(out)]
        subprocess.run(cmd, check=True, capture_output=True)
        res, _ = sf.read(str(out), dtype="float32", always_2d=True)
        return res


def lane_value(lane: list[list[float]] | None, t: float, default: float) -> float:
    if not lane:
        return default
    if t <= lane[0][0]:
        return float(lane[0][1])
    for i in range(1, len(lane)):
        t0, v0 = lane[i - 1]
        t1, v1 = lane[i]
        if t <= t1:
            if t1 <= t0:
                return float(v1)
            frac = (t - t0) / (t1 - t0)
            return float(v0 + frac * (v1 - v0))
    return float(lane[-1][1])


def exp_lane_value(lane: list[list[float]] | None, t: float, default: float) -> float:
    if not lane:
        return default
    if t <= lane[0][0]:
        return max(20.0, float(lane[0][1]))
    for i in range(1, len(lane)):
        t0, v0 = lane[i - 1]
        t1, v1 = lane[i]
        if t <= t1:
            if t1 <= t0:
                return max(20.0, float(v1))
            frac = (t - t0) / (t1 - t0)
            v0 = max(20.0, float(v0))
            v1 = max(20.0, float(v1))
            return v0 * ((v1 / v0) ** frac)
    return max(20.0, float(lane[-1][1]))


def rbj_biquad_sos(ftype: str, freq: float, q: float = 0.707, gain_db: float = 0.0, sr: int = SR) -> np.ndarray:
    """RBJ Audio EQ Cookbook biquad returned as a single SOS row [b0, b1, b2, 1, a1, a2]."""
    freq = max(20.0, min(sr * 0.45, freq))
    w0 = 2.0 * math.pi * freq / sr
    cw = math.cos(w0)
    sw = math.sin(w0)
    A = 10.0 ** (gain_db / 40.0)
    alpha = sw / (2.0 * max(0.1, q))

    if ftype == "lowshelf":
        sq = 2.0 * math.sqrt(A) * sw / math.sqrt(2.0)
        b0 = A * ((A + 1) - (A - 1) * cw + sq)
        b1 = 2 * A * ((A - 1) - (A + 1) * cw)
        b2 = A * ((A + 1) - (A - 1) * cw - sq)
        a0 = (A + 1) + (A - 1) * cw + sq
        a1 = -2 * ((A - 1) + (A + 1) * cw)
        a2 = (A + 1) + (A - 1) * cw - sq
    elif ftype == "highshelf":
        sq = 2.0 * math.sqrt(A) * sw / math.sqrt(2.0)
        b0 = A * ((A + 1) + (A - 1) * cw + sq)
        b1 = -2 * A * ((A - 1) + (A + 1) * cw)
        b2 = A * ((A + 1) + (A - 1) * cw - sq)
        a0 = (A + 1) - (A - 1) * cw + sq
        a1 = 2 * ((A - 1) - (A + 1) * cw)
        a2 = (A + 1) - (A - 1) * cw - sq
    elif ftype == "peaking":
        b0 = 1 + alpha * A
        b1 = -2 * cw
        b2 = 1 - alpha * A
        a0 = 1 + alpha / A
        a1 = -2 * cw
        a2 = 1 - alpha / A
    elif ftype == "highpass":
        b0 = (1 + cw) / 2
        b1 = -(1 + cw)
        b2 = (1 + cw) / 2
        a0 = 1 + alpha
        a1 = -2 * cw
        a2 = 1 - alpha
    elif ftype == "lowpass":
        b0 = (1 - cw) / 2
        b1 = 1 - cw
        b2 = (1 - cw) / 2
        a0 = 1 + alpha
        a1 = -2 * cw
        a2 = 1 - alpha
    else:
        return np.array([[1.0, 0.0, 0.0, 1.0, 0.0, 0.0]], dtype=np.float64)
    return np.array([[b0 / a0, b1 / a0, b2 / a0, 1.0, a1 / a0, a2 / a0]], dtype=np.float64)


def make_reverb_ir(seconds: float = 3.8, sr: int = SR) -> np.ndarray:
    """Matches engine.js createReverbImpulse deterministically, L2-normalized like Web Audio ConvolverNode.normalize."""
    length = max(1, int(round(sr * seconds)))
    ir = np.zeros((length, 2), dtype=np.float32)
    seed = 0x12345678
    t = np.arange(length, dtype=np.float64) / length
    attack = np.minimum(1.0, np.arange(length, dtype=np.float64) / (sr * 0.015))
    decay = (1.0 - t) ** 3.2
    for ch in range(2):
        lp = 0.0
        out = np.empty(length, dtype=np.float64)
        for i in range(length):
            seed = (seed * 1664525 + 1013904223) & 0xFFFFFFFF
            r = (seed / 0xFFFFFFFF) * 2.0 - 1.0
            lp = lp * 0.65 + r * 0.35
            out[i] = lp
        shaped = out * attack * decay
        # Normalize RMS convolution gain to 0.50 (-6 dB) matching browser ConvolverNode.normalize + 0.60 return gain.
        norm = float(np.linalg.norm(shaped)) + 1e-9
        ir[:, ch] = (shaped * (0.50 / norm)).astype(np.float32)
    return ir


def process_channel_strip(
    audio: np.ndarray,
    t0: float,
    lanes: dict,
    level: float,
    echo_delay: float | None = None,
    reverb_ir: np.ndarray | None = None,
    drum_env: np.ndarray | None = None,
    drum_duck_depth: float = 0.0,
) -> np.ndarray:
    """Processes stereo audio through trim -> 3-band EQ -> sweep filter -> fader + pre-fader echo/reverb sends."""
    n = len(audio)
    x = (audio * level).astype(np.float64)
    post_sweep = np.zeros_like(x)
    out = np.zeros_like(x)

    # Filter states per channel
    zi_bass = [np.zeros((1, 2)), np.zeros((1, 2))]
    zi_mid = [np.zeros((1, 2)), np.zeros((1, 2))]
    zi_high = [np.zeros((1, 2)), np.zeros((1, 2))]
    zi_sweep = [np.zeros((1, 2)), np.zeros((1, 2))]

    sweep_type = lanes.get("sweepType")
    sweep_q = float(lanes.get("sweepQ", 0.7))
    has_bass = bool(lanes.get("bass"))
    has_mid = bool(lanes.get("mid"))
    has_high = bool(lanes.get("high"))
    has_sweep = bool(sweep_type and lanes.get("sweepFreq"))

    for i0 in range(0, n, BLOCK_SIZE):
        i1 = min(n, i0 + BLOCK_SIZE)
        tm = t0 + (i0 + i1) * 0.5 / SR
        blk = x[i0:i1].copy()

        if has_bass:
            g = lane_value(lanes.get("bass"), tm, 0.0)
            if abs(g) > 0.05:
                sos = rbj_biquad_sos("lowshelf", 200.0, 0.707, g)
                for c in range(2):
                    blk[:, c], zi_bass[c] = sosfilt(sos, blk[:, c], zi=zi_bass[c])
        if has_mid:
            g = lane_value(lanes.get("mid"), tm, 0.0)
            if abs(g) > 0.05:
                sos = rbj_biquad_sos("peaking", 1000.0, 0.9, g)
                for c in range(2):
                    blk[:, c], zi_mid[c] = sosfilt(sos, blk[:, c], zi=zi_mid[c])
        if has_high:
            g = lane_value(lanes.get("high"), tm, 0.0)
            if abs(g) > 0.05:
                sos = rbj_biquad_sos("highshelf", 3500.0, 0.707, g)
                for c in range(2):
                    blk[:, c], zi_high[c] = sosfilt(sos, blk[:, c], zi=zi_high[c])
        if has_sweep:
            default_f = 20.0 if sweep_type == "highpass" else 20000.0
            f = exp_lane_value(lanes.get("sweepFreq"), tm, default_f)
            if (sweep_type == "highpass" and f > 25.0) or (sweep_type == "lowpass" and f < 19500.0):
                sos = rbj_biquad_sos(sweep_type, f, sweep_q)
                for c in range(2):
                    blk[:, c], zi_sweep[c] = sosfilt(sos, blk[:, c], zi=zi_sweep[c])

        post_sweep[i0:i1] = blk
        # Sample-accurate fader ramp across block
        f_start = lane_value(lanes.get("fader"), t0 + i0 / SR, 1.0)
        f_end = lane_value(lanes.get("fader"), t0 + i1 / SR, 1.0)
        gain_vec = np.linspace(f_start, f_end, i1 - i0)[:, None]
        if drum_env is not None and drum_duck_depth > 0:
            d_env = drum_env[i0:i1, None]
            gain_vec = gain_vec * np.clip(1.0 - drum_duck_depth * d_env, 0.08, 1.0)
        out[i0:i1] = blk * gain_vec

    # Pre-fader echo branch
    if echo_delay and lanes.get("send"):
        d = float(echo_delay)
        while d > 2.0:
            d /= 2.0
        d_samp = max(1, int(round(d * SR)))
        send_sig = np.zeros_like(post_sweep)
        fb_curve = np.zeros(n, dtype=np.float64)
        for i0 in range(0, n, BLOCK_SIZE):
            i1 = min(n, i0 + BLOCK_SIZE)
            tm = t0 + (i0 + i1) * 0.5 / SR
            s = lane_value(lanes.get("send"), tm, 0.0)
            fb_curve[i0:i1] = lane_value(lanes.get("feedback"), tm, 0.0)
            if s > 1e-4:
                send_sig[i0:i1] = post_sweep[i0:i1] * s
        # Warm band-passed echo tone (400 Hz HPF + 4500 Hz LPF) so repeats darken smoothly into the mix.
        hp = rbj_biquad_sos("highpass", 400.0, 0.707)
        lp = rbj_biquad_sos("lowpass", 4500.0, 0.707)
        echo_buf = np.zeros((n + d_samp * 4, 2), dtype=np.float64)
        echo_buf[:n] = send_sig
        # Iterative delay taps (up to 6 repeats)
        tap = send_sig.copy()
        for k in range(1, 7):
            shift = k * d_samp
            if shift >= n:
                break
            for c in range(2):
                tap[:, c] = sosfilt(lp, sosfilt(hp, tap[:, c]))
            fb = fb_curve[shift:n, None]
            tap_slice = tap[: n - shift] * fb
            echo_buf[shift:n] += tap_slice
            tap = np.zeros_like(tap)
            tap[: n - shift] = tap_slice
        out += echo_buf[:n]

    # Pre-fader stereo reverb wash branch
    if reverb_ir is not None and lanes.get("reverbSend"):
        rev_in = np.zeros_like(post_sweep)
        for i0 in range(0, n, BLOCK_SIZE):
            i1 = min(n, i0 + BLOCK_SIZE)
            tm = t0 + (i0 + i1) * 0.5 / SR
            rs = lane_value(lanes.get("reverbSend"), tm, 0.0)
            if rs > 1e-4:
                rev_in[i0:i1] = post_sweep[i0:i1] * rs
        hp = rbj_biquad_sos("highpass", 300.0, 0.707)
        for c in range(2):
            rev_in[:, c] = sosfilt(hp, rev_in[:, c])
            wet = fftconvolve(rev_in[:, c], reverb_ir[:, c], mode="full")[:n]
            out[:, c] += wet

    return out


def soft_limit(audio: np.ndarray, threshold_db: float = -1.0) -> np.ndarray:
    """Gentle peak limiter matching master -1 dBFS safety net."""
    thresh = 10.0 ** (threshold_db / 20.0)
    peak = np.max(np.abs(audio))
    if peak <= thresh:
        return audio
    # Soft saturation above threshold
    mag = np.abs(audio)
    over = mag > thresh
    res = audio.copy()
    excess = (mag[over] - thresh) / max(1e-6, 1.0 - thresh)
    compressed = thresh + (1.0 - thresh) * np.tanh(excess) * 0.95
    res[over] = np.sign(audio[over]) * compressed
    return np.clip(res, -0.98, 0.98)


def plan_and_timeline(pairs: list[tuple[str, str]], allowed_types: list[str] | None = None) -> list[dict]:
    """Runs the real Go planner (`plan_cli.go`) and JS `warp.js` + `timeline.js` for each pair."""
    cmd = ["mise", "exec", "--", "go", "run", str(REPO_ROOT / "contrib/djanalysis/plan_cli.go"), "--cache", str(CACHE_DIR)]
    if allowed_types:
        cmd += ["--types", ",".join(allowed_types)]
    for a, b in pairs:
        cmd += ["--pair", f"{a}:{b}"]
    planned = json.loads(subprocess.run(cmd, cwd=str(REPO_ROOT), check=True, capture_output=True, text=True).stdout)

    # Resolve warp + timeline via exact browser JS modules.
    node_script = """
import fs from 'node:fs'
import path from 'node:path'
import { beatWarp } from './ui/src/audioplayer/dj/warp.js'
import { transitionTimeline } from './ui/src/audioplayer/dj/timeline.js'

const cacheDir = process.argv.at(-1)
const items = JSON.parse(fs.readFileSync(0, 'utf8'))
const echoInstead = (tr) => {
  const bar = (tr.outEnd - tr.outStart) / (tr.bars || 1)
  return { ...tr, type: 'echo', outEnd: tr.outStart + 2 * bar, bars: 2, rate: 1, semitones: 0, returnBars: 0, loopOut: null, echoBeat: bar / (tr.beatsPerBar || 4) }
}
const out = items.map((item) => {
  const a = JSON.parse(fs.readFileSync(path.join(cacheDir, `${item.from}.json`), 'utf8'))
  const b = JSON.parse(fs.readFileSync(path.join(cacheDir, `${item.to}.json`), 'utf8'))
  const tr = item.plan.transition
  const outStartAt = 10.0 // 10s of lead-in before transition
  let tl = transitionTimeline(tr, { outStartAt, rateA: 1 })
  let warp = null
  let fellBack = false
  if (['blend', 'filter', 'duck', 'stem_blend'].includes(tl.type)) {
    warp = beatWarp({
      aBeats: a.beats, bBeats: b.beats, aDownbeats: a.downbeats, bDownbeats: b.downbeats,
      outStart: tl.outStart, inStart: tl.b.input, endAt: tl.endAt,
      aTimeOf: (x) => outStartAt + (x - tr.outStart),
      rateA: 1, rateB: tl.b.rate,
      beatsPerBar: tl.beatsPerBar || a.beats_per_bar || 4,
      returnBars: tl.b.returnBars || 0,
      loopOut: tl.loopOut || null,
    })
    if (!warp) {
      fellBack = true
      tl = transitionTimeline(echoInstead(tr), { outStartAt, rateA: 1 })
    }
  }
  return {
    ...item,
    aLufs: a.loudness_lufs, bLufs: b.loudness_lufs,
    aBpm: a.bpm, bBpm: b.bpm,
    aKey: a.key?.name + ' (' + a.key?.camelot + ')',
    bKey: b.key?.name + ' (' + b.key?.camelot + ')',
    aStems: a.stems || null, bStems: b.stems || null,
    timeline: tl,
    fellBack,
    warp: warp ? {
      t: warp[0].t, input: warp[0].input, rate: warp[0].rate,
      aMovedMs: Math.round(warp.lock.a.moved * 1000),
      bMovedMs: Math.round(warp.lock.b.moved * 1000),
      aRmsMs: Math.round((warp.lock.a.grid?.rms || 0) * 1000),
      bRmsMs: Math.round((warp.lock.b.grid?.rms || 0) * 1000),
    } : null,
  }
})
process.stdout.write(JSON.stringify(out))
"""
    resolved = json.loads(
        subprocess.run(
            ["node", "--input-type=module", "-e", node_script, str(CACHE_DIR)],
            cwd=str(REPO_ROOT),
            input=json.dumps(planned),
            check=True,
            capture_output=True,
            text=True,
        ).stdout
    )
    return resolved


def _drum_envelope_from_audio(drums: np.ndarray) -> np.ndarray:
    """Computes a smooth 0..1 amplitude envelope (8 ms attack, 110 ms release, p97 normalized) from stereo drums."""
    mono = np.mean(np.abs(drums), axis=1)
    atk = math.exp(-1.0 / (0.008 * SR))
    rel = math.exp(-1.0 / (0.110 * SR))
    out = np.zeros(len(mono), dtype=np.float64)
    v = 0.0
    for i, s in enumerate(mono):
        c = atk if s > v else rel
        v = c * v + (1.0 - c) * float(s)
        out[i] = v
    p97 = float(np.percentile(out, 97)) + 1e-6
    return np.clip(out / p97, 0.0, 1.0)


def extract_drum_envelope(
    wav_path: Path,
    start_sec: float,
    dur_sec: float,
    song_id: str | None = None,
) -> np.ndarray | None:
    """Returns a smooth 0..1 drum amplitude envelope, reusing cached lossless `intro_drums.flac` when available."""
    if song_id:
        cached = STEMS_DIR / song_id / "intro_drums.flac"
        if cached.exists():
            info = sf.info(str(cached))
            if start_sec + dur_sec <= info.duration + 0.25:
                return _drum_envelope_from_audio(read_slice(cached, start_sec, dur_sec))
    demucs_bin = find_demucs()
    if not demucs_bin:
        return None
    env = dict(os.environ)
    env.setdefault("TORCH_HOME", str(HOME / "torch"))
    with tempfile.TemporaryDirectory() as tmp:
        clip = Path(tmp) / "clip.wav"
        data = read_slice(wav_path, start_sec, dur_sec)
        sf.write(str(clip), data, SR, subtype="FLOAT")
        subprocess.run(
            [demucs_bin, "--two-stems", "drums", "-n", "htdemucs", "-o", tmp, str(clip)],
            check=True, capture_output=True, env=env,
        )
        drums_wav = Path(tmp) / "htdemucs" / "clip" / "drums.wav"
        if not drums_wav.exists():
            return None
        drums, _ = sf.read(str(drums_wav), dtype="float32", always_2d=True)
        return _drum_envelope_from_audio(drums)


def render_pair_excerpt(
    item: dict,
    out_mp3: Path,
    lead_in: float = 10.0,
    lead_out: float = 12.0,
    client: Client | None = None,
    drum_duck: bool = False,
) -> Path:
    """Renders a stereo MP3 excerpt: `lead_in` s of A -> full DJ transition -> `lead_out` s of B."""
    tl = item["timeline"]
    tr = item["plan"]["transition"]
    warp = item.get("warp")

    wav_a = ensure_audio(item["from"], client)
    wav_b = ensure_audio(item["to"], client)

    # Timeline's outStartAt is 10.0; compute total rendered duration
    out_start_at = 10.0
    end_at = float(tl["endAt"])
    # Include extra reverb/echo tail room if needed
    total_dur = end_at + lead_out
    n_total = int(round(total_dur * SR))

    # A slice: from (tr.outStart - out_start_at) for total_dur
    a_song_start = float(tr["outStart"]) - out_start_at
    if a_song_start < 0:
        pad_a = int(round(-a_song_start * SR))
        raw_a = read_slice(wav_a, 0.0, total_dur + a_song_start)
        audio_a = np.vstack([np.zeros((pad_a, 2), dtype=np.float32), raw_a])[:n_total]
    else:
        audio_a = read_slice(wav_a, a_song_start, total_dur)[:n_total]

    # B start time, song input, rate, semitones
    b_start_at = float(warp["t"]) if warp else float(tl["b"]["startAt"])
    b_input = float(warp["input"]) if warp else float(tl["b"]["input"])
    b_rate = float(warp["rate"]) if warp else float(tl["b"].get("rate", 1.0))
    b_semis = int(tl["b"].get("semitones", 0))

    b_needed_ctx = max(1.0, total_dur - b_start_at + 1.0)
    b_raw = read_slice(wav_b, b_input, b_needed_ctx * b_rate + 1.0)
    b_proc = stretch_and_pitch(b_raw, b_rate, b_semis)

    audio_b = np.zeros((n_total, 2), dtype=np.float32)
    b_idx0 = max(0, int(round(b_start_at * SR)))
    copy_len = min(len(b_proc), n_total - b_idx0)
    if copy_len > 0:
        audio_b[b_idx0 : b_idx0 + copy_len] = b_proc[:copy_len]

    reverb_ir = make_reverb_ir() if tl["type"] == "reverb" else None
    echo_delay = tl.get("echoDelay")

    drum_env = None
    drum_depth = 0.0
    if drum_duck and tl["type"] in ("duck", "blend", "filter"):
        env_raw = extract_drum_envelope(wav_b, b_input, b_needed_ctx * b_rate, song_id=item["to"])
        if env_raw is not None:
            # Resample envelope to match stretched B timing
            if abs(b_rate - 1.0) > 1e-4:
                new_len = int(round(len(env_raw) / b_rate))
                env_raw = np.interp(np.linspace(0, len(env_raw) - 1, new_len), np.arange(len(env_raw)), env_raw)
            drum_env = np.zeros(n_total, dtype=np.float64)
            clen = min(len(env_raw), n_total - b_idx0)
            if clen > 0:
                drum_env[b_idx0 : b_idx0 + clen] = env_raw[:clen]
            drum_depth = 0.78

    # Optional stem blend when cached stems exist locally
    lanes_a = dict(tl.get("a") or {})
    lanes_b = dict(tl.get("b") or {})
    if drum_env is not None and tl["type"] == "duck":
        # Replace synthetic beat-synced duck curve with smooth fader + real drum-stem sidechain!
        lanes_a["fader"] = [[out_start_at, 1.0], [out_start_at + (end_at - out_start_at) * 0.5, 1.0], [end_at, 0.0]]

    mix_a = process_channel_strip(
        audio_a, 0.0, lanes_a, level_for(item.get("aLufs")),
        echo_delay=echo_delay, reverb_ir=reverb_ir,
        drum_env=drum_env, drum_duck_depth=drum_depth,
    )
    mix_b = process_channel_strip(
        audio_b, 0.0, lanes_b, level_for(item.get("bLufs")),
    )

    # Gentle fade-in (1s) and fade-out (1.5s) on excerpt edges
    combined = soft_limit(mix_a + mix_b)
    fi = min(SR, len(combined))
    fo = min(int(1.5 * SR), len(combined))
    combined[:fi] *= np.linspace(0.0, 1.0, fi)[:, None]
    combined[-fo:] *= np.linspace(1.0, 0.0, fo)[:, None]

    out_mp3.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        tmp_wav = Path(tmp) / "mix.wav"
        sf.write(str(tmp_wav), combined.astype(np.float32), SR, subtype="PCM_24")
        subprocess.run(
            ["ffmpeg", "-v", "error", "-y", "-i", str(tmp_wav), "-b:a", "320k", str(out_mp3)],
            check=True,
        )
    return out_mp3


def render_chain_mix(
    items: list[dict],
    out_mp3: Path,
    client: Client | None = None,
    drum_duck_indices: set[int] | None = None,
    lead_in: float = 22.0,
    lead_out: float = 24.0,
) -> Path:
    """Renders a continuous, un-spliced N-track showcase mini-mix (Song 1 -> ... -> Song N) as one MP3.

    Every intermediate track plays continuously from its entry cue straight through to its exit transition with
    zero artificial mid-song jump cuts, faithfully reproducing live Navidrome DJ playback (including real cached
    Demucs intro stems on `stem_blend` transitions when available locally).
    """
    assert len(items) >= 1, "chain mix expects at least 1 transition (2+ songs)"
    m = len(items)
    song_ids = [items[0]["from"]] + [it["to"] for it in items]
    wavs = [ensure_audio(sid, client) for sid in song_ids]
    lufs_list = [items[0].get("aLufs")] + [it.get("bLufs") for it in items]

    def shift_lanes(lanes: dict, delta: float) -> dict:
        out = {}
        for k, v in lanes.items():
            if isinstance(v, list) and v and isinstance(v[0], list):
                out[k] = [[pt[0] + delta, pt[1]] for pt in v]
            else:
                out[k] = v
        return out

    T: list[float] = []
    D: list[float] = []
    b_start: list[float] = []
    b_in: list[float] = []
    b_rate: list[float] = []
    b_semis: list[int] = []
    in_at_end: list[float] = []

    for k, it in enumerate(items):
        tr = it["plan"]["transition"]
        tl = it["timeline"]
        w = it.get("warp")
        tk = float(lead_in) if k == 0 else (T[k - 1] + D[k - 1]) + max(4.0, float(tr["outStart"]) - in_at_end[k - 1])
        dk = float(tl["endAt"]) - 10.0  # plan_and_timeline uses outStartAt = 10.0
        bs = (float(w["t"]) if w else float(tl["b"]["startAt"])) + (tk - 10.0)
        bi = float(w["input"]) if w else float(tl["b"]["input"])
        br = float(w["rate"]) if w else float(tl["b"].get("rate", 1.0))
        bsemi = int(tl["b"].get("semitones", 0))
        end_in = bi + max(0.0, (tk + dk) - bs) * br
        T.append(tk)
        D.append(dk)
        b_start.append(bs)
        b_in.append(bi)
        b_rate.append(br)
        b_semis.append(bsemi)
        in_at_end.append(end_in)

    total_dur = T[-1] + D[-1] + float(lead_out)
    n_total = int(round(total_dur * SR))
    xf = int(round(0.05 * SR))
    combined = np.zeros((n_total, 2), dtype=np.float64)

    # Pre-compute optional Demucs drum-stem sidechain envelopes for requested transitions.
    drum_envs: dict[int, tuple[np.ndarray, float]] = {}
    if drum_duck_indices:
        for k in sorted(drum_duck_indices):
            if 0 <= k < m and items[k]["timeline"]["type"] in ("duck", "blend", "filter"):
                env_raw = extract_drum_envelope(
                    wavs[k + 1], b_in[k], (D[k] + 4.0) * b_rate[k], song_id=song_ids[k + 1]
                )
                if env_raw is not None:
                    if abs(b_rate[k] - 1.0) > 1e-4:
                        new_len = int(round(len(env_raw) / b_rate[k]))
                        env_raw = np.interp(
                            np.linspace(0, len(env_raw) - 1, new_len), np.arange(len(env_raw)), env_raw
                        )
                    env_full = np.zeros(n_total, dtype=np.float64)
                    i_bs = max(0, int(round(b_start[k] * SR)))
                    clen = min(len(env_raw), n_total - i_bs)
                    if clen > 0:
                        ramp_len = max(1, int(round(D[k] * 0.55 * SR)))
                        ramp = np.minimum(1.0, np.arange(clen, dtype=np.float64) / ramp_len) ** 1.5
                        env_full[i_bs : i_bs + clen] = env_raw[:clen] * ramp
                    drum_envs[k] = (env_full, 0.78)

    for s in range(m + 1):
        lvl = level_for(lufs_list[s])

        if s == 0:
            # First song: plays from (tr[0].outStart - T[0]) through T[0] + D[0] + 6s
            tr0 = items[0]["plan"]["transition"]
            tl0 = items[0]["timeline"]
            a0_song_start = float(tr0["outStart"]) - T[0]
            raw0 = read_slice(wavs[0], max(0.0, a0_song_start), T[0] + D[0] + 6.0)
            buf = np.zeros((n_total, 2), dtype=np.float32)
            off = int(round(max(0.0, -a0_song_start) * SR))
            cl = min(len(raw0), n_total - off)
            if cl > 0:
                buf[off : off + cl] = raw0[:cl]
            l_out = shift_lanes(tl0.get("a") or {}, T[0] - 10.0)
            denv, ddepth = drum_envs.get(0, (None, 0.0))
            if denv is not None:
                l_out["fader"] = [[T[0], 1.0], [T[0] + D[0] * 0.5, 1.0], [T[0] + D[0], 0.0]]
            combined += process_channel_strip(
                buf, 0.0, l_out, lvl,
                echo_delay=tl0.get("echoDelay"),
                reverb_ir=make_reverb_ir() if tl0["type"] == "reverb" else None,
                drum_env=denv,
                drum_duck_depth=ddepth,
            )
            continue

        # Songs 1..m: enter on transition k = s - 1, and (if s < m) exit on transition s.
        k = s - 1
        tl_in = items[k]["timeline"]
        i_start = max(0, int(round(b_start[k] * SR)))
        i_join = min(n_total, int(round((T[k] + D[k]) * SR)))
        tail_dur = (
            (float(items[s]["plan"]["transition"]["outStart"]) - in_at_end[k]) + D[s] + 6.0
            if s < m
            else (total_dur - (T[k] + D[k])) + 2.0
        )
        seg_post_raw = read_slice(wavs[s], in_at_end[k], max(1.0, tail_dur))
        seg_post = stretch_and_pitch(seg_post_raw, 1.0, b_semis[k])

        # Check whether real local Demucs intro stems should drive this entry (stem_blend).
        stem_dir = STEMS_DIR / song_ids[s]
        b_voc_path = stem_dir / "intro_vocals.flac"
        b_inst_path = stem_dir / "intro_inst.flac"
        b_stems_meta = items[k].get("bStems") or {}
        intro_end = float(b_stems_meta.get("intro_end", 45.0))
        use_b_stems = (
            tl_in["type"] == "stem_blend"
            and bool(tl_in.get("stems"))
            and b_voc_path.exists()
            and b_inst_path.exists()
            and in_at_end[k] <= intro_end + 1.0
        )

        split_idx = min(n_total, int(round((T[s] - 3.0) * SR))) if s < m else n_total

        if use_b_stems:
            stems = tl_in["stems"]
            ov_dur = max(0.5, (in_at_end[k] - b_in[k]) + 0.25)
            v_proc = stretch_and_pitch(read_slice(b_voc_path, b_in[k], ov_dur), b_rate[k], b_semis[k])
            i_proc = stretch_and_pitch(read_slice(b_inst_path, b_in[k], ov_dur), b_rate[k], b_semis[k])

            buf_v = np.zeros((split_idx, 2), dtype=np.float32)
            buf_i = np.zeros((split_idx, 2), dtype=np.float32)
            n_ov = min(len(v_proc), len(i_proc), max(0, min(i_join + xf, split_idx) - i_start))
            if n_ov > 0:
                buf_v[i_start : i_start + n_ov] = v_proc[:n_ov]
                buf_i[i_start : i_start + n_ov] = i_proc[:n_ov]

            l_voc = shift_lanes({"fader": stems["bVocals"]}, T[k] - 10.0)
            l_inst = shift_lanes({"fader": stems["bInst"]}, T[k] - 10.0)
            mix_first = process_channel_strip(buf_v, 0.0, l_voc, lvl) + process_channel_strip(buf_i, 0.0, l_inst, lvl)

            # Seamlessly crossfade from stem overlap into full stereo post-handover track at i_join.
            post_full = np.zeros((n_total, 2), dtype=np.float64)
            n_post = min(len(seg_post), n_total - i_join)
            if n_post > 0:
                post_full[i_join : i_join + n_post] = seg_post[:n_post].astype(np.float64) * lvl
            fade_len = min(xf, n_post, max(0, min(i_start + n_ov, split_idx) - i_join))
            if fade_len > 0:
                x_up = np.sin(np.linspace(0, math.pi / 2, fade_len))[:, None]
                x_dn = np.cos(np.linspace(0, math.pi / 2, fade_len))[:, None]
                mix_first[i_join : i_join + fade_len] = (
                    mix_first[i_join : i_join + fade_len] * x_dn + post_full[i_join : i_join + fade_len] * x_up
                )
            if split_idx > i_join + fade_len:
                mix_first[i_join + fade_len : split_idx] = post_full[i_join + fade_len : split_idx]

            combined[:split_idx] += mix_first
            if s < m:
                buf_exit = np.zeros((n_total - split_idx, 2), dtype=np.float32)
                off_post = max(0, split_idx - i_join)
                rem_post = min(len(seg_post) - off_post, n_total - split_idx)
                if rem_post > 0:
                    buf_exit[:rem_post] = seg_post[off_post : off_post + rem_post]
                tl_out = items[s]["timeline"]
                l_out = shift_lanes(tl_out.get("a") or {}, T[s] - 10.0)
                denv, ddepth = drum_envs.get(s, (None, 0.0))
                if denv is not None:
                    l_out["fader"] = [[T[s], 1.0], [T[s] + D[s] * 0.5, 1.0], [T[s] + D[s], 0.0]]
                combined[split_idx:] += process_channel_strip(
                    buf_exit, split_idx / SR, l_out, lvl,
                    echo_delay=tl_out.get("echoDelay"),
                    reverb_ir=make_reverb_ir() if tl_out["type"] == "reverb" else None,
                    drum_env=denv[split_idx:] if denv is not None else None,
                    drum_duck_depth=ddepth,
                )
        else:
            seg_pre_raw = read_slice(wavs[s], b_in[k], max(0.5, (in_at_end[k] - b_in[k]) + 0.2))
            seg_pre = stretch_and_pitch(seg_pre_raw, b_rate[k], b_semis[k])
            buf = np.zeros((n_total, 2), dtype=np.float32)
            n_pre = min(len(seg_pre), max(0, min(i_join + xf, n_total) - i_start))
            if n_pre > 0:
                buf[i_start : i_start + n_pre] = seg_pre[:n_pre]
            n_post = min(len(seg_post), n_total - i_join)
            if n_post > 0:
                fade_len = min(xf, n_post, max(0, (i_start + n_pre) - i_join))
                if fade_len > 0:
                    x_up = np.sin(np.linspace(0, math.pi / 2, fade_len))[:, None]
                    x_dn = np.cos(np.linspace(0, math.pi / 2, fade_len))[:, None]
                    buf[i_join : i_join + fade_len] = (
                        buf[i_join : i_join + fade_len] * x_dn + seg_post[:fade_len] * x_up
                    )
                if n_post > fade_len:
                    buf[i_join + fade_len : i_join + n_post] = seg_post[fade_len:n_post]

            l_in = shift_lanes(tl_in.get("b") or {}, T[k] - 10.0)
            combined[:split_idx] += process_channel_strip(buf[:split_idx], 0.0, l_in, lvl)
            if s < m:
                tl_out = items[s]["timeline"]
                l_out = shift_lanes(tl_out.get("a") or {}, T[s] - 10.0)
                denv, ddepth = drum_envs.get(s, (None, 0.0))
                if denv is not None:
                    l_out["fader"] = [[T[s], 1.0], [T[s] + D[s] * 0.5, 1.0], [T[s] + D[s], 0.0]]
                combined[split_idx:] += process_channel_strip(
                    buf[split_idx:], split_idx / SR, l_out, lvl,
                    echo_delay=tl_out.get("echoDelay"),
                    reverb_ir=make_reverb_ir() if tl_out["type"] == "reverb" else None,
                    drum_env=denv[split_idx:] if denv is not None else None,
                    drum_duck_depth=ddepth,
                )

    combined = soft_limit(combined)
    fi = min(SR, len(combined))
    fo = min(int(2.0 * SR), len(combined))
    combined[:fi] *= np.linspace(0.0, 1.0, fi)[:, None]
    combined[-fo:] *= np.linspace(1.0, 0.0, fo)[:, None]

    out_mp3.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        tmp_wav = Path(tmp) / "chain.wav"
        sf.write(str(tmp_wav), combined.astype(np.float32), SR, subtype="PCM_24")
        subprocess.run(
            ["ffmpeg", "-v", "error", "-y", "-i", str(tmp_wav), "-b:a", "320k", str(out_mp3)],
            check=True,
        )
    return out_mp3


def write_html_bench(out_dir: Path, title: str, cards: list[dict]) -> Path:
    """Writes a self-contained HTML listening bench with audio players and transition diagnostics."""
    rows = []
    for c in cards:
        badge = html.escape(c.get("badge", ""))
        note = html.escape(c.get("note", ""))
        meta = html.escape(c.get("meta", ""))
        fname = html.escape(c["file"])
        rows.append(
            f"""
            <div class="card">
              <div class="head">
                <span class="badge">{badge}</span>
                <h3>{html.escape(c["title"])}</h3>
              </div>
              <p class="meta">{meta}</p>
              <p class="note">{note}</p>
              <audio controls preload="metadata" src="{fname}"></audio>
            </div>
            """
        )
    doc = f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>{html.escape(title)}</title>
<style>
  body {{ font-family: system-ui, -apple-system, sans-serif; background: #0f1117; color: #e6e8ef; max-width: 920px; margin: 2rem auto; padding: 0 1.2rem; line-height: 1.5; }}
  h1 {{ margin-bottom: 0.2rem; }}
  .sub {{ color: #9aa3b2; margin-top: 0; }}
  .card {{ background: #181c26; border: 1px solid #2a3142; border-radius: 12px; padding: 1rem 1.2rem; margin: 1rem 0; }}
  .head {{ display: flex; align-items: center; gap: 0.7rem; flex-wrap: wrap; }}
  .head h3 {{ margin: 0; font-size: 1.05rem; }}
  .badge {{ background: #2d4b8e; color: #e8f0ff; padding: 0.18rem 0.55rem; border-radius: 999px; font-size: 0.78rem; font-weight: 600; }}
  .meta {{ color: #8ec5ff; font-family: ui-monospace, monospace; font-size: 0.84rem; margin: 0.45rem 0; }}
  .note {{ color: #c8cfdb; font-size: 0.92rem; margin: 0.35rem 0 0.75rem; }}
  audio {{ width: 100%; }}
</style>
</head>
<body>
  <h1>{html.escape(title)}</h1>
  <p class="sub">Generated offline by Navidrome DJ HITL micro-mix bench (real Go planner + browser warp.js/timeline.js + rubberband).</p>
  {"".join(rows)}
</body>
</html>
"""
    index = out_dir / "index.html"
    index.write_text(doc, encoding="utf-8")
    return index
