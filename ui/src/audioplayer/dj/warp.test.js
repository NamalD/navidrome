import { describe, expect, it } from 'vitest'
import {
  barPhase,
  barStart,
  beatWarp,
  fitGrid,
  gridBeat,
  nearestIndex,
} from './warp'

// Beats at `bpm` from `start`, `count` of them; `wander(i)` adds an offset to beat i.
const grid = (bpm, count, start = 0, wander = () => 0) =>
  Array.from({ length: count }, (_, i) => start + (i * 60) / bpm + wander(i))

// What beat_this writes: times rounded to its 20 ms frames.
const frames = (beats) => beats.map((b) => Math.round(b * 50) / 50)

const T = 100 // context time of A's outStart
const setup = (aBeats, bBeats, { rateA = 1, rateB = 1, bars = 8 } = {}) => {
  const outStart = aBeats[64]
  const aTimeOf = (x) => T + (x - outStart) / rateA
  const endAt = aTimeOf(aBeats[64 + bars * 4])
  return {
    aBeats,
    bBeats,
    outStart,
    inStart: bBeats[0],
    endAt,
    aTimeOf,
    rateA,
    rateB,
  }
}

// Where B's song time `x` plays, by the warp's first segment.
const playAt = (warp, x) => warp[0].t + (x - warp[0].input) / warp[0].rate

describe('fitGrid', () => {
  it('finds the period and phase through frame-rounded beats to well under a frame', () => {
    const g = fitGrid(frames(grid(139.97, 200, 0.013)), 10, 60)
    expect(g.period).toBeCloseTo(60 / 139.97, 4)
    expect(
      Math.abs(
        gridBeat(g, 30) -
          (0.013 + Math.round((30 - 0.013) / g.period) * g.period),
      ),
    ).toBeLessThan(0.003)
  })

  it('ignores missing beats, extra beats and a stretch on the off-beat', () => {
    const beats = frames(grid(140, 200)).filter((_, i) => i % 9 !== 4)
    beats.push(20.11, 25.5)
    for (let i = 0; i < beats.length; i++)
      if (beats[i] > 40 && beats[i] < 50) beats[i] += 60 / 280
    beats.sort((a, b) => a - b)
    const g = fitGrid(beats, 0, 80)
    expect(g.period).toBeCloseTo(60 / 140, 4)
    expect(Math.abs(gridBeat(g, 30.1) - 30)).toBeLessThan(0.003)
  })

  it('goes by the phase most beats agree on', () => {
    const beats = grid(140, 140, 0.1).map((x) => (x < 11 ? x + 30 / 140 : x))
    const g = fitGrid(beats, 0, 60)
    expect(
      Math.abs(
        gridBeat(g, 5) - (0.1 + Math.round((5 - 0.1) / g.period) * g.period),
      ),
    ).toBeLessThan(0.001)
  })

  it('finds nothing in scattered beats', () => {
    let seed = 1
    const rnd = () =>
      ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1
    const beats = Array.from({ length: 60 }, (_, i) => i * 0.43 + 0.2 * rnd())
    beats.sort((x, y) => x - y)
    expect(fitGrid(beats, 0, 30)).toBeNull()
  })
})

