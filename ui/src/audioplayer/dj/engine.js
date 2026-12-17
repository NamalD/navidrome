import { Deck } from './deck'
import {
  MIN_DRUM_REF_LEVEL,
  computeEnvelopeRefLevel,
  createDrumEnvelopeNode,
} from './sidechain'
import {
  FILTER_BYPASS_HPF,
  FILTER_BYPASS_LPF,
  applyExpLane,
  applyLane,
  duckBaseFader,
  duckDepthLane,
  transitionTimeline,
} from './timeline'
import { beatWarp } from './warp'

// Mixes songs into one another like a DJ, through the Web Audio API: two decks (deck.js), each a
// signalsmith-stretch node with a 3-band EQ, sweep filter, echo send and shared stereo reverb send. It has the
// GaplessEngine's interface, so the same <audio> facade (gapless/mediaFacade.js) puts it behind the player.
//
// Supports smooth musical transitions: 3-band EQ blend, resonant filter sweep, stereo reverb wash, echo-out,
// phrase-aligned hard cut, adaptive ambient crossfade, intro/outro looping, tempo return after handover, and
// optional intro/outro stem blends (Phase 3) with automatic fallback to 3-band blend.

export const SAMPLE_RATE = 44100
const LEAD = 0.1 // seconds between scheduling a start and hearing it
// A blend's reverb-wash stand-in (see core/djmix): two bars dissolving A smoothly into a stereo hall tail while
// the next song enters as recorded two beats later. When falling back from a longer (e.g. 8–16 bar) blend, shift
// the 2-bar wash to the END of the planned blend window so A plays out its vocal phrase instead of cutting early.
const reverbInstead = (tr, maxDuration = Infinity) => {
  const bar = (tr.outEnd - tr.outStart) / (tr.bars || 1)
  const effectiveEnd = Number.isFinite(maxDuration)
    ? Math.min(tr.outEnd, maxDuration)
    : tr.outEnd
  const outStart = Math.max(tr.outStart, effectiveEnd - 2 * bar)
  const outEnd = Math.min(effectiveEnd, outStart + 2 * bar)
  return {
    ...tr,
    type: 'reverb',
    outStart,
    outEnd,
    bars: 2,
    rate: 1,
    semitones: 0,
    returnBars: 0,
    loopOut: null,
    reverbSeconds: 3.5,
  }
}

const MIX_AHEAD = 6 // seconds before a transition at which it is scheduled
const TICK_MS = 100
const REVERB_SECONDS = 3.8

const loadStretch = async () => {
  const mod = await import('./vendor/SignalsmithStretch.mjs')
  return mod.default
}

// Synthesizes a smooth stereo hall impulse response deterministically (zero network assets).
const createReverbImpulse = (ctx, seconds = REVERB_SECONDS) => {
  if (
    typeof ctx.createBuffer !== 'function' ||
    typeof ctx.createConvolver !== 'function'
  ) {
    return null
  }
  const length = Math.max(1, Math.round(ctx.sampleRate * seconds))
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate)
  let seed = 0x12345678
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return (seed / 0xffffffff) * 2 - 1
  }
  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch)
    let lp = 0
    for (let i = 0; i < length; i++) {
      const t = i / length
      // Gentle attack (15 ms) + smooth exponential decay with subtle high-frequency damping.
      const attack = Math.min(1, i / (ctx.sampleRate * 0.015))
      const decay = Math.pow(1 - t, 3.2)
      lp = lp * 0.65 + rand() * 0.35
      data[i] = lp * attack * decay * 0.45
    }
  }
  const convolver = ctx.createConvolver()
  convolver.normalize = true
  convolver.buffer = buffer
  return convolver
}

