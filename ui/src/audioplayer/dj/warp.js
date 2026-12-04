// Locks the incoming song's beats onto the playing song's for the length of a blend, the way DJ software syncs
// two decks. The plan alone isn't exact enough:
// - its rate comes from each song's overall BPM, a little off wherever the beat tracker hopped between half
//   and double time;
// - its start points are single detected downbeats, each up to a frame (20 ms) off;
// - and in an intro or break the tracked beats (beat_this) can sit half a beat from where they sit in the rest
//   of the song. Sometimes the tracker is wrong; sometimes the song really does accent the other half of the
//   beat there (Everything In Its Right Place for its first 10 s). Either way no one grid holds through the
//   overlap, so a transition point more than MAX_PHASE off its song's grid declines the lock (the player then
//   echoes out instead). Two such locks were rated "clashed" before this check.
//
// A programmed song keeps one tempo for a minute or more, so for each song a straight grid is fitted through
// the beats around the blend, by the phase most of them agree on; beats off it (strays, a stretch on the
// off-beat) are left out. Most downbeats then say which grid beats start bars (supporting 4/4, 3/4, 6/8 via
// `beatsPerBar`). The incoming deck plays at the rate that makes its grid's period match the playing song's,
// from its bar start nearest the plan's start, at the playing song's bar start nearest the plan's.
//
// After the handover (`endAt`), B returns to exactly 1.0 so the song plays at its recorded tempo once A is gone:
// stepped bar-spaced segments ease it back, or it steps straight there when it was within SNAP_RATE.

const SNAP = 0.2 // of a beat: how far off the grid a detected beat may be and still count
const MAX_SNAP = 0.08 // seconds a transition point may be from a detected beat
const MAX_PHASE = 0.25 // of a beat: how far a transition point may be from its song's fitted grid
const MAX_BEND = 0.035 // how far the locked rate may stray from the planned rate
const MAX_RMS = 0.032 // seconds: beats scattered more than this around the grid aren't steady enough to lock
const BEFORE_BEATS = 32 // beats of the playing song before the blend that count towards its grid
const AFTER_BEATS = 64 // beats of the next song after the blend that count towards its grid
const ANCHORS = 16 // beats tried as the grid's starting point
const SNAP_RATE = 0.005 // a locked rate this close to 1.0 steps straight back to it at the handover
const RETURN_BARS = 8 // bars to ease back to 1.0 when the plan gave none (as core/djmix's defaultReturn)

// Index of the value in sorted `xs` nearest to `x`.
export const nearestIndex = (xs, x) => {
  let lo = 0
  let hi = xs.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (xs[mid] < x) lo = mid
    else hi = mid
  }
  return Math.abs(xs[lo] - x) <= Math.abs(xs[hi] - x) ? lo : hi
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b)
  return s[s.length >> 1]
}

// The median gap between the beats around song time `t`: a rough local beat period.
export const periodNear = (beats, t) => {
  const i = nearestIndex(beats, t)
  const gaps = []
  for (let j = Math.max(0, i - 8); j < Math.min(beats.length - 1, i + 8); j++) {
    gaps.push(beats[j + 1] - beats[j])
  }
  return median(gaps)
}

// The grid's index of song time `t`, and the time of index k.
const indexOf = (g, t) => Math.round((t - g.t0) / g.period)
const timeAt = (g, k) => g.t0 + k * g.period
const offGrid = (g, t) => Math.abs(t - timeAt(g, indexOf(g, t)))

// Least-squares line t = t0 + k * period through the beats that sit within SNAP of the grid given and at most
// `maxK` beats from t0.
const refit = (beats, g, maxK) => {
  let n = 0
  let sk = 0
  let sy = 0
  let skk = 0
  let sky = 0
  for (const b of beats) {
    const k = indexOf(g, b)
    if (Math.abs(k) > maxK || offGrid(g, b) > SNAP * g.period) continue
    n++
    sk += k
    sy += b
    skk += k * k
    sky += k * b
  }
  if (n < 4) return null
  const period = (n * sky - sk * sy) / (n * skk - sk * sk)
  return { t0: (sy - period * sk) / n, period, n }
}

