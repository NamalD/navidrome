import { describe, expect, it } from 'vitest'
import {
  BASS_CUT_DB,
  FILTER_BYPASS_HPF,
  FILTER_BYPASS_LPF,
  HIGH_CUT_DB,
  MID_CARVE_DB,
  TARGET_LUFS,
  applyExpLane,
  applyLane,
  duckBaseFader,
  duckDepthLane,
  levelFor,
  transitionTimeline,
} from './timeline'

const blend = {
  type: 'blend',
  outStart: 200,
  outEnd: 232, // 16 bars at 120 BPM
  inStart: 0.4,
  bars: 16,
  beatsPerBar: 4,
  rate: 1.02,
  semitones: -1,
  bassSwapAt: 0.5,
}

const valueAt = (lane, t) => {
  let v = lane[0][1]
  for (let i = 1; i < lane.length; i++) {
    const [t0, v0] = lane[i - 1]
    const [t1, v1] = lane[i]
    if (t >= t1) v = v1
    else if (t > t0) return v0 + ((t - t0) / (t1 - t0)) * (v1 - v0)
  }
  return v
}

describe('transitionTimeline', () => {
  it('starts the next song on the downbeat and swaps the bass on a bar line', () => {
    const tl = transitionTimeline(blend, { outStartAt: 50, rateA: 1 })
    expect(tl.b).toMatchObject({
      startAt: 50,
      input: 0.4,
      rate: 1.02,
      semitones: -1,
    })
    expect(tl.endAt).toBe(82)
    // B rises over the first half while A holds, then A goes over the second.
    expect(valueAt(tl.b.fader, 50)).toBe(0)
    expect(valueAt(tl.b.fader, 66)).toBeCloseTo(1)
    expect(valueAt(tl.a.fader, 66)).toBe(1)
    expect(valueAt(tl.a.fader, 82)).toBeCloseTo(0)
    // Bass: B's cut until bar 8 (16 s in), then A's.
    expect(valueAt(tl.b.bass, 65.9)).toBe(BASS_CUT_DB)
    expect(valueAt(tl.b.bass, 66.1)).toBe(0)
    expect(valueAt(tl.a.bass, 65.9)).toBe(0)
    expect(valueAt(tl.a.bass, 66.1)).toBe(BASS_CUT_DB)
  })

  it("keeps both faders' power about constant", () => {
    const tl = transitionTimeline(
      { ...blend, type: 'fade', outEnd: 212 },
      { outStartAt: 0 },
    )
    for (let t = 0; t <= 12; t += 1.5) {
      const a = valueAt(tl.a.fader, t)
      const b = valueAt(tl.b.fader, t)
      expect(a * a + b * b).toBeGreaterThan(0.95)
      expect(a * a + b * b).toBeLessThan(1.05)
    }
  })

  it('times everything in A by its playback rate', () => {
    const tl = transitionTimeline(blend, { outStartAt: 10, rateA: 0.8 })
    expect(tl.endAt).toBe(10 + 32 / 0.8)
  })

  it('echoes the last beat out and brings the next song in two beats later over the tail', () => {
    const tl = transitionTimeline(
      {
        type: 'echo',
        outStart: 100,
        outEnd: 104,
        inStart: 0.2,
        bars: 2,
        rate: 1,
        echoBeat: 0.5,
      },
      { outStartAt: 20 },
    )
    expect(tl.echoDelay).toBe(0.5)
    expect(valueAt(tl.a.send, 19.4)).toBe(0)
    expect(valueAt(tl.a.send, 19.8)).toBeCloseTo(0.85)
    expect(valueAt(tl.a.send, 20.1)).toBe(0)
    expect(valueAt(tl.a.fader, 20.1)).toBeGreaterThan(0)
    expect(valueAt(tl.a.fader, 20.3)).toBe(0)
    expect(tl.b.startAt).toBe(21)
    expect(valueAt(tl.b.fader, 21.1)).toBeLessThan(1)
    expect(valueAt(tl.b.fader, 21.3)).toBe(1)
    expect(valueAt(tl.a.feedback, 24)).toBe(0)
  })

  it('includes 3-band EQ mid carve and high-shelf handoff on blends', () => {
    const tl = transitionTimeline(blend, { outStartAt: 50, rateA: 1 })
    expect(valueAt(tl.a.mid, 50)).toBe(0)
    expect(valueAt(tl.a.mid, 66)).toBe(MID_CARVE_DB)
    expect(valueAt(tl.b.mid, 50)).toBe(MID_CARVE_DB)
    expect(valueAt(tl.b.mid, 74)).toBe(0)
    expect(valueAt(tl.a.high, 82)).toBe(HIGH_CUT_DB)
    expect(valueAt(tl.b.high, 50)).toBe(HIGH_CUT_DB)
    expect(valueAt(tl.b.high, 66)).toBe(0)
  })

  it('sweeps HPF out on A and opens LPF on B for filter transitions', () => {
    const tl = transitionTimeline(
      { ...blend, type: 'filter', filterDir: 'hpf_out' },
      { outStartAt: 50, rateA: 1 },
    )
    expect(tl.a.sweepType).toBe('highpass')
    expect(tl.a.sweepFreq[0][1]).toBe(FILTER_BYPASS_HPF)
    expect(tl.a.sweepFreq.at(-1)[1]).toBeGreaterThan(2000)
    expect(tl.b.sweepType).toBe('lowpass')
    expect(tl.b.sweepFreq.at(-1)[1]).toBe(FILTER_BYPASS_LPF)
  })

  it('washes A into reverb and enters B cleanly at native rate/key for reverb transitions', () => {
    const tl = transitionTimeline(
      {
        type: 'reverb',
        outStart: 100,
        outEnd: 104,
        inStart: 0.5,
        bars: 2,
        beatsPerBar: 4,
        rate: 1.05,
        semitones: 1,
        reverbSeconds: 3.5,
      },
      { outStartAt: 20, rateA: 1 },
    )
    expect(tl.b.rate).toBe(1)
    expect(tl.b.semitones).toBe(0)
    expect(tl.a.reverbSend.some(([, v]) => v > 0.5 && v <= 0.7)).toBe(true)
    expect(valueAt(tl.a.fader, 20.5)).toBeGreaterThan(0.5)
    expect(valueAt(tl.a.fader, 21.5)).toBe(0)
    expect(tl.b.startAt).toBeCloseTo(21)
    expect(valueAt(tl.b.fader, 21.1)).toBeLessThan(0.8)
    expect(valueAt(tl.b.fader, 21.5)).toBeCloseTo(1)
  })

  it('executes phrase-aligned hard cuts with a short de-click swap', () => {
    const tl = transitionTimeline(
      { type: 'cut', outStart: 100, outEnd: 100, inStart: 8, rate: 1 },
      { outStartAt: 40, rateA: 1 },
    )
    expect(tl.b.startAt).toBe(40)
    expect(tl.endAt).toBeCloseTo(40.03)
    expect(valueAt(tl.a.fader, 40.03)).toBe(0)
    expect(valueAt(tl.b.fader, 40.03)).toBe(1)
  })

  it('generates vocal_carry and vocal_mute stem lanes for stem_blend', () => {
    const carry = transitionTimeline(
      { ...blend, type: 'stem_blend', stemMode: 'vocal_carry' },
      { outStartAt: 50, rateA: 1 },
    )
    expect(valueAt(carry.stems.aVocals, 70)).toBe(1)
    expect(valueAt(carry.stems.aInst, 66)).toBeCloseTo(0)

    const mute = transitionTimeline(
      { ...blend, type: 'stem_blend', stemMode: 'vocal_mute' },
      { outStartAt: 50, rateA: 1 },
    )
    expect(valueAt(mute.stems.aVocals, 60)).toBe(0)

    const tease = transitionTimeline(
      { ...blend, type: 'stem_blend', stemMode: 'vocal_tease' },
      { outStartAt: 50, rateA: 1 },
    )
    expect(valueAt(tease.stems.bVocals, 55)).toBeCloseTo(1)
    expect(valueAt(tease.stems.bInst, 55)).toBe(0)
    expect(valueAt(tease.stems.bInst, 70)).toBeCloseTo(1)
  })

  it('generates gradual beat-synced sidechain pumping automation for duck transitions', () => {
    const tl = transitionTimeline(
      {
        ...blend,
        type: 'duck',
        outEnd: 216, // 8 bars at 120 BPM
        bars: 8,
        duckDepth: 0.75,
      },
      { outStartAt: 50, rateA: 1 },
    )
    expect(tl.type).toBe('duck')
    expect(tl.a.fader.length).toBeGreaterThan(32)
    // Beat 0 starts smoothly without an abrupt chop; mid-transition pumps deeply on every beat.
    expect(valueAt(tl.a.fader, 50.03)).toBeGreaterThan(0.95)
    // Mid-transition (beat 18 = 59.0s, past full ramp-in): dips deeply right after the beat, then recovers.
    const midDip = valueAt(tl.a.fader, 59.02)
    const midRecover = valueAt(tl.a.fader, 59.35)
    expect(midDip).toBeLessThan(0.4)
    expect(midRecover).toBeGreaterThan(midDip)
    expect(valueAt(tl.a.fader, 66)).toBe(0)
  })

  it('generates smooth base fader and organic ramp-in depth lane for real drum-stem sidechain ducking', () => {
    const base = duckBaseFader(50, 66)
    expect(valueAt(base, 50)).toBe(1)
    expect(valueAt(base, 58)).toBe(1)
    expect(valueAt(base, 62)).toBeCloseTo(Math.SQRT1_2, 2)
    expect(valueAt(base, 66)).toBeCloseTo(0, 5)

    const depth = duckDepthLane(50, 66, 0.78)
    expect(valueAt(depth, 50)).toBe(0)
    // Gentle early ramp-in (20% into transition -> well below half depth).
    expect(valueAt(depth, 53.2)).toBeGreaterThan(0.05)
    expect(valueAt(depth, 53.2)).toBeLessThan(0.35)
    // Reaches full depth by 55% of transition (58.8s) and holds through handover (66s).
    expect(valueAt(depth, 58.8)).toBeCloseTo(0.78, 3)
    expect(valueAt(depth, 66)).toBeCloseTo(0.78, 3)
    expect(valueAt(depth, 66.02)).toBe(0)
  })

  it('glides bass and incoming fader gradually when softBassSwap is set', () => {
    const tl = transitionTimeline(
      { ...blend, softBassSwap: true },
      { outStartAt: 50, rateA: 1 },
    )
    // At 50ms after swapAt (66.05), soft swap has barely begun instead of hitting -40 dB immediately.
    expect(valueAt(tl.a.bass, 66.05)).toBeGreaterThan(-5)
    expect(valueAt(tl.a.bass, 68.0)).toBeCloseTo(BASS_CUT_DB / 2, 0)
    expect(valueAt(tl.a.bass, 70.0)).toBe(BASS_CUT_DB)
    // Incoming fader opens over 70% of the blend instead of 50%.
    expect(valueAt(tl.b.fader, 66.0)).toBeLessThan(0.95)
    expect(valueAt(tl.b.fader, 72.4)).toBeCloseTo(1, 2)

    const softFilter = transitionTimeline(
      { ...blend, type: 'filter', softBassSwap: true },
      { outStartAt: 50, rateA: 1 },
    )
    const clubFilter = transitionTimeline(
      { ...blend, type: 'filter', softBassSwap: false },
      { outStartAt: 50, rateA: 1 },
    )
    expect(softFilter.a.sweepQ).toBeLessThan(clubFilter.a.sweepQ)
    expect(valueAt(softFilter.b.fader, 62.8)).toBeLessThan(
      valueAt(clubFilter.b.fader, 62.8),
    )
  })
})