export class DjEngine {
  constructor({
    createContext = (sampleRate) =>
      new AudioContext({ sampleRate, latencyHint: 'playback' }),
    createStretch,
    createEnvelopeFollower = createDrumEnvelopeNode,
    fetchFn,
    stemFetchFn,
    timers = window,
    onMixEvent = null,
  } = {}) {
    this.createContext = createContext
    this.createStretch =
      createStretch ||
      (async (ctx) => {
        const SignalsmithStretch = await loadStretch()
        return SignalsmithStretch(ctx)
      })
    this.createEnvelopeFollower = createEnvelopeFollower
    this.fetchFn = fetchFn
    this.stemFetchFn = stemFetchFn || fetchFn || ((...args) => fetch(...args))
    this.timers = timers
    this.onMixEvent = onMixEvent
    this.ctx = null
    this.master = null
    this.reverb = null
    this.volume = 1
    this.current = null
    this.incoming = null
    this.mix = null
    this.playing = false
    this.continued = false
    this.endedKey = null
    this.listeners = new Map()
    this.tick = this.tick.bind(this)
    this.interval = null
    this.poking = false
  }

  on(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set())
    this.listeners.get(type).add(fn)
    return () => this.listeners.get(type).delete(fn)
  }

  emit(type, detail) {
    this.listeners.get(type)?.forEach((fn) => fn(detail))
  }

  // --- what the player sees ---

  get currentKey() {
    return this.current?.key ?? null
  }

  get duration() {
    return this.current ? this.current.duration : NaN
  }

  get currentTime() {
    const deck = this.current
    if (!deck || !this.ctx) return 0
    const t = deck.position(this.ctx.currentTime)
    const { duration } = deck
    return Number.isFinite(duration) ? Math.min(t, duration) : t
  }

  get bufferedSeconds() {
    return this.current?.stream.secondsKnown ?? 0
  }

  get ready() {
    const deck = this.current
    return !!deck && (deck.segment !== null || deck.readyAt(deck.target))
  }

  // The playing song's current (or settled post-return) tempo change and transposition.
  get currentRate() {
    if (!this.current) return 1
    return this.ctx
      ? this.current.rateAt(this.ctx.currentTime)
      : this.current.rate
  }

  get targetRate() {
    return this.current?.targetRate ?? 1
  }

  get currentSemitones() {
    return this.current?.semitones ?? 0
  }

  // What the mixer is doing, for the UI: null, or { type, from, to, startsIn } while a transition is scheduled.
  get mixing() {
    if (!this.mix) return null
    const { deck, timeline } = this.mix
    return {
      type: timeline.type,
      from: this.current?.key,
      to: deck.key,
      startsIn: Math.max(0, timeline.b.startAt - this.ctx.currentTime),
    }
  }

  // --- control ---

  // Loads `track` ({ key, url, gain, duration, analysis, plan, stemUrl }) paused at its start.
  load(track) {
    if (
      this.current &&
      this.current.key !== this.endedKey &&
      this.current.segment
    ) {
      const playedSec = this.currentTime
      const durationSec = this.duration
      const mix = this.mix
      const duringMix = Boolean(
        mix && this.ctx && this.ctx.currentTime >= mix.timeline.b.startAt,
      )
      this.emit('skipped', {
        key: this.current.key,
        playedSec,
        durationSec,
        duringMix,
        mixToId: duringMix ? mix.deck.key : null,
        mixType: duringMix ? mix.timeline.type : null,
      })
    }
    this.endedKey = null
    this.continued = false
    this.ensureContext()
    this.cancelMix()
    let deck
    if (this.incoming && this.incoming.key === track.key) {
      // Already downloading as the next song: start it from the top.
      deck = this.incoming
      this.incoming = null
      deck.halt()
      deck.resetStrip(this.ctx.currentTime, 1)
      deck.cue(0)
    } else {
      deck = new Deck(this, track)
    }
    if (this.current) this.current.release()
    this.current = deck
    this.playing = false
    this.ensureTicking()
    this.poke()
  }

  acceptContinuation(key) {
    if (!this.continued || this.currentKey !== key) return false
    this.continued = false
    return true
  }

  async play() {
    this.playing = true
    this.ensureTicking()
    if (this.ctx && this.ctx.state !== 'running') {
      await resumeOrFail(this.ctx)
    }
    this.poke()
  }

  pause() {
    this.playing = false
    if (this.ctx && this.ctx.state === 'running') this.ctx.suspend()
  }

  seek(seconds) {
    const deck = this.current
    if (!deck || !this.ctx) return Promise.resolve()
    this.continued = false
    this.cancelMix()
    if (this.incoming) this.incoming.planFailed = false
    deck.halt()
    deck.resetStrip(this.ctx.currentTime, 1)
    deck.readySent = false
    let target = Math.max(0, seconds)
    if (Number.isFinite(deck.duration)) target = Math.min(target, deck.duration)
    deck.cue(target)
    return new Promise((resolve) => {
      const off = this.on('ready', () => {
        off()
        resolve()
      })
      this.poke()
    })
  }

  // The song to mix into after the current one, with its plan (or null for none).
  setNext(track) {
    const inc = this.incoming
    if (track && inc && inc.key === track.key) {
      inc.track = { ...inc.track, ...track }
      const plan = this.planFor(track)
      if (!this.mix && plan !== inc.plan) {
        inc.plan = plan
        inc.planFailed = false
        inc.cue(plan ? plan.transition.inStart : 0)
      }
      return
    }
    this.cancelMix()
    if (inc) inc.release()
    this.incoming = null
    if (!track || !this.ctx) return
    const deck = new Deck(this, track)
    deck.fader.gain.value = 0
    deck.plan = this.planFor(track)
    deck.cue(deck.plan ? deck.plan.transition.inStart : 0)
    this.incoming = deck
    this.poke()
  }

  // The track's plan, if it is one for leaving the song now playing.
  planFor(track) {
    const plan = track?.plan
    if (!plan || plan.from !== this.currentKey) return null
    return plan
  }

  setGain(key, gain) {
    // Decks are levelled by their measured loudness; ReplayGain only counts for songs never analysed.
    for (const deck of [this.current, this.incoming]) {
      if (deck && deck.key === key && !deck.analysis && deck.trim) {
        deck.track = { ...deck.track, gain }
      }
    }
  }

  setVolume(volume) {
    this.volume = volume
    if (this.master) {
      this.master.gain.setTargetAtTime(volume, this.ctx.currentTime, 0.01)
    }
  }

  stop() {
    this.playing = false
    this.continued = false
    this.endedKey = null
    this.cancelMix()
    for (const deck of [this.current, this.incoming]) deck?.release()
    this.current = null
    this.incoming = null
    if (this.ctx && this.ctx.state === 'running') this.ctx.suspend()
  }

  destroy() {
    this.stop()
    if (this.interval) this.timers.clearInterval(this.interval)
    this.interval = null
    this.reverb?.disconnect()
    this.reverb = null
    this.reverbReturn?.disconnect()
    this.reverbReturn = null
    if (this.ctx) this.ctx.close()
    this.ctx = null
    this.listeners.clear()
  }

  // --- internals ---

  ensureContext() {
    if (this.ctx) return
    this.ctx = this.createContext(SAMPLE_RATE)
    this.master = this.ctx.createGain()
    this.master.gain.value = this.volume
    // A safety net for the moments two songs overlap: it only acts on peaks above -1 dBFS.
    this.limiter = this.ctx.createDynamicsCompressor()
    this.limiter.threshold.value = -1
    this.limiter.knee.value = 0
    this.limiter.ratio.value = 20
    this.limiter.attack.value = 0.003
    this.limiter.release.value = 0.25
    this.master.connect(this.limiter)
    this.limiter.connect(this.ctx.destination)

    this.reverb = createReverbImpulse(this.ctx)
    if (this.reverb) {
      // Keep the shared reverb return tame (-4.4 dB) so washes stay warm and never spike louder than dry audio.
      this.reverbReturn = this.ctx.createGain()
      this.reverbReturn.gain.value = 0.6
      this.reverb.connect(this.reverbReturn)
      this.reverbReturn.connect(this.master)
    }
  }

  ensureTicking() {
    if (!this.interval)
      this.interval = this.timers.setInterval(this.tick, TICK_MS)
  }

  // Runs a tick soon, after whatever is happening now (a decode finishing, a call from the player).
  poke() {
    if (this.poking) return
    this.poking = true
    Promise.resolve().then(() => {
      this.poking = false
      this.tick()
    })
  }

  now = () => this.ctx.currentTime

  tick() {
    const deck = this.current
    if (!deck || !this.ctx) return
    deck.feed(this.now)
    this.incoming?.feed(this.now)
    const t = this.ctx.currentTime
    if (deck.node) deck.sendSchedule(t)
    if (this.incoming?.node) this.incoming.sendSchedule(t)

    if (deck.stream.error || deck.error) {
      if (!deck.errorSent) {
        deck.errorSent = true
        this.emit('error', deck.stream.error || deck.error)
      }
      return
    }
    if (!deck.metadataSent && deck.stream.info) {
      deck.metadataSent = true
      this.emit('metadata')
    }
    if (!deck.segment) {
      if (!deck.readyAt(deck.target)) return
      if (!deck.readySent) {
        deck.readySent = true
        this.emit('ready')
      }
      if (!this.playing || this.ctx.state !== 'running') return
      deck.startAt(this.ctx.currentTime + LEAD, deck.target)
      return
    }

    const now = this.ctx.currentTime
    const inc = this.incoming
    if (inc && (inc.stream.error || inc.error)) {
      inc.release()
      this.incoming = null
    } else if (inc && !this.mix) {
      this.lineUp(deck, inc, now)
    }

    if (this.mix && now >= this.mix.timeline.endAt) {
      this.handOver()
      return
    }
    const endAt = deck.endAt
    if (!this.mix && endAt !== null && now >= endAt) {
      // Played to the end with nothing mixed in.
      deck.halt(endAt)
      deck.target = deck.duration
      this.playing = false
      this.endedKey = deck.key
      this.emit('ended', {
        key: deck.key,
        continued: false,
        playedSec: deck.duration,
        durationSec: deck.duration,
      })
    }
  }

  // Schedules the transition into `inc` once it is near, or the next song straight after this one.
  lineUp(deck, inc, now) {
    const plan = inc.planFailed ? null : inc.plan
    if (plan) {
      const tr = plan.transition
      const at = deck.timeOf(tr.outStart)
      if (at - now > MIX_AHEAD) return
      if (at - now >= LEAD * 2 && inc.readyAt(tr.inStart)) {
        const rateA = deck.rateAt(at)
        let timeline = transitionTimeline(tr, {
          outStartAt: at,
          rateA,
        })
        let warp = null
        let warpDiag = null
        let fellBack = false
        if (
          timeline.type === 'blend' ||
          timeline.type === 'filter' ||
          timeline.type === 'duck' ||
          timeline.type === 'stem_blend'
        ) {
          warpDiag = {}
          warp = this.lockBeats(deck, inc, timeline, rateA, warpDiag)
          // Beats that can't be locked would blend at an unknown phase for the whole overlap: reverb wash instead.
          if (!warp) {
            fellBack = true
            const fallbackTr = reverbInstead(tr, deck.duration)
            const fallbackAt = deck.timeOf(fallbackTr.outStart)
            timeline = transitionTimeline(fallbackTr, {
              outStartAt: fallbackAt,
              rateA: deck.rateAt(fallbackAt),
            })
          } else if (timeline.type === 'stem_blend') {
            // Attempt to arm Phase 3 stem clips in the background; main blend runs as seamless fallback if unavailable.
            this.tryArmStemBlend(deck, inc, timeline, warp)
          } else if (timeline.type === 'duck') {
            // Opportunistically arm Track B's lossless drum stem + real-time envelope follower; synthetic ducking is fallback.
            this.tryArmDrumDuck(deck, inc, timeline, warp)
          }
        }
        this.startMix(deck, inc, timeline, warp, {
          plannedType: tr.type,
          fellBack,
          warpFail: fellBack && warpDiag?.reason ? warpDiag : null,
        })
        return
      }
      if (at - now < LEAD * 2) {
        // Too late to mix (the next song wasn't decoded in time, or playback jumped past the mix point).
        inc.planFailed = true
        inc.cue(0)
        this.onMixEvent?.({
          kind: 'mix_late',
          fromId: deck.key,
          toId: inc.key,
          plannedType: tr.type,
          actualType: 'cut',
          note: 'incoming track not ready before mix point',
        })
      }
      return
    }
    const endAt = deck.endAt
    if (endAt === null || endAt - now > MIX_AHEAD || !inc.readyAt(0)) return
    const startAt = Math.max(endAt, now + LEAD)
    this.startMix(deck, inc, {
      type: 'cut',
      endAt: startAt,
      a: {},
      b: { startAt, input: 0, rate: 1, semitones: 0, fader: [[startAt, 1]] },
    })
  }

  // Phase 3: opportunistically fetches intro/outro 2-stem clips for `stem_blend` if URLs are provided.
  // Supports both full 4-clip stem blends and B-only `vocal_tease` (where A keeps its clean main strip).
  // If any required clip fails or misses the start window, the standard 3-band blend continues uninterrupted.
  tryArmStemBlend(deck, inc, timeline, warp) {
    const aStemUrl = deck.track?.stemUrl
    const bStemUrl = inc.track?.stemUrl
    if (!bStemUrl || !timeline.stems || !this.stemFetchFn) return
    const loadClip = async (url) => {
      if (!url) return null
      const res = await this.stemFetchFn(url)
      if (!res.ok) return null
      const buf = await res.arrayBuffer()
      return this.ctx.decodeAudioData(buf)
    }
    const wantAStems =
      Boolean(aStemUrl) &&
      (timeline.stemMode !== 'vocal_tease' ||
        Boolean(deck.analysis?.stems?.parts?.includes('outro_vocals')))
    Promise.all([
      wantAStems ? loadClip(aStemUrl('outro_vocals')) : Promise.resolve(null),
      wantAStems ? loadClip(aStemUrl('outro_inst')) : Promise.resolve(null),
      loadClip(bStemUrl('intro_vocals')),
      loadClip(bStemUrl('intro_inst')),
    ])
      .then(async ([aVoc, aInst, bVoc, bInst]) => {
        if (!bVoc || !bInst) return
        const haveA = Boolean(aVoc && aInst)
        if (!haveA && timeline.stemMode !== 'vocal_tease') return
        if (!this.mix || this.mix.timeline !== timeline) return
        const startT = warp[0].t
        if (this.ctx.currentTime >= startT - 0.05) return

        const attachBus = async (
          targetDeck,
          audioBuf,
          lane,
          startInput,
          rate,
          semis,
        ) => {
          const node = await this.createStretch(this.ctx)
          const channels = []
          for (let c = 0; c < audioBuf.numberOfChannels; c++) {
            channels.push(audioBuf.getChannelData(c).slice())
          }
          await node.addBuffers(
            channels,
            channels.map((ch) => ch.buffer),
          )
          const gain = this.ctx.createGain()
          gain.gain.value = 0
          node.connect(gain)
          gain.connect(this.master)
          const level = targetDeck.level ?? 1
          const scaled = lane.map(([t, v]) => [t, v * level])
          applyLane(gain.gain, scaled)
          node.schedule({
            output: startT,
            input: Math.max(0, startInput),
            rate,
            semitones: semis,
            formantCompensation: semis !== 0,
            active: true,
          })
          targetDeck.stemBuses.push({ node, gain })
        }

        const aOutroOffset = deck.analysis?.stems?.outro_start ?? 0
        const aIn = Math.max(0, timeline.outStart - aOutroOffset)
        const bIn = Math.max(0, warp[0].input)
        const jobs = [
          attachBus(
            inc,
            bVoc,
            timeline.stems.bVocals,
            bIn,
            warp[0].rate,
            timeline.b.semitones,
          ),
          attachBus(
            inc,
            bInst,
            timeline.stems.bInst,
            bIn,
            warp[0].rate,
            timeline.b.semitones,
          ),
        ]
        if (haveA) {
          jobs.push(
            attachBus(
              deck,
              aVoc,
              timeline.stems.aVocals,
              aIn,
              deck.rateAt(startT),
              deck.semitones,
            ),
            attachBus(
              deck,
              aInst,
              timeline.stems.aInst,
              aIn,
              deck.rateAt(startT),
              deck.semitones,
            ),
          )
        }
        await Promise.all(jobs)
        // Mute main stereo strips during the stem overlap and hand back to inc's main strip at endAt.
        if (haveA) {
          applyLane(deck.fader.gain, [
            [startT, 1],
            [startT + 0.02, 0],
          ])
        }
        applyLane(inc.fader.gain, [
          [startT, 0],
          [timeline.endAt - 0.02, 0],
          [timeline.endAt, 1],
        ])
        this.onMixEvent?.({
          kind: 'stem_armed',
          fromId: deck.key,
          toId: inc.key,
          plannedType: 'stem_blend',
          actualType: 'stem_blend',
          note: `${timeline.stemMode || 'vocal_carry'} (${haveA ? '4-stem' : 'b-only'})`,
        })
      })
      .catch(() => {
        // Fallback: main 3-band blend lanes are already scheduled and unaffected.
      })
  }

  // Opportunistically fetches Track B's lossless `intro_drums` FLAC stem for `duck` transitions and wires
  // a real-time AudioWorklet envelope follower onto Track A's `duckGain` node, replacing the synthetic
  // beat-synced duck fader with a smooth base fade + real drum-driven sidechain pump.
  // Falls back cleanly to the already-scheduled synthetic duck fader if stems are absent or arrive late.
  tryArmDrumDuck(deck, inc, timeline, warp) {
    const bStemUrl = inc.track?.stemUrl
    if (!bStemUrl || !this.stemFetchFn || !deck.duckGain) return
    const parts = inc.analysis?.stems?.parts
    if (!Array.isArray(parts) || !parts.includes('intro_drums')) return
    const startT = warp[0].t
    const bIn = Math.max(0, warp[0].input)
    const neededB = Math.max(0.5, (timeline.endAt - startT) * warp[0].rate)
    const introEnd = inc.analysis?.stems?.intro_end
    if (Number.isFinite(introEnd) && bIn + neededB > introEnd + 0.5) return

    const loadDrumClip = async () => {
      const res = await this.stemFetchFn(bStemUrl('intro_drums'))
      if (!res || !res.ok) return null
      const buf = await res.arrayBuffer()
      return this.ctx.decodeAudioData(buf)
    }

    loadDrumClip()
      .then(async (drumsBuf) => {
        if (!drumsBuf) return
        if (!this.mix || this.mix.timeline !== timeline || deck.released) return
        if (this.ctx.currentTime >= startT - 0.05) return
        const clipDur =
          drumsBuf.duration ??
          (drumsBuf.sampleRate ? drumsBuf.length / drumsBuf.sampleRate : 0)
        if (bIn + neededB > clipDur + 0.5) return

        const refLevel = computeEnvelopeRefLevel(drumsBuf, bIn, neededB)
        if (refLevel < MIN_DRUM_REF_LEVEL) return

        const [drumNode, envNode] = await Promise.all([
          this.createStretch(this.ctx),
          this.createEnvelopeFollower(this.ctx, { refLevel }),
        ])
        if (!envNode) {
          drumNode.disconnect?.()
          return
        }
        const channels = []
        for (let c = 0; c < drumsBuf.numberOfChannels; c++) {
          channels.push(drumsBuf.getChannelData(c).slice())
        }
        await drumNode.addBuffers(
          channels,
          channels.map((ch) => ch.buffer),
        )
        if (
          !this.mix ||
          this.mix.timeline !== timeline ||
          deck.released ||
          this.ctx.currentTime >= startT - 0.05
        ) {
          drumNode.dropBuffers?.()
          drumNode.disconnect?.()
          envNode.disconnect?.()
          return
        }

        drumNode.connect(envNode)
        envNode.connect(deck.duckGain.gain)
        const depthParam = envNode.parameters?.get?.('depth')
        applyLane(
          depthParam,
          duckDepthLane(startT, timeline.endAt, timeline.duckDepth),
        )
        drumNode.schedule({
          output: startT,
          input: bIn,
          rate: warp[0].rate,
          semitones: 0,
          active: true,
        })
        deck.stemBuses.push({ node: drumNode, envNode })

        // Replace synthetic beat-synced duck fader with smooth base fade while real drum envelope drives duckGain.
        const firstT = Math.min(timeline.a.fader?.[0]?.[0] ?? startT, startT)
        deck.fader.gain.cancelScheduledValues(firstT)
        applyLane(deck.fader.gain, duckBaseFader(startT, timeline.endAt))
        this.onMixEvent?.({
          kind: 'drum_duck_armed',
          fromId: deck.key,
          toId: inc.key,
          plannedType: 'duck',
          actualType: 'duck',
          note: `ref=${refLevel.toFixed(3)} depth=${(timeline.duckDepth ?? 0.72).toFixed(2)}`,
        })
      })
      .catch(() => {
        // Fallback: synthetic beat-synced duck fader is already scheduled and unaffected.
      })
  }

  // The incoming deck's schedule that locks a blend onto the beats (warp.js), or null.
  lockBeats(deck, inc, timeline, rateA, diag = null) {
    return beatWarp(
      {
        aBeats: deck.analysis?.beats,
        bBeats: inc.analysis?.beats,
        aDownbeats: deck.analysis?.downbeats,
        bDownbeats: inc.analysis?.downbeats,
        outStart: timeline.outStart,
        inStart: timeline.b.input,
        endAt: timeline.endAt,
        aTimeOf: (x) => deck.timeOf(x),
        rateA,
        rateB: timeline.b.rate,
        beatsPerBar: timeline.beatsPerBar || deck.analysis?.beats_per_bar || 4,
        returnBars: timeline.b.returnBars || 0,
        loopOut: timeline.loopOut || null,
      },
      diag,
    )
  }

  applyDeckStrip(targetDeck, lanes) {
    if (!lanes) return
    if (lanes.sweepType && targetDeck.sweep) {
      if (targetDeck.sweep.type !== lanes.sweepType) {
        const now = this.ctx.currentTime
        const bypass =
          lanes.sweepType === 'lowpass' ? FILTER_BYPASS_LPF : FILTER_BYPASS_HPF
        targetDeck.sweep.frequency.cancelScheduledValues(now)
        targetDeck.sweep.frequency.setValueAtTime(bypass, now)
      }
      targetDeck.sweep.type = lanes.sweepType
    }
    if (lanes.sweepQ !== undefined && targetDeck.sweep?.Q) {
      targetDeck.sweep.Q.setValueAtTime(
        lanes.sweepQ,
        lanes.sweepFreq?.[0]?.[0] ?? this.ctx.currentTime,
      )
    }
    applyExpLane(targetDeck.sweep?.frequency, lanes.sweepFreq)
    applyLane(targetDeck.fader.gain, lanes.fader)
    applyLane(targetDeck.bass.gain, lanes.bass)
    applyLane(targetDeck.mid?.gain, lanes.mid)
    applyLane(targetDeck.high?.gain, lanes.high)
    applyLane(targetDeck.send?.gain, lanes.send)
    applyLane(targetDeck.feedback?.gain, lanes.feedback)
    applyLane(targetDeck.reverbSend?.gain, lanes.reverbSend)
  }

  startMix(deck, inc, timeline, warp = null, meta = {}) {
    const { a, b } = timeline
    if (warp) {
      inc.startAt(warp[0].t, warp[0].input, warp[0].rate, b.semitones)
      for (const w of warp.slice(1)) inc.then(w.t, w.input, w.rate)
      if (warp.loopA) {
        deck.then(warp.loopA.at, warp.loopA.start, deck.rateAt(warp.loopA.at), {
          start: warp.loopA.start,
          end: warp.loopA.end,
        })
      }
    } else {
      inc.startAt(b.startAt, b.input, b.rate, b.semitones)
    }
    timeline.lock = warp?.lock ?? null
    if (timeline.type !== 'cut') {
      const ms = (x) => `${Math.round(x * 1000)} ms`
      // eslint-disable-next-line no-console
      console.log(
        `DJ mix: ${timeline.type}`,
        warp
          ? `locked, rate ${warp[0].rate.toFixed(4)} (plan ${b.rate.toFixed(4)}); grids ${warp.lock.a.n}/${warp.lock.b.n} beats, moved ${ms(warp.lock.a.moved)}/${ms(warp.lock.b.moved)}`
          : '',
      )
    }
    if (this.onMixEvent && meta.plannedType) {
      this.onMixEvent({
        kind: meta.fellBack ? 'mix_fallback' : 'mix_start',
        fromId: deck.key,
        toId: inc.key,
        plannedType: meta.plannedType,
        actualType: timeline.type,
        warp: warp
          ? {
              locked: true,
              rate: Number(warp[0].rate.toFixed(5)),
              planRate: Number(b.rate.toFixed(5)),
              aBeats: warp.lock.a.n,
              bBeats: warp.lock.b.n,
              aMovedMs: Math.round(warp.lock.a.moved * 1000),
              bMovedMs: Math.round(warp.lock.b.moved * 1000),
              aRmsMs: Math.round((warp.lock.a.grid?.rms || 0) * 1000),
              bRmsMs: Math.round((warp.lock.b.grid?.rms || 0) * 1000),
            }
          : { locked: false, ...(meta.warpFail || {}) },
      })
    }
    if (timeline.echoDelay) {
      // An echo of one beat; a DelayNode holds at most 2 s, so very slow songs echo every half beat.
      let delay = timeline.echoDelay
      while (delay > 2) delay /= 2
      deck.delay.delayTime.setValueAtTime(delay, this.ctx.currentTime)
    }
    this.applyDeckStrip(inc, b)
    this.applyDeckStrip(deck, a)
    this.mix = { deck: inc, timeline }
  }

  cancelMix() {
    const { mix } = this
    if (!mix) return
    this.mix = null
    const now = this.ctx.currentTime
    mix.deck.halt(now)
    mix.deck.resetStrip(now, 0)
    if (this.current) {
      this.current.releaseStems()
      this.current.resetStrip(now, 1)
    }
    mix.deck.cue(mix.deck.plan ? mix.deck.plan.transition.inStart : 0)
  }

  handOver() {
    const from = this.current
    const fromPlayed = from.position(this.ctx.currentTime)
    const fromDur = from.duration
    const { deck } = this.mix
    this.mix = null
    this.incoming = null
    from.release()
    deck.releaseStems()
    deck.resetStrip(this.ctx.currentTime, 1)
    this.current = deck
    deck.metadataSent = true
    deck.readySent = true
    this.continued = true
    this.endedKey = null
    this.emit('ended', {
      key: from.key,
      continued: true,
      playedSec: fromPlayed,
      durationSec: fromDur,
    })
  }
}

// As GaplessEngine: browsers only let audio start once the user has interacted with the page.
const resumeOrFail = (ctx) => {
  const activation = navigator.userActivation
  if (activation && !activation.hasBeenActive) {
    const error = new Error('the browser did not allow audio to start')
    error.name = 'NotAllowedError'
    return Promise.reject(error)
  }
  return ctx.resume()
}