// A steady beat grid { t0, period, n, rms } through the beats between song times `from` and `to` (n of them on
// it), or null when they don't hold one (too few, or too scattered).
export const fitGrid = (beats, from, to) => {
  const sel = beats.filter((b) => b >= from && b <= to)
  if (sel.length < 8) return null
  const period0 = median(sel.slice(1).map((b, i) => b - sel[i]))
  let best = null
  for (let a = 0; a < ANCHORS; a++) {
    const anchor = sel[Math.round((a * (sel.length - 1)) / (ANCHORS - 1))]
    let g = { t0: anchor, period: period0 }
    for (const maxK of [4, 8, 16, 32, 64, 128, Infinity]) {
      g = g && refit(sel, g, maxK)
      g = g && refit(sel, g, maxK)
    }
    if (g && (!best || g.n > best.n)) best = g
  }
  if (!best || best.n < Math.max(12, sel.length / 3)) return null
  let sq = 0
  for (const b of sel) {
    const d = offGrid(best, b)
    if (d <= SNAP * best.period) sq += d * d
  }
  const rms = Math.sqrt(sq / best.n)
  return rms <= MAX_RMS ? { ...best, rms } : null
}

// The grid's beat nearest song time `t`.
export const gridBeat = (g, t) => timeAt(g, indexOf(g, t))

// Which grid indices (mod beatsPerBar) start bars, by the downbeats between `from` and `to` that sit on the grid;
// null when none do.
export const barPhase = (g, downbeats, from, to, beatsPerBar = 4) => {
  const m = Math.max(2, Math.round(beatsPerBar || 4))
  const votes = new Array(m).fill(0)
  for (const d of downbeats ?? []) {
    if (d < from || d > to || offGrid(g, d) > SNAP * g.period) continue
    votes[((indexOf(g, d) % m) + m) % m]++
  }
  const most = Math.max(...votes)
  return most > 0 ? votes.indexOf(most) : null
}

// The grid's bar start nearest song time `t` (its beat nearest `t` when the bars aren't known).
export const barStart = (g, phase, t, beatsPerBar = 4) => {
  const m = Math.max(2, Math.round(beatsPerBar || 4))
  const k = indexOf(g, t)
  if (phase === null) return timeAt(g, k)
  const half = Math.ceil(m / 2)
  let best = null
  for (let j = k - half; j <= k + half; j++) {
    if (((j % m) + m) % m !== phase) continue
    if (
      best === null ||
      Math.abs(timeAt(g, j) - t) < Math.abs(timeAt(g, best) - t)
    )
      best = j
  }
  return timeAt(g, best)
}

// Builds stepped bar-spaced segments easing B's playback rate from `startRate` smoothly back to `1.0`
// over `returnBars` bars starting at context time `tStart` and song time `inStart`.
export const tempoReturnSegments = ({
  tStart,
  inStart,
  startRate,
  barPeriod,
  returnBars,
}) => {
  const steps = Math.max(1, Math.round(returnBars))
  const segs = []
  let t = tStart
  let input = inStart
  for (let i = 1; i <= steps; i++) {
    const frac = i / steps
    const r = i === steps ? 1 : startRate + (1 - startRate) * frac
    segs.push({ t, input, rate: r })
    if (i < steps) {
      const dur = barPeriod / r
      t += dur
      input += barPeriod
    }
  }
  return segs
}

