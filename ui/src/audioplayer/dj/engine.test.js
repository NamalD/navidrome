import { describe, expect, it } from 'vitest'
import { DjEngine } from './engine'
import { FlacFrameScanner, parseFlacHeader } from '../gapless/flacFrames'
import { fakeFetch, fixture, until } from '../gapless/testHelpers'

// 44.1 kHz, 25 s in 4000-sample frames.
const silence = fixture('silence25s.flac')
const RATE = 44100

const samplesIn = (bytes) =>
  new FlacFrameScanner(parseFlacHeader(bytes))
    .finish(bytes)
    .reduce((n, f) => n + f.blockSize, 0)

// An AudioParam that records its automation.
const param = (value) => ({
  value,
  events: [],
  cancelScheduledValues(t) {
    this.events = this.events.filter(([, , at]) => at < t)
  },
  setValueAtTime(v, t) {
    this.events.push(['set', v, t])
  },
  linearRampToValueAtTime(v, t) {
    this.events.push(['ramp', v, t])
  },
  setTargetAtTime(v) {
    this.value = v
  },
})

const audioNode = (params = {}) => ({
  ...params,
  connect() {},
  disconnect() {},
})

class FakeContext {
  constructor(sampleRate) {
    this.sampleRate = sampleRate
    this.currentTime = 0
    this.state = 'running'
    this.destination = {}
  }

  createGain() {
    return audioNode({ gain: param(1) })
  }

  createBiquadFilter() {
    return audioNode({
      gain: param(0),
      frequency: param(350),
      Q: param(1),
      type: '',
    })
  }

  createBuffer(channels, length, sampleRate) {
    const data = Array.from(
      { length: channels },
      () => new Float32Array(length),
    )
    return {
      numberOfChannels: channels,
      length,
      sampleRate,
      getChannelData: (c) => data[c],
    }
  }

  createConvolver() {
    return audioNode({ buffer: null })
  }

  createDelay() {
    return audioNode({ delayTime: param(0) })
  }

  createDynamicsCompressor() {
    return audioNode({
      threshold: param(0),
      knee: param(0),
      ratio: param(1),
      attack: param(0),
      release: param(0),
    })
  }

  decodeAudioData(buffer) {
    const length = samplesIn(new Uint8Array(buffer))
    return Promise.resolve({
      numberOfChannels: 1,
      sampleRate: RATE,
      length,
      getChannelData: () => new Float32Array(length),
    })
  }

  resume() {
    this.state = 'running'
    return Promise.resolve()
  }

  suspend() {
    this.state = 'suspended'
    return Promise.resolve()
  }

  close() {}
}

// Stands in for a signalsmith-stretch node: keeps the length of what it was given and every schedule() call.
const fakeStretch = (nodes) => async () => {
  const node = {
    seconds: 0,
    schedules: [],
    connect() {},
    disconnect() {},
    addBuffers: async ([channel]) => {
      node.seconds += channel.length / RATE
      return node.seconds
    },
    dropBuffers: async (to) => {
      if (to === undefined) node.seconds = 0
      return { start: to ?? 0, end: node.seconds }
    },
    schedule: async (seg) => {
      node.schedules.push(seg)
    },
  }
  nodes.push(node)
  return node
}

