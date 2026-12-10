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
    const val =
      i === 0
        ? from
        : i === CURVE_POINTS
          ? to
          : from < to
            ? Math.sin((x * Math.PI) / 2)
            : Math.cos((x * Math.PI) / 2)
    points.push([t0 + x * (t1 - t0), val])
  }
  return points
}

const round = (x) => Math.round(x * 1e6) / 1e6

// Smooth base fader lane for Track A when real drum-stem sidechain ducking drives `duckGain` directly:
// holds full level across the first half while sidechain depth ramps in, then glides cleanly out on an
// equal-power curve over the second half.
export const duckBaseFader = (startT, endAt) => {
  const mid = startT + Math.max(0, endAt - startT) * 0.5
  return [
    [round(startT), 1],
    ...powerCurve(mid, endAt, 1, 0).map(([t, v]) => [round(t), round(v)]),
  ]
}

// Smooth sidechain depth automation lane for the real-time drum envelope follower AudioWorklet:
// ramps organically from 0 to `depth` across the first 55% of the transition (matching Showcase 2B/3),
// holds through handover, and resets to 0 right after `endAt`.
export const duckDepthLane = (startT, endAt, depth = 0.72) => {
  const d = Math.max(0, endAt - startT)
  const rampEnd = startT + d * 0.55
  const clamped = Math.max(0.25, Math.min(0.9, depth))
  const points = [[round(startT), 0]]
  for (let i = 1; i <= CURVE_POINTS; i++) {
    const x = i / CURVE_POINTS
    points.push([
      round(startT + x * (rampEnd - startT)),
      round(clamped * Math.pow(x, 1.5)),
    ])
  }
  points.push([round(endAt), round(clamped)])
  points.push([round(endAt + 0.02), 0])
  return points
}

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
    // Use a gentle 2-bar bass glide when B enters with a sparse/ambient intro; crisp 20 ms swap for full-beat kicks.
    const swapDur = tr.softBassSwap ? Math.min(D * 0.4, 2 * bar) : SWAP_SECONDS
    const swapEnd = Math.min(T + D, swapAt + swapDur)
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
          [swapEnd, BASS_CUT_DB],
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
        fader: powerCurve(T, T + D * (tr.softBassSwap ? 0.7 : 0.5), 0, 1),
        bass: [
          [T, BASS_CUT_DB],
          [swapAt, BASS_CUT_DB],
          [swapEnd, 0],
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
      } else if (tr.stemMode === 'vocal_tease') {
        // vocal_tease: B's isolated intro vocals enter early over A's outgoing groove before B's beat drops at swapAt.
        const teaseEnd = T + Math.min(D * 0.25, bar * 2)
        const instStart = Math.max(T, swapAt - bar)
        const instEnd = Math.min(T + D, swapAt + bar * 0.5)
        tl.stems = {
          aVocals: [
            [T, 1],
            [T + D * 0.15, 0],
          ],
          aInst: [[T, 1], ...powerCurve(swapAt, T + D, 1, 0)],
          bVocals: [
            [T, 0],
            [teaseEnd, 1],
            [T + D, 1],
          ],
          bInst: [[T, 0], ...powerCurve(instStart, instEnd, 0, 1)],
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

  if (tr.type === 'duck') {
    // Rhythmic sidechain ducking: A pumps down on every beat as B enters, carving space for B's transients
    // before handing over cleanly at the bass swap.
    const bars = tr.bars || 4
    const bpb = tr.beatsPerBar || 4
    const bar = D / bars
    const beat = bar / bpb
    const swapAt = T + Math.round(bars * (tr.bassSwapAt ?? 0.5)) * bar
    const depth = Math.max(0.25, Math.min(0.9, tr.duckDepth ?? 0.72))
    const totalBeats = Math.max(1, Math.round(bars * bpb))
    const duckFader = [[T, 1]]
    for (let i = 0; i < totalBeats; i++) {
      const bt = T + i * beat
      const frac = i / totalBeats
      // Overall envelope holds near 1 in the first half, then glides smoothly to 0 in the second half.
      const env = frac < 0.5 ? 1 : Math.cos(((frac - 0.5) * 2 * Math.PI) / 2)
      // Gradually introduce ducking from 0% on beat 0 up to full depth by 55% of the transition so the pump
      // glides in organically as B's drums rise instead of chopping harshly at beat 1.
      const rampIn = Math.pow(Math.min(1, frac / 0.55), 1.6)
      const activeDepth = depth * rampIn
      const trough = Math.max(0.02, env * (1 - activeDepth))
      // Ease attack from a soft 55 ms swell down to a crisp 18 ms sidechain transient as depth builds.
      const attack = Math.min(beat * 0.16, 0.055 - 0.037 * rampIn)
      const release = Math.min(beat * 0.65, beat - attack)
      if (bt > T) duckFader.push([round(bt), round(env)])
      if (activeDepth > 0.02) {
        duckFader.push([round(bt + attack), round(trough)])
      }
      const nextEnv =
        (i + 1) / totalBeats < 0.5
          ? 1
          : Math.cos((((i + 1) / totalBeats - 0.5) * 2 * Math.PI) / 2)
      duckFader.push([round(bt + attack + release), round(nextEnv)])
    }
    duckFader.push([round(T + D), 0])

    return {
      type: 'duck',
      outStart: tr.outStart,
      bars,
      beatsPerBar: bpb,
      loopOut: tr.loopOut || null,
      duckDepth: depth,
      endAt: round(T + D),
      a: {
        fader: duckFader,
        bass: [
          [T, 0],
          [swapAt, 0],
          [swapAt + SWAP_SECONDS, BASS_CUT_DB],
        ],
        mid: [
          [T, 0],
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
        fader: powerCurve(T, T + D * 0.4, 0, 1),
        bass: [
          [T, BASS_CUT_DB],
          [swapAt, BASS_CUT_DB],
          [swapAt + SWAP_SECONDS, 0],
        ],
        mid: [
          [T, MID_CARVE_DB * 0.5],
          [swapAt, 0],
        ],
        high: [
          [T, HIGH_CUT_DB * 0.5],
          [swapAt, 0],
        ],
      },
    }
  }

  if (tr.type === 'filter') {
    // Beatmatched resonant filter sweep: A sweeps HPF upward to thin out while B opens LPF + swaps bass in.
    const bars = tr.bars || 1
    const bar = D / bars
    const swapAt = T + Math.round(bars * (tr.bassSwapAt ?? 0.5)) * bar
    const swapDur = tr.softBassSwap ? Math.min(D * 0.4, 2 * bar) : SWAP_SECONDS
    const swapEnd = Math.min(T + D, swapAt + swapDur)
    return {
      type: 'filter',
      outStart: tr.outStart,
      bars,
      beatsPerBar: tr.beatsPerBar || 4,
      loopOut: tr.loopOut || null,
      endAt: round(T + D),
      a: {
        fader: [
          [T, 1],
          ...powerCurve(T + D * (tr.softBassSwap ? 0.6 : 0.55), T + D, 1, 0),
        ],
        bass: [
          [T, 0],
          [swapAt, 0],
          [swapEnd, BASS_CUT_DB],
        ],
        sweepType: 'highpass',
        sweepQ: tr.softBassSwap ? 0.85 : 1.5,
        sweepFreq: tr.softBassSwap
          ? [
              [T, FILTER_BYPASS_HPF],
              [T + D * 0.75, 900],
              [T + D, 1800],
            ]
          : [
              [T, FILTER_BYPASS_HPF],
              [T + D * 0.8, 2400],
              [T + D, 4800],
            ],
      },
      b: {
        ...b,
        startAt: T,
        // Quieter/ambient entries glide in gradually over 70% of the sweep; energetic club tracks open faster.
        fader: powerCurve(T, T + D * (tr.softBassSwap ? 0.7 : 0.4), 0, 1),
        bass: [
          [T, BASS_CUT_DB],
          [swapAt, BASS_CUT_DB],
          [swapEnd, 0],
        ],
        sweepType: 'lowpass',
        sweepQ: tr.softBassSwap ? 0.7 : 1.1,
        sweepFreq: tr.softBassSwap
          ? [
              [T, 1400],
              [swapAt, 8000],
              [T + D, FILTER_BYPASS_LPF],
            ]
          : [
              [T, 900],
              [swapAt, 12000],
              [T + D, FILTER_BYPASS_LPF],
            ],
      },
    }
  }

  if (tr.type === 'reverb') {
    // Reverb wash exit: A sends its last phrase into the stereo hall reverb while easing dry out smoothly on an
    // equal-power curve; B enters under the warm tail after ~2 beats with a gentle ramp so the handover never slams.
    const bars = tr.bars || 2
    const bpb = tr.beatsPerBar || 4
    const beat = D > 0 ? D / (bars * bpb) : 0.5
    const dryFadeEnd = T + Math.min(D * 0.55, Math.max(1.4, 3 * beat))
    const startAt = T + Math.min(D * 0.38, 2 * beat)
    const inFade = Math.min(D * 0.25, Math.max(0.35, beat))
    return {
      type: 'reverb',
      outStart: tr.outStart,
      endAt: round(T + D),
      a: {
        fader: powerCurve(T, dryFadeEnd, 1, 0),
        bass: [[T, 0]],
        reverbSend: [
          [Math.max(0, T - beat), 0],
          [T, 0.65],
          [dryFadeEnd, 0.65],
          [dryFadeEnd + 0.15, 0],
        ],
      },
      b: {
        ...b,
        rate: 1,
        semitones: 0,
        startAt,
        fader: powerCurve(startAt, startAt + inFade, 0, 1),
        bass: [[startAt, 0]],
      },
    }
  }

  if (tr.type === 'echo') {
    // The last beat before the cut feeds a warm band-passed echo; A fades dry smoothly over half a beat into the
    // echo tail while B enters 2 beats later with a gentle ramp so the handover never feels abruptly chopped.
    const beat = (tr.echoBeat || 0.5) / rateA
    const startAt = T + Math.min(D / 2, 2 * beat)
    const dryFade = Math.min(0.25, beat * 0.5)
    return {
      type: 'echo',
      outStart: tr.outStart,
      endAt: round(T + D),
      echoDelay: beat,
      a: {
        fader: [
          [T, 1],
          [round(T + dryFade), 0],
        ],
        bass: [[T, 0]],
        send: [
          [T - beat, 0],
          [T - beat + 0.01, 0.85],
          [T + CUT_SECONDS, 0.85],
          [T + CUT_SECONDS * 2, 0],
        ],
        feedback: [
          [T - beat, 0.56],
          [startAt, 0.56],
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
          [round(startAt + dryFade), 1],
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
