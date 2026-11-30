// Turns a planner transition (GET /api/dj/next, /api/dj/set, /api/dj/sequence; see core/djmix) into what the
// mixer schedules: when and where the next song starts, and the EQ, filter, FX and gain automation on both
// decks, all as AudioContext times.
//
// The plan's times are seconds into each song as recorded. `outStartAt` is the context time at which the playing
// song (A) reaches plan.outStart; A plays at `rateA`, so a span of the plan in A lasts span / rateA seconds.

export const BASS_CUT_DB = -40
export const MID_CARVE_DB = -5
export const HIGH_CUT_DB = -10
export const FILTER_BYPASS_HPF = 20
export const FILTER_BYPASS_LPF = 20000

const CURVE_POINTS = 8
const SWAP_SECONDS = 0.02 // a bass swap is a cut on the bar line, smoothed just enough not to click
const CUT_SECONDS = 0.03

// [time, value] points for an equal-power fade from `from` to `to` (0 or 1) between t0 and t1.
const powerCurve = (t0, t1, from, to) => {
  const points = []
  for (let i = 0; i <= CURVE_POINTS; i++) {
    const x = i / CURVE_POINTS
    const up = Math.sin((x * Math.PI) / 2)
    const down = Math.cos((x * Math.PI) / 2)
    points.push([t0 + x * (t1 - t0), from < to ? up : down])
  }
  return points
}

const round = (x) => Math.round(x * 1e6) / 1e6

// Returns { type, endAt, a: lanes, b: { startAt, input, rate, semitones, ...lanes } }. Lanes are lists of
// [time, value] points, each reached by a linear (or exponential, for sweepFreq) ramp from the one before.
export const transitionTimeline = (tr, { outStartAt, rateA = 1 }) => {
  const T = outStartAt
  const D = Math.max(0, (tr.outEnd - tr.outStart) / rateA)
  const b = {
    input: tr.inStart,
    rate: tr.rate || 1,
    semitones: tr.semitones || 0,
    returnBars: tr.returnBars || 0,
  }

  if (tr.type === 'blend' || tr.type === 'stem_blend') {
    const bars = tr.bars || 1
    const bar = D / bars
    const swapAt = T + Math.round(bars * (tr.bassSwapAt ?? 0.5)) * bar
    const midDipStart = T + D * 0.25
    const midDipEnd = T + D * 0.75
    const tl = {
      type: tr.type,
      outStart: tr.outStart,
      bars,
      beatsPerBar: tr.beatsPerBar || 4,
      loopOut: tr.loopOut || null,
      stemMode: tr.stemMode || null,
      endAt: round(T + D),
      a: {
        fader: [[T, 1], ...powerCurve(T + D / 2, T + D, 1, 0)],
        bass: [
          [T, 0],
          [swapAt, 0],
          [swapAt + SWAP_SECONDS, BASS_CUT_DB],
        ],
        mid: [
          [T, 0],
          [midDipStart, 0],
          [swapAt, MID_CARVE_DB],
          [T + D, MID_CARVE_DB],
        ],
        high: [
          [T, 0],
          [swapAt, 0],
          [T + D, HIGH_CUT_DB],
        ],
      },
      b: {
        ...b,
        startAt: T,
        fader: powerCurve(T, T + D / 2, 0, 1),
        bass: [
          [T, BASS_CUT_DB],
          [swapAt, BASS_CUT_DB],
          [swapAt + SWAP_SECONDS, 0],
        ],
        mid: [
          [T, MID_CARVE_DB],
          [swapAt, MID_CARVE_DB],
          [midDipEnd, 0],
        ],
        high: [
          [T, HIGH_CUT_DB],
          [swapAt, 0],
        ],
      },
    }
    if (tr.type === 'stem_blend') {
      if (tr.stemMode === 'vocal_mute') {
        tl.stems = {
          aVocals: [
            [T, 1],
            [T + D * 0.2, 0],
          ],
          aInst: [[T, 1], ...powerCurve(T + D / 2, T + D, 1, 0)],
          bVocals: [
            [T, 0],
            [swapAt, 0],
            [swapAt + bar, 1],
          ],
          bInst: powerCurve(T, T + D / 2, 0, 1),
        }
      } else {
        // vocal_carry: A's vocals ride smoothly over B's incoming groove while A's instrumental fades out.
        tl.stems = {
          aVocals: [
            [T, 1],
            [T + D * 0.75, 1],
            [T + D, 0],
          ],
          aInst: powerCurve(T, swapAt, 1, 0),
          bVocals: [
            [T, 0],
            [T + D * 0.75, 0],
            [T + D, 1],
          ],
          bInst: powerCurve(T, T + D / 2, 0, 1),
        }
      }
    }
    return tl
  }

  if (tr.type === 'filter') {
    // Beatmatched resonant filter sweep: A sweeps HPF upward to thin out while B opens LPF + swaps bass in.
    const bars = tr.bars || 1
    const bar = D / bars
    const swapAt = T + Math.round(bars * (tr.bassSwapAt ?? 0.5)) * bar
    return {
      type: 'filter',
      outStart: tr.outStart,
      bars,
      beatsPerBar: tr.beatsPerBar || 4,
      loopOut: tr.loopOut || null,
      endAt: round(T + D),
      a: {
        fader: [[T, 1], ...powerCurve(T + D * 0.55, T + D, 1, 0)],
        bass: [
          [T, 0],
          [swapAt, 0],
          [swapAt + SWAP_SECONDS, BASS_CUT_DB],
        ],
        sweepType: 'highpass',
        sweepQ: 1.2,
        sweepFreq: [
          [T, FILTER_BYPASS_HPF],
          [T + D * 0.8, 2400],
          [T + D, 4800],
        ],
      },
      b: {
        ...b,
        startAt: T,
        fader: powerCurve(T, T + D * 0.45, 0, 1),
        bass: [
          [T, BASS_CUT_DB],
          [swapAt, BASS_CUT_DB],
          [swapAt + SWAP_SECONDS, 0],
        ],
        sweepType: 'lowpass',
        sweepQ: 0.9,
        sweepFreq: [
          [T, 900],
          [swapAt, 12000],
          [T + D, FILTER_BYPASS_LPF],
        ],
      },
    }
  }

  if (tr.type === 'reverb') {
    // Reverb wash exit: A sends its last phrase into the stereo hall reverb while fading dry out; B enters cleanly.
    const bars = tr.bars || 2
    const bpb = tr.beatsPerBar || 4
    const beat = D > 0 ? D / (bars * bpb) : 0.5
    const dryFadeEnd = T + Math.min(D * 0.45, 2 * beat)
    const startAt = T + D / 2
    return {
      type: 'reverb',
      outStart: tr.outStart,
      endAt: round(T + D),
      a: {
        fader: [
          [T, 1],
          [dryFadeEnd, 0],
        ],
        bass: [[T, 0]],
        reverbSend: [
          [Math.max(0, T - beat), 0],
          [T, 0.85],
          [dryFadeEnd, 0.85],
          [dryFadeEnd + 0.05, 0],
        ],
      },
      b: {
        ...b,
        rate: 1,
        semitones: 0,
        startAt,
        fader: [
          [startAt, 0],
          [startAt + CUT_SECONDS, 1],
        ],
        bass: [[startAt, 0]],
      },
    }
  }

  if (tr.type === 'echo') {
    // The last beat before the cut goes into the echo; A is cut on the downbeat and its echo dies away while
    // B comes in a bar later at full level.
    const beat = (tr.echoBeat || 0.5) / rateA
    const startAt = T + D / 2
    return {
      type: 'echo',
      outStart: tr.outStart,
      endAt: round(T + D),
      echoDelay: beat,
      a: {
        fader: [
          [T, 1],
          [T + CUT_SECONDS, 0],
        ],
        bass: [[T, 0]],
        send: [
          [T - beat, 0],
          [T - beat + 0.005, 1],
          [T + CUT_SECONDS, 1],
          [T + CUT_SECONDS * 2, 0],
        ],
        feedback: [
          [T - beat, 0.55],
          [startAt, 0.55],
          [T + D, 0],
        ],
      },
      b: {
        ...b,
        rate: 1,
        semitones: 0,
        startAt,
        fader: [
          [startAt, 0],
          [startAt + 0.01, 1],
        ],
        bass: [[startAt, 0]],
      },
    }
  }

  if (tr.type === 'cut') {
    // Phrase-aligned hard cut on the exact downbeat, smoothed over 30 ms to prevent clicks.
    return {
      type: 'cut',
      outStart: tr.outStart,
      endAt: round(T + CUT_SECONDS),
      a: {
        fader: [
          [T, 1],
          [T + CUT_SECONDS, 0],
        ],
        bass: [[T, 0]],
      },
      b: {
        ...b,
        rate: 1,
        semitones: 0,
        startAt: T,
        fader: [
          [T, 0],
          [T + CUT_SECONDS, 1],
        ],
        bass: [[T, 0]],
      },
    }
  }

  // A long crossfade, for songs without a beat to match, with a subtle outgoing LPF tuck.
  return {
    type: 'fade',
    outStart: tr.outStart,
    endAt: round(T + D),
    a: {
      fader: powerCurve(T, T + D, 1, 0),
      bass: [[T, 0]],
      sweepType: 'lowpass',
      sweepQ: 0.7,
      sweepFreq: [
        [T, FILTER_BYPASS_LPF],
        [T + D, 3200],
      ],
    },
    b: {
      ...b,
      rate: 1,
      semitones: 0,
      startAt: T,
      fader: powerCurve(T, T + D, 0, 1),
      bass: [[T, 0]],
    },
  }
}