describe('applyExpLane', () => {
  it('uses exponentialRampToValueAtTime clamped to >= 20 Hz', () => {
    const calls = []
    const param = {
      cancelScheduledValues: (t) => calls.push(['cancel', t]),
      setValueAtTime: (v, t) => calls.push(['set', v, t]),
      exponentialRampToValueAtTime: (v, t) => calls.push(['exp', v, t]),
    }
    applyExpLane(param, [
      [1, 10],
      [5, 2400],
    ])
    expect(calls).toEqual([
      ['cancel', 1],
      ['set', 20, 1],
      ['exp', 2400, 5],
    ])
  })
})

describe('applyLane', () => {
  it('sets the first point and ramps to the rest', () => {
    const calls = []
    const param = {
      cancelScheduledValues: (t) => calls.push(['cancel', t]),
      setValueAtTime: (v, t) => calls.push(['set', v, t]),
      linearRampToValueAtTime: (v, t) => calls.push(['ramp', v, t]),
    }
    applyLane(param, [
      [1, 0],
      [2, 1],
    ])
    expect(calls).toEqual([
      ['cancel', 1],
      ['set', 0, 1],
      ['ramp', 1, 2],
    ])
  })
})

describe('levelFor', () => {
  it('brings songs to the target loudness, boosting quiet ones only a little', () => {
    expect(levelFor(TARGET_LUFS)).toBe(1)
    expect(levelFor(-8)).toBeCloseTo(10 ** (-6 / 20))
    expect(levelFor(-30)).toBeCloseTo(10 ** (3 / 20))
    expect(levelFor(undefined)).toBeLessThan(1)
  })
})