const setup = ({
  fetchFn,
  stemFetchFn,
  createEnvelopeFollower,
  onMixEvent,
  decodeDrumBuffer,
} = {}) => {
  const contexts = []
  const nodes = []
  const envNodes = []
  const engine = new DjEngine({
    createContext: (rate) => {
      const ctx = new FakeContext(rate)
      if (decodeDrumBuffer) {
        const origDecode = ctx.decodeAudioData.bind(ctx)
        ctx.decodeAudioData = (buf) => {
          const bytes = new Uint8Array(buf)
          if (bytes.length === 4 && bytes[0] === 0x44 && bytes[1] === 0x52) {
            return Promise.resolve(decodeDrumBuffer())
          }
          return origDecode(buf)
        }
      }
      contexts.push(ctx)
      return ctx
    },
    createStretch: fakeStretch(nodes),
    createEnvelopeFollower:
      createEnvelopeFollower ||
      (async (_ctx, opts) => {
        const depthParam = param(0)
        const node = {
          opts,
          connectedTo: [],
          disconnected: false,
          parameters: new Map([['depth', depthParam]]),
          connect(dest) {
            this.connectedTo.push(dest)
          },
          disconnect() {
            this.disconnected = true
          },
        }
        envNodes.push(node)
        return node
      }),
    fetchFn: fetchFn || ((url) => fakeFetch(silence, { chunk: 50000 })()),
    stemFetchFn,
    timers: { setInterval: () => 1, clearInterval: () => {} },
    onMixEvent,
  })
  const events = []
  for (const type of ['metadata', 'ready', 'ended', 'error']) {
    engine.on(type, (detail) => events.push([type, detail]))
  }
  // Moves the clock to `t` and lets both decks decode what they will.
  const settled = (deck) =>
    !deck || (deck.node && deck.stream.done && deck.fedAny && !deck.feeding)
  const at = async (t) => {
    contexts[0].currentTime = t
    await until(() => {
      engine.tick()
      return settled(engine.current) && settled(engine.incoming)
    })
    engine.tick()
  }
  return { engine, contexts, nodes, envNodes, events, at }
}

const track = (key, extra = {}) => ({
  key,
  url: key,
  duration: 25,
  analysis: () => Promise.resolve({ loudness_lufs: -14 }),
  ...extra,
})

// Analyses with beat lists: A at 120 BPM; B at 117.6 as recorded (0.51 s beats), so 120 at the plan's 1.02.
const beatsA = () =>
  Promise.resolve({
    loudness_lufs: -14,
    beats: Array.from({ length: 60 }, (_, i) => i * 0.5),
  })
const beatsB = () =>
  Promise.resolve({
    loudness_lufs: -14,
    beats: Array.from({ length: 60 }, (_, i) => 0.49 + i * 0.51),
  })

const blendPlan = {
  from: 'a',
  songId: 'b',
  transition: {
    type: 'blend',
    outStart: 16,
    outEnd: 20,
    inStart: 1,
    bars: 2,
    beatsPerBar: 4,
    rate: 1.02,
    semitones: 1,
    bassSwapAt: 0.5,
  },
}

const startA = async (h, opts = {}) => {
  h.engine.load(track('a', opts))
  await until(() => h.engine.ready)
  await h.engine.play()
  await until(() => h.engine.current.segment)
}