// Returns [{ t, input, rate }]: from context time t the incoming deck plays from song time `input` at `rate`;
// after `endAt` it returns to `1.0`, stepping when within SNAP_RATE and otherwise easing over `returnBars` bars
// (RETURN_BARS when 0); plus `lock` ({ a, b }) and optional `loopA` ({ start, end }) snapped onto A's grid.
export const beatWarp = ({
  aBeats,
  bBeats,
  aDownbeats,
  bDownbeats,
  outStart,
  inStart,
  endAt,
  aTimeOf,
  rateA,
  rateB,
  beatsPerBar = 4,
  returnBars = 0,
  loopOut = null,
}) => {
  if (!(aBeats?.length >= 8) || !(bBeats?.length >= 8)) return null
  if (Math.abs(aBeats[nearestIndex(aBeats, outStart)] - outStart) > MAX_SNAP) {
    return null
  }
  if (Math.abs(bBeats[nearestIndex(bBeats, inStart)] - inStart) > MAX_SNAP) {
    return null
  }
  const bpb = Math.max(2, Math.round(beatsPerBar || 4))
  const span = endAt - aTimeOf(outStart) // context seconds of blend
  const roughA = periodNear(aBeats, outStart)
  const roughB = periodNear(bBeats, inStart)
  const aFrom = outStart - BEFORE_BEATS * roughA
  const aTo = outStart + span * rateA + 4 * roughA
  const bFrom = inStart - roughB / 2
  const bTo = inStart + span * rateB + AFTER_BEATS * roughB
  const ga = fitGrid(aBeats, aFrom, aTo)
  const gb = fitGrid(bBeats, bFrom, bTo)
  if (!ga || !gb) return null
  if (
    offGrid(ga, outStart) > MAX_PHASE * ga.period ||
    offGrid(gb, inStart) > MAX_PHASE * gb.period
  ) {
    return null
  }

  // Beat periods as heard; B's may be half or double A's (the analysis heard one song in half time).
  const heardA = ga.period / rateA
  const q = gb.period / rateB / heardA
  let ratio // B beats per A beat
  if (Math.abs(q - 1) < 0.2) ratio = 1
  else if (Math.abs(q - 2) < 0.4) ratio = 0.5
  else if (Math.abs(q - 0.5) < 0.1) ratio = 2
  else return null
  const rate = (gb.period * ratio) / heardA
  if (!(Math.abs(rate / rateB - 1) <= MAX_BEND)) return null

  const barA = barPhase(ga, aDownbeats, aFrom, aTo, bpb)
  const barB = barPhase(gb, bDownbeats, bFrom, bTo, bpb)
  let beatA = barStart(ga, barA, outStart, bpb)
  let beatB = barStart(gb, barB, inStart, bpb)
  // Advance by a full bar when the fitted downbeat sits more than MAX_SNAP before 0 s.
  // Sub-frame overshoots (-MAX_SNAP <= beat < 0) stay anchored at 0 s with exact phase offset below.
  if (beatB < -MAX_SNAP) beatB += bpb * gb.period
  if (beatA < -MAX_SNAP) beatA += bpb * ga.period
  // Reject bar-phase snaps larger than ~half a beat so a shifted bar phase across a mid-song tempo switch
  // (e.g. an -843 ms 2-beat jump) never silently desyncs a blend.
  const maxBarShiftA = 0.45 * ga.period
  const maxBarShiftB = 0.45 * gb.period
  if (
    Math.abs(beatA - outStart) > maxBarShiftA ||
    Math.abs(beatB - inStart) > maxBarShiftB
  ) {
    return null
  }
  const tA = aTimeOf(Math.max(0, beatA))
  const inputB = Math.max(0, beatB)
  // When beatB sits slightly before 0 s, start B at 0 s shifted forward by -beatB/rate so all subsequent beats lock cleanly.
  const t = beatB < 0 ? tA - beatB / rate : tA
  const inAtEnd = inputB + (endAt - t) * rate

  // After the handover B always ends at exactly 1.0, so the rest of the song plays untouched (the stretch node
  // passes the decoded audio straight through at rate 1). Within SNAP_RATE of 1.0 it steps there at the
  // handover, where the change is too small to hear; further off it eases back over the bars.
  const out = [{ t, input: inputB, rate }]
  if (Math.abs(rate - 1) > SNAP_RATE) {
    out.push(
      ...tempoReturnSegments({
        tStart: endAt,
        inStart: inAtEnd,
        startRate: rate,
        barPeriod: gb.period * bpb,
        returnBars: returnBars > 0 ? returnBars : RETURN_BARS,
      }),
    )
  } else {
    out.push({ t: endAt, input: inAtEnd, rate: 1 })
  }

  out.lock = {
    a: { n: ga.n, moved: beatA - outStart, grid: ga, bar: barA },
    b: { n: gb.n, moved: beatB - inStart, grid: gb, bar: barB },
  }
  if (loopOut && loopOut.end > loopOut.start) {
    const ls = barStart(ga, barA, loopOut.start, bpb)
    const le = barStart(ga, barA, loopOut.end, bpb)
    if (le > ls + ga.period) {
      out.loopA = { start: ls, end: le, at: aTimeOf(ls) }
    }
  }
  return out
}