// Applies a linear automation lane to an AudioParam: cancels what was scheduled from the first point on, then sets and ramps.
export const applyLane = (param, lane) => {
  if (!param || !lane || lane.length === 0) return
  const [t0, v0] = lane[0]
  param.cancelScheduledValues(t0)
  param.setValueAtTime(v0, t0)
  for (let i = 1; i < lane.length; i++) {
    const [t, v] = lane[i]
    param.linearRampToValueAtTime(v, t)
  }
}

// Applies an exponential automation lane (e.g. filter cutoff frequency in Hz); falls back to linear if unsupported.
export const applyExpLane = (param, lane) => {
  if (!param || !lane || lane.length === 0) return
  const safe = (v) => Math.max(20, v)
  const [t0, v0] = lane[0]
  param.cancelScheduledValues(t0)
  param.setValueAtTime(safe(v0), t0)
  for (let i = 1; i < lane.length; i++) {
    const [t, v] = lane[i]
    if (typeof param.exponentialRampToValueAtTime === 'function') {
      param.exponentialRampToValueAtTime(safe(v), t)
    } else {
      param.linearRampToValueAtTime(safe(v), t)
    }
  }
}

// The gain that brings a song measured at `lufs` to the mix level. Loud masters come down; quiet ones go up by
// at most a little, so blends between them stay level without clipping.
export const TARGET_LUFS = -14
export const levelFor = (lufs) => {
  if (!Number.isFinite(lufs)) return 10 ** (-4 / 20)
  const db = Math.max(-12, Math.min(3, TARGET_LUFS - lufs))
  return 10 ** (db / 20)
}