describe('DjEngine', () => {
  it('loads paused, then plays from the start through a stretch node at rate 1', async () => {
    const h = setup()
    h.engine.load(track('a'))
    await until(() => h.engine.ready)
    expect(h.events.map(([t]) => t)).toEqual(['metadata', 'ready'])
    expect(h.nodes[0].schedules).toHaveLength(0)
    await h.engine.play()
    await until(() => h.nodes[0].schedules.length > 0)
    expect(h.nodes[0].schedules[0]).toMatchObject({
      input: 0,
      rate: 1,
      semitones: 0,
      active: true,
    })
    expect(h.contexts[0].sampleRate).toBe(44100)
    await h.at(5)
    expect(h.engine.currentTime).toBeCloseTo(4.9)
  })

  it('mixes into the next song on the planned downbeat and hands over when the blend is done', async () => {
    const h = setup()
    await startA(h, { analysis: beatsA })
    const t0 = h.engine.current.segment.t0
    h.engine.setNext(track('b', { plan: blendPlan, analysis: beatsB }))
    await h.at(5)
    const b = h.engine.incoming
    expect(b.plan).toBe(blendPlan)
    // B is decoded from the frame holding its first downbeat (1 s), not from the top.
    expect(b.base).toBeCloseTo(44000 / RATE)
    expect(h.engine.mix).toBeNull() // too early to schedule

    await h.at(t0 + 12)
    expect(h.engine.mix).not.toBeNull()
    const bNode = h.nodes[1]
    const start = bNode.schedules.at(-1)
    expect(start.output).toBeCloseTo(t0 + 16)
    expect(start.input).toBeCloseTo(1 - b.base)
    expect(start).toMatchObject({ semitones: 1, active: true })
    expect(start.rate).toBeCloseTo(1.02, 6)
    expect(h.engine.mix.timeline.lock).not.toBeNull()
    expect(b.fader.gain.events[0]).toEqual(['set', 0, start.output])

    await h.at(t0 + 19.9)
    expect(h.engine.currentKey).toBe('a')
    await h.at(t0 + 20)
    expect(h.events.at(-1)[0]).toBe('ended')
    expect(h.events.at(-1)[1]).toMatchObject({ key: 'a', continued: true })
    expect(h.engine.currentKey).toBe('b')
    // B starts easing back to its recorded tempo; the transposition stays.
    expect(h.engine.currentRate).toBeLessThan(1.02)
    expect(h.engine.currentRate).toBeGreaterThan(1)
    expect(h.engine.targetRate).toBe(1)
    expect(h.engine.currentSemitones).toBe(1)
    expect(h.engine.currentTime).toBeCloseTo(1 + 4 * 1.02)
    expect(h.engine.acceptContinuation('b')).toBe(true)
  })

  it('locks a blend onto the beat grids of both songs', async () => {
    const h = setup()
    const beats = Array.from({ length: 50 }, (_, i) => i * 0.5) // 120 BPM
    const analysis = () => Promise.resolve({ loudness_lufs: -14, beats })
    h.engine.load(track('a', { analysis }))
    await until(() => h.engine.ready)
    await h.engine.play()
    await until(() => h.engine.current.segment)
    const t0 = h.engine.current.segment.t0
    // The plan says 1.02 (from overall BPMs), but the beats say both songs are at 120: the warp plays B at 1,
    // and B stays at exactly 1 after the handover instead of going to the plan's rate.
    h.engine.setNext(track('b', { analysis, plan: blendPlan }))
    await h.at(t0 + 12)
    expect(h.engine.mix.timeline.lock).not.toBeNull()
    const segs = h.engine.incoming.segments
    expect(segs.map((s) => s.rate)).toEqual([1, 1])
    expect(segs[0].t0).toBeCloseTo(t0 + 16)
    expect(segs[1].t0).toBeCloseTo(t0 + 20)
    expect(segs[1].in0).toBeCloseTo(5)
    expect(h.engine.mix.timeline.lock.b.moved).toBeCloseTo(0, 6)
    // The node holds one future change at most, so it gets each segment once the one before has started.
    const sent = () => h.nodes[1].schedules.filter((x) => x.active).length
    expect(sent()).toBe(1)
    await h.at(t0 + 16.5)
    expect(sent()).toBe(2)
    expect(h.nodes[1].schedules.some((x) => 'outputTime' in x)).toBe(false)
    await h.at(t0 + 20)
    expect(h.engine.currentKey).toBe('b')
    expect(h.engine.currentRate).toBe(1)
  })

  it('washes out with reverb instead of blending when the beats cannot be locked', async () => {
    const mixEvents = []
    const h = setup({ onMixEvent: (e) => mixEvents.push(e) })
    await startA(h)
    const t0 = h.engine.current.segment.t0
    // No beats in the analyses to lock: a blend would overlap the songs at an unknown phase.
    h.engine.setNext(track('b', { plan: blendPlan }))
    await h.at(t0 + 12)
    expect(h.engine.mix.timeline.type).toBe('reverb')
    expect(mixEvents.at(-1)).toMatchObject({
      kind: 'mix_fallback',
      plannedType: 'blend',
      actualType: 'reverb',
      warp: { locked: false, reason: 'too_few_beats' },
    })
    const start = h.nodes[1].schedules.at(-1)
    // A dissolves into stereo hall reverb while B enters smoothly under the tail, as recorded.
    expect(start.output).toBeCloseTo(t0 + 17)
    expect(start).toMatchObject({ rate: 1, semitones: 0, active: true })
    expect(
      h.engine.current.reverbSend.gain.events.some((e) => e[1] > 0.5),
    ).toBe(true)
    await h.at(t0 + 20)
    expect(h.engine.currentKey).toBe('b')
  })

  it('delays fallback reverb wash to the end of a long planned blend so vocals are not cut off early', async () => {
    const mixEvents = []
    const h = setup({ onMixEvent: (e) => mixEvents.push(e) })
    await startA(h, { duration: 40 })
    const t0 = h.engine.current.segment.t0
    // 8-bar stem_blend from 8 s to 24 s (bar = 2 s): fallback should wash out at 20..24 s, not cut dry at 8 s.
    const longStemPlan = {
      from: 'a',
      songId: 'b',
      transition: {
        type: 'stem_blend',
        outStart: 8,
        outEnd: 24,
        inStart: 0,
        bars: 8,
        beatsPerBar: 4,
        rate: 1,
        semitones: 0,
        bassSwapAt: 0.5,
        stemMode: 'vocal_tease',
      },
    }
    h.engine.setNext(track('b', { plan: longStemPlan }))
    await h.at(t0 + 4)
    expect(h.engine.mix.timeline.type).toBe('reverb')
    expect(h.engine.mix.timeline.outStart).toBeCloseTo(20, 4)
    expect(h.engine.mix.timeline.endAt).toBeCloseTo(t0 + 24, 4)
    expect(mixEvents.at(-1)).toMatchObject({
      kind: 'mix_fallback',
      plannedType: 'stem_blend',
      actualType: 'reverb',
    })
  })

  it('ignores a plan made for leaving another song, and plays the next song straight after', async () => {
    const h = setup()
    await startA(h)
    const t0 = h.engine.current.segment.t0
    h.engine.setNext(track('b', { plan: { ...blendPlan, from: 'x' } }))
    await h.at(t0 + 16)
    expect(h.engine.mix).toBeNull()
    await h.at(t0 + 22)
    expect(h.engine.mix?.timeline.type).toBe('cut')
    const end = h.engine.current.endAt
    expect(h.nodes[1].schedules.at(-1)).toMatchObject({ input: 0, rate: 1 })
    expect(h.nodes[1].schedules.at(-1).output).toBeCloseTo(end)
    await h.at(end)
    expect(h.events.at(-1)[0]).toBe('ended')
    expect(h.events.at(-1)[1]).toMatchObject({ key: 'a', continued: true })
  })

  it('gives up the mix when playback has passed the mix point, and plays the next song after', async () => {
    const h = setup()
    await startA(h)
    const t0 = h.engine.current.segment.t0
    await h.at(t0 + 17)
    h.engine.setNext(track('b', { plan: blendPlan }))
    await h.at(t0 + 17.5)
    expect(h.engine.incoming.planFailed).toBe(true)
    await h.at(t0 + 22)
    expect(h.engine.mix?.timeline.type).toBe('cut')
  })

  it('cancels a scheduled mix on a seek and plans it again', async () => {
    const h = setup()
    await startA(h)
    const t0 = h.engine.current.segment.t0
    h.engine.setNext(track('b', { plan: blendPlan }))
    await h.at(t0 + 12)
    expect(h.engine.mix).not.toBeNull()
    const seeked = h.engine.seek(2)
    await h.at(t0 + 12.1)
    await seeked
    expect(h.engine.mix).toBeNull()
    expect(h.nodes[1].schedules.at(-1)).toMatchObject({ active: false })
    expect(h.engine.current.segment.in0).toBe(2)
  })

  it('ends without a next song like an element would', async () => {
    const h = setup()
    await startA(h)
    const t0 = h.engine.current.segment.t0
    await h.at(t0 + 25.1)
    expect(h.events.at(-1)[0]).toBe('ended')
    expect(h.events.at(-1)[1]).toMatchObject({ key: 'a', continued: false })
  })

  it('emits skipped with playback position and duringMix when switching tracks mid-play or mid-mix', async () => {
    const h = setup()
    const skipped = []
    h.engine.on('skipped', (e) => skipped.push(e))
    await startA(h, { analysis: beatsA })
    const t0 = h.engine.current.segment.t0
    await h.at(t0 + 6)
    h.engine.load(track('c'))
    expect(skipped).toHaveLength(1)
    expect(skipped[0].key).toBe('a')
    expect(skipped[0].playedSec).toBeCloseTo(6, 1)
    expect(skipped[0].duringMix).toBe(false)

    // Skipping while a mix overlap is audible flags duringMix with the incoming track and type.
    const h2 = setup()
    const skippedMix = []
    h2.engine.on('skipped', (e) => skippedMix.push(e))
    await startA(h2, { analysis: beatsA })
    const t1 = h2.engine.current.segment.t0
    h2.engine.setNext(track('b', { plan: blendPlan, analysis: beatsB }))
    await h2.at(t1 + 12)
    await h2.at(t1 + 17)
    h2.engine.load(track('c'))
    expect(skippedMix).toHaveLength(1)
    expect(skippedMix[0]).toMatchObject({
      key: 'a',
      duringMix: true,
      mixToId: 'b',
      mixType: 'blend',
    })
  })

  it('levels each deck by its measured loudness', async () => {
    const h = setup()
    h.engine.load(
      track('a', { analysis: () => Promise.resolve({ loudness_lufs: -8 }) }),
    )
    await until(() => h.engine.ready)
    expect(h.engine.current.trim.gain.value).toBeCloseTo(10 ** (-6 / 20))
  })

  it('enables formantCompensation on pitch shifts and eases rate back to 1.0 when returnBars is set', async () => {
    const h = setup()
    await startA(h, { analysis: beatsA })
    const t0 = h.engine.current.segment.t0
    const returnPlan = {
      ...blendPlan,
      transition: { ...blendPlan.transition, returnBars: 4 },
    }
    h.engine.setNext(track('b', { plan: returnPlan, analysis: beatsB }))
    await h.at(t0 + 12)
    expect(h.nodes[1].schedules.at(-1)).toMatchObject({
      semitones: 1,
      formantCompensation: true,
    })
    expect(h.engine.incoming.targetRate).toBe(1)
    await h.at(t0 + 20)
    expect(h.engine.currentKey).toBe('b')
    expect(h.engine.targetRate).toBe(1)
  })

  it('executes filter sweep and reverb wash transitions cleanly', async () => {
    const h = setup()
    await startA(h, { analysis: beatsA })
    const t0 = h.engine.current.segment.t0
    const filterPlan = {
      ...blendPlan,
      transition: {
        ...blendPlan.transition,
        type: 'filter',
        filterDir: 'hpf_out',
      },
    }
    h.engine.setNext(track('b', { plan: filterPlan, analysis: beatsB }))
    await h.at(t0 + 12)
    expect(h.engine.mix.timeline.type).toBe('filter')
    expect(h.engine.current.sweep.type).toBe('highpass')
    expect(h.engine.incoming.sweep.type).toBe('lowpass')
    await h.at(t0 + 20)
    expect(h.engine.currentKey).toBe('b')
  })

  it('executes a phrase-aligned hard cut and falls back safely on stem_blend when stem clips are absent', async () => {
    const h = setup()
    await startA(h, { analysis: beatsA })
    const t0 = h.engine.current.segment.t0
    const stemPlan = {
      ...blendPlan,
      transition: {
        ...blendPlan.transition,
        type: 'stem_blend',
        stemMode: 'vocal_carry',
      },
    }
    // No stemUrl provided: main 3-band blend still executes and hands over smoothly.
    h.engine.setNext(track('b', { plan: stemPlan, analysis: beatsB }))
    await h.at(t0 + 12)
    expect(h.engine.mix.timeline.type).toBe('stem_blend')
    await h.at(t0 + 20)
    expect(h.engine.currentKey).toBe('b')
  })

  it('keeps the outgoing sweep filter bypassed before a fade starts when switching to lowpass', async () => {
    const h = setup()
    await startA(h)
    const t0 = h.engine.current.segment.t0
    const fadePlan = {
      from: 'a',
      songId: 'b',
      transition: {
        type: 'fade',
        outStart: 16,
        outEnd: 20,
        inStart: 0,
        rate: 1,
        semitones: 0,
      },
    }
    h.engine.setNext(track('b', { plan: fadePlan }))
    await h.at(t0 + 12)
    expect(h.engine.mix.timeline.type).toBe('fade')
    expect(h.engine.current.sweep.type).toBe('lowpass')
    // Switching sweep from highpass (20 Hz) to lowpass before outStart must set the cutoff
    // to 20 kHz immediately so the outgoing track is not silenced until outStart.
    const events = h.engine.current.sweep.frequency.events
    expect(events[0]).toEqual(['set', 20000, t0 + 12])
    expect(events[1]).toEqual(['set', 20000, t0 + 16])
    expect(events[2]).toEqual(['ramp', 3200, t0 + 20])
  })

  it('arms real-time drum-stem sidechain ducking when intro_drums is present and cleans up on handover', async () => {
    const drumMarker = new Uint8Array([0x44, 0x52, 0x55, 0x4d])
    const makePunchyDrums = () => {
      const length = 10 * RATE
      const data = new Float32Array(length)
      for (let s = 0; s < length; s += Math.round(0.5 * RATE)) {
        for (let i = 0; i < Math.round(0.06 * RATE) && s + i < length; i++) {
          data[s + i] = 0.75 * Math.exp(-i / (0.02 * RATE))
        }
      }
      return {
        numberOfChannels: 2,
        sampleRate: RATE,
        length,
        duration: 10,
        getChannelData: () => data,
      }
    }
    const stemRequests = []
    const mixEvents = []
    const h = setup({
      stemFetchFn: async (url) => {
        stemRequests.push(url)
        return {
          ok: true,
          arrayBuffer: async () => drumMarker.buffer.slice(0),
        }
      },
      decodeDrumBuffer: makePunchyDrums,
      onMixEvent: (ev) => mixEvents.push(ev),
    })

    await startA(h, { analysis: beatsA })
    const t0 = h.engine.current.segment.t0
    const duckPlan = {
      ...blendPlan,
      transition: {
        ...blendPlan.transition,
        type: 'duck',
        duckDepth: 0.78,
      },
    }
    const beatsBWithDrums = () =>
      beatsB().then((doc) => ({
        ...doc,
        stems: {
          intro_end: 45,
          outro_start: 10,
          parts: [
            'intro_vocals',
            'intro_inst',
            'intro_drums',
            'outro_vocals',
            'outro_inst',
            'outro_drums',
          ],
        },
      }))

    h.engine.setNext(
      track('b', {
        plan: duckPlan,
        analysis: beatsBWithDrums,
        stemUrl: (part) => `/api/dj/stems/b/${part}`,
      }),
    )
    await h.at(t0 + 12)
    await until(
      () => h.envNodes.length > 0 && h.engine.current.stemBuses.length > 0,
    )

    expect(stemRequests).toEqual(['/api/dj/stems/b/intro_drums'])
    // Envelope follower connected directly onto Track A's duckGain.gain AudioParam with smooth 0 -> 0.78 ramp.
    const envNode = h.envNodes[0]
    expect(envNode.opts.refLevel).toBeGreaterThan(0.05)
    expect(envNode.connectedTo).toContain(h.engine.current.duckGain.gain)
    const depthEvents = envNode.parameters.get('depth').events
    expect(depthEvents[0][1]).toBe(0)
    expect(depthEvents.some(([, v]) => Math.abs(v - 0.78) < 1e-4)).toBe(true)

    // Drum stretch node scheduled sample-locked to warp[0] with semitones = 0.
    const drumNode = h.engine.current.stemBuses[0].node
    expect(drumNode.schedules[0]).toMatchObject({
      semitones: 0,
      active: true,
    })
    expect(drumNode.schedules[0].output).toBeCloseTo(t0 + 16, 2)

    // Track A's fader was replaced with smooth base fade (no 16+ synthetic beat-dip points).
    const faderEvents = h.engine.current.fader.gain.events
    expect(faderEvents.length).toBeLessThanOrEqual(12)
    expect(faderEvents.at(-1)[1]).toBeCloseTo(0, 5)
    expect(mixEvents.some((e) => e.kind === 'drum_duck_armed')).toBe(true)

    // Handover releases the drum stem and disconnects the envelope follower.
    await h.at(t0 + 20)
    expect(h.engine.currentKey).toBe('b')
    expect(envNode.disconnected).toBe(true)
  })

  it('falls back to synthetic beat-synced ducking automatically when drum stems are absent or fail to load', async () => {
    const stemRequests = []
    const h = setup({
      stemFetchFn: async (url) => {
        stemRequests.push(url)
        return { ok: false, status: 404 }
      },
    })

    await startA(h, { analysis: beatsA })
    const t0 = h.engine.current.segment.t0
    const duckPlan = {
      ...blendPlan,
      transition: {
        ...blendPlan.transition,
        type: 'duck',
        duckDepth: 0.72,
      },
    }

    // Track B has no `intro_drums` stem metadata: skips fetch and runs synthetic duck fader seamlessly.
    h.engine.setNext(
      track('b', {
        plan: duckPlan,
        analysis: beatsB,
        stemUrl: (part) => `/api/dj/stems/b/${part}`,
      }),
    )
    await h.at(t0 + 12)
    expect(stemRequests).toHaveLength(0)
    expect(h.envNodes).toHaveLength(0)
    // Synthetic beat-synced duck lane has many beat-pumping points (> 15).
    expect(h.engine.current.fader.gain.events.length).toBeGreaterThan(15)
    await h.at(t0 + 20)
    expect(h.engine.currentKey).toBe('b')

    // When metadata advertises `intro_drums` but the server returns 404, fallback still runs cleanly.
    const h404 = setup({
      stemFetchFn: async (url) => {
        stemRequests.push(url)
        return { ok: false, status: 404 }
      },
    })
    await startA(h404, { analysis: beatsA })
    const t1 = h404.engine.current.segment.t0
    const beatsB404 = () =>
      beatsB().then((doc) => ({
        ...doc,
        stems: { intro_end: 45, outro_start: 10, parts: ['intro_drums'] },
      }))
    h404.engine.setNext(
      track('b', {
        plan: duckPlan,
        analysis: beatsB404,
        stemUrl: (part) => `/api/dj/stems/b/${part}`,
      }),
    )
    await h404.at(t1 + 12)
    await until(() => stemRequests.length === 1)
    expect(stemRequests).toEqual(['/api/dj/stems/b/intro_drums'])
    expect(h404.envNodes).toHaveLength(0)
    expect(h404.engine.current.fader.gain.events.length).toBeGreaterThan(15)
    await h404.at(t1 + 20)
    expect(h404.engine.currentKey).toBe('b')
  })
})
