import { describe, expect, it } from 'vitest'
import {
  MIN_DRUM_REF_LEVEL,
  MIN_DUCK_GAIN,
  computeEnvelopeRefLevel,
  createEnvelopeFollowerProcessor,
} from './sidechain'

const RATE = 44100

// Synthesizes a 4-on-the-floor kick drum buffer (120 BPM = 0.5 s per beat) with exponential punchy transients.
const makeDrumBuffer = (seconds = 4, peak = 0.8) => {
  const length = Math.round(seconds * RATE)
  const left = new Float32Array(length)
  const right = new Float32Array(length)
  const beatSamples = Math.round(0.5 * RATE)
  const hitSamples = Math.round(0.08 * RATE)
  for (let start = 0; start < length; start += beatSamples) {
    for (let i = 0; i < hitSamples && start + i < length; i++) {
      const t = i / RATE
      const env = peak * Math.exp(-t / 0.025)
      const val = env * Math.sin(2 * Math.PI * 65 * t)
      left[start + i] = val
      right[start + i] = val
    }
  }
  return {
    numberOfChannels: 2,
    sampleRate: RATE,
    length,
    duration: seconds,
    getChannelData: (c) => (c === 0 ? left : right),
  }
}

describe('sidechain envelope follower', () => {
  it('computes a consistent 97th-percentile reference level for drum hits and rejects silence', () => {
    const drums = makeDrumBuffer(4, 0.8)
    const ref = computeEnvelopeRefLevel(drums, 0, 4)
    expect(ref).toBeGreaterThan(MIN_DRUM_REF_LEVEL)
    expect(ref).toBeLessThan(0.8)

    // Quiet/silent clip returns near-zero below MIN_DRUM_REF_LEVEL.
    const quiet = makeDrumBuffer(2, 0.001)
    expect(computeEnvelopeRefLevel(quiet, 0, 2)).toBeLessThan(
      MIN_DRUM_REF_LEVEL,
    )
    expect(computeEnvelopeRefLevel(null, 0, 2)).toBe(0)
  })

  it('pumps quickly on drum transients, breathes smoothly on release, and obeys depth + gain floor', () => {
    const drums = makeDrumBuffer(1, 0.8)
    const refLevel = computeEnvelopeRefLevel(drums, 0, 1)
    const dsp = createEnvelopeFollowerProcessor({ sampleRate: RATE, refLevel })

    const ch0 = drums.getChannelData(0)
    const ch1 = drums.getChannelData(1)
    const block = 128
    const out = new Float32Array(block)

    // With depth = 0 (start of ramp-in), modulation offset is strictly 0 even during a kick hit.
    const zeroDepth = new Float32Array([0])
    dsp.processBlock(
      [ch0.subarray(0, block), ch1.subarray(0, block)],
      out,
      zeroDepth,
    )
    expect(Math.max(...out.map(Math.abs))).toBe(0)

    // Run full 0.5 s beat at depth = 0.75: strong duck near kick (first 40 ms), recovery before next beat (400 ms).
    const fresh = createEnvelopeFollowerProcessor({
      sampleRate: RATE,
      refLevel,
    })
    const fullDepth = new Float32Array([0.75])
    const history = new Float32Array(Math.round(0.45 * RATE))
    for (let i = 0; i + block <= history.length; i += block) {
      const subOut = history.subarray(i, i + block)
      fresh.processBlock(
        [ch0.subarray(i, i + block), ch1.subarray(i, i + block)],
        subOut,
        fullDepth,
      )
    }

    const peakDuck = Math.min(...history.subarray(0, Math.round(0.06 * RATE)))
    const lateRecover = history[Math.round(0.4 * RATE)]
    // Strong ducking (gain dips well below 0.5 -> offset below -0.5).
    expect(peakDuck).toBeLessThan(-0.5)
    // Smooth release recovers back close to 0 (gain near 1.0) before the next beat.
    expect(lateRecover).toBeGreaterThan(-0.12)
    expect(lateRecover).toBeLessThanOrEqual(0)

    // Clamps gain at MIN_DUCK_GAIN even under extreme signal + high depth.
    const hot = new Float32Array(block).fill(5.0)
    const extremeOut = new Float32Array(block)
    for (let k = 0; k < 20; k++) {
      fresh.processBlock([hot, hot], extremeOut, new Float32Array([0.95]))
    }
    expect(extremeOut[block - 1]).toBeCloseTo(MIN_DUCK_GAIN - 1, 5)
  })

  it('guards against non-finite input samples and empty inputs without NaN', () => {
    const dsp = createEnvelopeFollowerProcessor({
      sampleRate: RATE,
      refLevel: 0.2,
    })
    const bad = new Float32Array(128).fill(Number.NaN)
    const out = new Float32Array(128)
    dsp.processBlock([bad], out, new Float32Array([0.8]))
    expect(
      out.every((v) => Number.isFinite(v) && v <= 0 && v >= MIN_DUCK_GAIN - 1),
    ).toBe(true)

    // Empty input decays cleanly without throwing.
    dsp.processBlock([], out, new Float32Array([0.8]))
    expect(out.every((v) => Number.isFinite(v) && v === 0)).toBe(true)
  })
})