describe('beatWarp', () => {
  it('locks B onto A at the grids’ rate, not the plan’s', () => {
    // The analyses' overall BPMs said 142 for both (rateB 1), but around the blend B is at 141 and A at 140.
    const a = frames(grid(140, 200))
    const b = frames(grid(141, 200, 0.3))
    const args = setup(a, b, { rateB: 1 })
    const warp = beatWarp(args)
    expect(warp[0].rate).toBeCloseTo(140 / 141, 3)
    for (let bar = 0; bar <= 8; bar++) {
      const heard = playAt(warp, 0.3 + (bar * 4 * 60) / 141)
      // On A's true beat, not its frame-rounded one.
      const beatA = args.aTimeOf(((64 + bar * 4) * 60) / 140)
      expect(Math.abs(heard - beatA)).toBeLessThan(0.002)
    }
    // After the blend, B eases back to its recorded tempo (8 bars when the plan gives no returnBars).
    expect(warp[1].t).toBe(args.endAt)
    expect(warp).toHaveLength(9)
    expect(warp.at(-1).rate).toBe(1)
    expect(Math.abs(warp.lock.a.moved)).toBeLessThan(0.011) // off the frame-rounded beat onto the true one
  })

  it('pairs a song heard in half time with two of its beats per beat', () => {
    const a = grid(120, 200)
    const b = grid(60, 100, 0.5)
    const warp = beatWarp(setup(a, b, { rateB: 1 }))
    expect(warp[0].rate).toBeCloseTo(1, 6)
    expect(playAt(warp, b[4])).toBeCloseTo(T + 4, 6)
  })

  it('declines when the intro sits half a beat off the rest of the song', () => {
    // Everything In Its Right Place: for its first 11 s the tracked beats, downbeats and the audio's accents sit
    // half a beat from where they sit afterwards. Whichever grid the lock picks, part of the overlap would play
    // off A's beat (rated "clashed"), so it echoes out instead.
    const a = grid(120, 200)
    const P = 0.5
    const later = grid(120, 120, 0.3) // B's beats from 11 s on; bars start on every fourth from 0.3
    const intro = (x) => (x < 11 ? x + P / 2 : x)
    const listed = later.map(intro)
    const downbeats = later.filter((_, i) => i % 4 === 0).map(intro)
    const args = {
      ...setup(a, listed),
      inStart: downbeats[1], // a downbeat in the intro, as the planner would pick
      aDownbeats: a.filter((_, i) => i % 4 === 0),
      bDownbeats: downbeats,
    }
    expect(beatWarp(args)).toBeNull()
    // Planned from a downbeat after the intro, on the grid, it locks.
    expect(beatWarp({ ...args, inStart: downbeats[8] })).not.toBeNull()
  })

  it('declines when the planned point on A is half a beat off its grid', () => {
    const P = 0.5
    const a = grid(120, 200).map((x) => (x > 28 && x < 36 ? x + P / 2 : x))
    const b = grid(120, 200)
    const args = setup(a, b)
    expect(args.outStart).toBeCloseTo(32 + P / 2, 6) // A's beat 64, in its off-beat stretch
    expect(beatWarp(args)).toBeNull()
  })

  it('still locks a planned point a little off the grid', () => {
    const a = grid(120, 200)
    const b = grid(120, 200, 0, (i) => (i === 0 ? 0.06 : 0)) // B's first beat tracked 60 ms (0.12 beat) late
    expect(beatWarp(setup(a, b))).not.toBeNull()
  })

  it('declines when bar alignment would snap across a beat or rate bends far from the plan', () => {
    const a = grid(140, 200)
    const b = grid(140, 200)
    // A's downbeats sit two beats off outStart (e.g. shifted bar phase across a mid-song tempo switch):
    // snapping by 2 beats (~857 ms) would desync the phrase.
    const shiftedDownbeatsA = a.filter((_, i) => i % 4 === 2)
    const diagShift = {}
    expect(
      beatWarp(
        {
          ...setup(a, b),
          aDownbeats: shiftedDownbeatsA,
          bDownbeats: b.filter((_, i) => i % 4 === 0),
        },
        diagShift,
      ),
    ).toBeNull()
    expect(diagShift.reason).toBe('bar_shift_a')
    // Fitted rate deviates > 3.5% from planned rate (e.g. DNA. straddling a beat switch).
    const diagBend = {}
    expect(
      beatWarp(setup(a, grid(140, 200), { rateB: 1.07 }), diagBend),
    ).toBeNull()
    expect(diagBend.reason).toBe('bend_too_high')
  })

  it('snaps cleanly across a 1-beat intro pickup splinter on B onto true bar 1', () => {
    const a = grid(132, 200)
    const b = grid(132, 200, 0.08)
    // B has a 1-beat pickup downbeat at b[0] followed by steady 4-beat bars starting at b[1].
    const bDownbeats = [
      b[0],
      ...b.filter((_, i) => i >= 1 && (i - 1) % 4 === 0),
    ]
    const warp = beatWarp({
      ...setup(a, b),
      inStart: b[0],
      aDownbeats: a.filter((_, i) => i % 4 === 0),
      bDownbeats,
    })
    expect(warp).not.toBeNull()
    expect(warp[0].input).toBeCloseTo(b[1], 4)
  })

  it('locks onto A’s downbeat when halftime half-bar downbeats mark beats 1 and 3', () => {
    const a = grid(70.5, 200)
    const b = grid(141, 200)
    // A marks downbeats every 2 beats (halftime), with beat 3 slightly outvoted by earlier bars.
    const aDownbeats = [
      ...a.slice(0, 60).filter((_, i) => i % 4 === 2),
      ...a.slice(60).filter((_, i) => i % 2 === 0),
    ]
    const warp = beatWarp({
      ...setup(a, b),
      aDownbeats,
      bDownbeats: b.filter((_, i) => i % 4 === 0),
    })
    expect(warp).not.toBeNull()
    expect(Math.abs(warp.lock.a.moved)).toBeLessThan(0.01)
  })

  it('prefers downbeats inside the blend window over an earlier pre-blend phase shift', () => {
    const a = grid(128, 200)
    const b = grid(128, 200)
    // Earlier bars before beat 64 sat on beat index 1, while the outro blend (beats 64..96) sits cleanly on index 0.
    const aDownbeats = [
      ...a.slice(0, 64).filter((_, i) => i % 4 === 1),
      ...a.slice(64).filter((_, i) => i % 4 === 0),
    ]
    const warp = beatWarp({
      ...setup(a, b),
      aDownbeats,
      bDownbeats: b.filter((_, i) => i % 4 === 0),
    })
    expect(warp).not.toBeNull()
    expect(Math.abs(warp.lock.a.moved)).toBeLessThan(0.01)
  })

  it('declines when a transition point is not on a beat or tempos do not pair', () => {
    const a = grid(120, 200)
    const b = grid(120, 200)
    expect(beatWarp({ ...setup(a, b), inStart: 0.25 })).toBeNull()
    expect(beatWarp(setup(a, grid(87, 200)))).toBeNull()
    expect(beatWarp(setup(a, grid(120, 10)))).toBeNull()
    expect(beatWarp({ ...setup(a, b), bBeats: [] })).toBeNull()
  })

  it('eases B back to rate 1.0 over returnBars after handover', () => {
    const a = grid(126, 200)
    const b = grid(120, 200, 0.2)
    const warp = beatWarp({
      ...setup(a, b, { rateB: 126 / 120 }),
      returnBars: 4,
    })
    expect(warp.length).toBe(5) // blend segment + 4 return steps
    expect(warp[0].rate).toBeCloseTo(1.05, 4)
    expect(warp.at(-1).rate).toBe(1)
    for (let i = 1; i < warp.length; i++) {
      expect(warp[i].rate).toBeLessThan(warp[i - 1].rate)
    }
  })

  it('steps B straight back to exactly 1.0 at the handover when it was within 0.5%', () => {
    const a = grid(140, 200)
    const b = grid(140.5, 200, 0.3)
    // The plan's rate is off, so carrying on at it after the handover would keep B stretched.
    const args = setup(a, b, { rateB: 1.01 })
    const warp = beatWarp({ ...args, returnBars: 4 })
    expect(warp[0].rate).toBeCloseTo(140 / 140.5, 4)
    expect(warp).toHaveLength(2)
    expect(warp[1].t).toBe(args.endAt)
    expect(warp[1].rate).toBe(1)
  })

  it('aligns 3/4 waltz bars when beatsPerBar is 3', () => {
    const g = { t0: 0, period: 0.5 }
    // Downbeats on indices 2, 5, 8, 11 (3/4 meter).
    const downbeats = [1.0, 2.5, 4.0, 5.5]
    expect(barPhase(g, downbeats, 0, 10, 3)).toBe(2)
    expect(barStart(g, 2, 2.3, 3)).toBeCloseTo(2.5)
  })

  it('never snaps beatB onto negative song time when inStart is near 0', () => {
    const a = grid(120, 200)
    const b = grid(120, 200, 0.02)
    // Downbeats start on beat index 3 (1.52s, 3.52s, ...) so nearest barStart to 0.02s would be -0.48s.
    const bDownbeats = b.filter((_, i) => i % 4 === 3)
    const warp = beatWarp({
      ...setup(a, b),
      inStart: b[0],
      aDownbeats: a.filter((_, i) => i % 4 === 0),
      bDownbeats,
    })
    if (warp) {
      expect(warp[0].input).toBeGreaterThanOrEqual(0)
    }
  })

  it('locks cleanly when fitted bar 1 sits slightly before 0 s due to frame rounding', () => {
    const a = grid(130, 200)
    // True beat grid starts at -0.022s, with beat 0 clamped to 0.0s in the tracker output.
    const b = grid(136, 200, -0.022).map((x) => Math.max(0, x))
    const bDownbeats = b.filter((_, i) => i % 4 === 0)
    const args = {
      ...setup(a, b, { rateB: 130 / 136 }),
      inStart: 0,
      aDownbeats: a.filter((_, i) => i % 4 === 0),
      bDownbeats,
    }
    const warp = beatWarp(args)
    expect(warp).not.toBeNull()
    expect(warp[0].input).toBe(0)
    // Subsequent bars of B stay phase-locked to A's downbeats within 2 ms.
    const bar2B = -0.022 + (4 * 60) / 136
    const bar2A = args.aTimeOf(args.outStart + (4 * 60) / 130)
    expect(Math.abs(playAt(warp, bar2B) - bar2A)).toBeLessThan(0.002)
  })

  it('locks cleanly on a 4/4 half-bar intro pickup instead of rejecting with bar_shift_b', () => {
    const a = grid(120, 200)
    const b = grid(122, 200, 0)
    // First 3 downbeats are half-bar (2 beats apart: indices 0, 2, 4), then steady 4-beat bars on index 2 (6, 10, 14...).
    // Matches SBTRKT - The Light / Kiasmos - Looped where beat 0 is a detected half-bar pickup.
    const bDownbeats = [
      b[0],
      b[2],
      b[4],
      ...b.filter((_, i) => i >= 6 && (i - 6) % 4 === 0),
    ]
    const diag = {}
    const warp = beatWarp(
      {
        ...setup(a, b, { rateB: 120 / 122 }),
        inStart: b[0],
        aDownbeats: a.filter((_, i) => i % 4 === 0),
        bDownbeats,
      },
      diag,
    )
    expect(warp).not.toBeNull()
    expect(diag.reason).toBeUndefined()
    expect(warp[0].input).toBeCloseTo(b[0], 4)
  })
})

describe('bars', () => {
  it('takes the bar phase most downbeats agree on, and the bar start nearest a time', () => {
    const g = { t0: 0, period: 0.5 }
    // Downbeats on indices 1, 5, 9, ... and one stray on index 2.
    const downbeats = [0.5, 2.5, 4.5, 6.5, 1.0]
    expect(barPhase(g, downbeats, 0, 10)).toBe(1)
    expect(barStart(g, 1, 2.2)).toBeCloseTo(2.5)
    expect(barStart(g, 1, 1.4)).toBeCloseTo(0.5)
    expect(barStart(g, null, 1.4)).toBeCloseTo(1.5)
    expect(barPhase(g, [], 0, 10)).toBeNull()
  })
})

describe('nearestIndex', () => {
  it('finds the nearest value', () => {
    expect(nearestIndex([0, 1, 2, 3], 1.4)).toBe(1)
    expect(nearestIndex([0, 1, 2, 3], 1.6)).toBe(2)
  })
})
