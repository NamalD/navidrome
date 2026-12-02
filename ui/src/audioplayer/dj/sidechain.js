// Real-time drum-stem sidechain envelope follower for live browser `duck` transitions.
//
// Matches the offline Showcase 2B / Showcase 3 envelope follower (`contrib/djanalysis/djanalysis/micromix.py`):
//   - Mono rectified peak/amplitude detection: s = 0.5 * (|L| + |R|)
//   - Fast attack (8 ms) so kicks and snares punch cleanly through Track A
//   - Musical release (110 ms) so Track A breathes smoothly between hits
//   - Normalized against the transition window's 97th-percentile drum level (`refLevel`)
//   - Outputs a negative gain-modulation offset in [-(1 - MIN_DUCK_GAIN), 0] intended to drive a GainNode
//     whose intrinsic value is 1.0 (`deck.duckGain.gain`), yielding sample-accurate gain in [MIN_DUCK_GAIN, 1.0].

export const ENVELOPE_ATTACK_SEC = 0.008
export const ENVELOPE_RELEASE_SEC = 0.11
export const MIN_DUCK_GAIN = 0.08
export const MIN_DRUM_REF_LEVEL = 0.008
export const WORKLET_NAME = 'dj-drum-envelope-follower'

const registeredContexts = new WeakMap()
let cachedWorkletUrl = null

// Computes the 97th-percentile drum envelope level across [startSec, startSec + durSec] of a decoded
// `intro_drums` AudioBuffer so quiet and loud drum masters pump Track A to the same musical depth.
export const computeEnvelopeRefLevel = (
  audioBuffer,
  startSec = 0,
  durSec = Infinity,
) => {
  if (!audioBuffer || !audioBuffer.numberOfChannels || !audioBuffer.length) {
    return 0
  }
  const sr = audioBuffer.sampleRate || 44100
  const s0 = Math.max(
    0,
    Math.min(audioBuffer.length, Math.round(startSec * sr)),
  )
  const rawEnd = Number.isFinite(durSec)
    ? Math.round((startSec + durSec) * sr)
    : audioBuffer.length
  const s1 = Math.max(s0, Math.min(audioBuffer.length, rawEnd))
  const len = s1 - s0
  if (len < 16) return 0

  const ch0 = audioBuffer.getChannelData(0)
  const ch1 =
    audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : null
  const atk = Math.exp(-1 / (ENVELOPE_ATTACK_SEC * sr))
  const rel = Math.exp(-1 / (ENVELOPE_RELEASE_SEC * sr))
  const stride = len > 4096 ? 32 : 1
  const samples = new Float32Array(Math.ceil(len / stride))
  let env = 0
  let outIdx = 0

  for (let i = s0; i < s1; i++) {
    const a0 = Math.abs(ch0[i])
    const s = ch1 ? 0.5 * (a0 + Math.abs(ch1[i])) : a0
    const safe = Number.isFinite(s) ? s : 0
    const coeff = safe > env ? atk : rel
    env = coeff * env + (1 - coeff) * safe
    if ((i - s0) % stride === 0 && outIdx < samples.length) {
      samples[outIdx++] = env
    }
  }
  if (outIdx === 0) return 0
  const view = samples.subarray(0, outIdx)
  view.sort()
  const idx = Math.min(outIdx - 1, Math.floor((outIdx - 1) * 0.97))
  return Number.isFinite(view[idx]) ? view[idx] : 0
}

// Pure-JS DSP kernel matching the AudioWorkletProcessor block-for-block (also used directly in unit tests).
export const createEnvelopeFollowerProcessor = ({
  sampleRate = 44100,
  refLevel = 0.2,
  attackSec = ENVELOPE_ATTACK_SEC,
  releaseSec = ENVELOPE_RELEASE_SEC,
  minGain = MIN_DUCK_GAIN,
} = {}) => {
  const sr = Math.max(1, sampleRate)
  const atk = Math.exp(-1 / (Math.max(1e-4, attackSec) * sr))
  const rel = Math.exp(-1 / (Math.max(1e-4, releaseSec) * sr))
  const invRef = 1 / Math.max(1e-6, refLevel)
  const floor = Math.max(0.01, Math.min(1, minGain))
  let env = 0

  return {
    get state() {
      return env
    },
    processBlock(inputChannels, outputChannel, depthValues) {
      const n = outputChannel.length
      const ch0 =
        inputChannels && inputChannels.length > 0 ? inputChannels[0] : null
      const ch1 =
        inputChannels && inputChannels.length > 1 ? inputChannels[1] : null
      const dLen = depthValues ? depthValues.length : 0
      const d0 = dLen > 0 ? depthValues[0] : 0
      for (let i = 0; i < n; i++) {
        let s = 0
        if (ch0) {
          const a0 = Math.abs(ch0[i])
          s = ch1 ? 0.5 * (a0 + Math.abs(ch1[i])) : a0
          if (!Number.isFinite(s)) s = 0
        }
        const coeff = s > env ? atk : rel
        env = coeff * env + (1 - coeff) * s
        const d = dLen > 1 ? depthValues[i] : d0
        if (d <= 1e-5 || env <= 1e-7) {
          outputChannel[i] = 0
          continue
        }
        const norm = env * invRef
        const clampedEnv = norm > 1 ? 1 : norm
        const target = 1 - d * clampedEnv
        const gain = target < floor ? floor : target > 1 ? 1 : target
        outputChannel[i] = gain - 1
      }
    },
  }
}

const workletModuleCode = () => `
class DrumEnvelopeFollowerProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      {
        name: 'depth',
        defaultValue: 0,
        minValue: 0,
        maxValue: 0.95,
        automationRate: 'a-rate',
      },
    ]
  }

  constructor(options) {
    super()
    const opts = (options && options.processorOptions) || {}
    const sr = Math.max(1, sampleRate)
    const attackSec = Math.max(1e-4, opts.attackSec ?? ${ENVELOPE_ATTACK_SEC})
    const releaseSec = Math.max(1e-4, opts.releaseSec ?? ${ENVELOPE_RELEASE_SEC})
    this.atk = Math.exp(-1 / (attackSec * sr))
    this.rel = Math.exp(-1 / (releaseSec * sr))
    this.invRef = 1 / Math.max(1e-6, opts.refLevel ?? 0.2)
    this.floor = Math.max(0.01, Math.min(1, opts.minGain ?? ${MIN_DUCK_GAIN}))
    this.env = 0
  }

  process(inputs, outputs, parameters) {
    const out = outputs[0] && outputs[0][0]
    if (!out) return true
    const input = inputs[0]
    const ch0 = input && input.length > 0 ? input[0] : null
    const ch1 = input && input.length > 1 ? input[1] : null
    const depth = parameters.depth
    const dLen = depth ? depth.length : 0
    const d0 = dLen > 0 ? depth[0] : 0
    const atk = this.atk
    const rel = this.rel
    const invRef = this.invRef
    const floor = this.floor
    let env = this.env

    for (let i = 0; i < out.length; i++) {
      let s = 0
      if (ch0) {
        const a0 = Math.abs(ch0[i])
        s = ch1 ? 0.5 * (a0 + Math.abs(ch1[i])) : a0
        if (!Number.isFinite(s)) s = 0
      }
      const coeff = s > env ? atk : rel
      env = coeff * env + (1 - coeff) * s
      const d = dLen > 1 ? depth[i] : d0
      if (d <= 1e-5 || env <= 1e-7) {
        out[i] = 0
        continue
      }
      const norm = env * invRef
      const clampedEnv = norm > 1 ? 1 : norm
      const target = 1 - d * clampedEnv
      const gain = target < floor ? floor : target > 1 ? 1 : target
      out[i] = gain - 1
    }

    this.env = env
    return true
  }
}

registerProcessor(${JSON.stringify(WORKLET_NAME)}, DrumEnvelopeFollowerProcessor)
`

const ensureWorkletModule = (ctx) => {
  if (!registeredContexts.has(ctx)) {
    if (!cachedWorkletUrl) {
      cachedWorkletUrl = URL.createObjectURL(
        new Blob([workletModuleCode()], { type: 'text/javascript' }),
      )
    }
    const p = ctx.audioWorklet.addModule(cachedWorkletUrl).catch((err) => {
      registeredContexts.delete(ctx)
      throw err
    })
    registeredContexts.set(ctx, p)
  }
  return registeredContexts.get(ctx)
}

// Creates a real-time AudioWorkletNode that follows Track B's drum stem envelope and outputs a negative
// gain-modulation signal for Track A's `duckGain.gain` AudioParam. Returns null if AudioWorklet is unavailable.
export const createDrumEnvelopeNode = async (
  ctx,
  {
    refLevel,
    attackSec = ENVELOPE_ATTACK_SEC,
    releaseSec = ENVELOPE_RELEASE_SEC,
    minGain = MIN_DUCK_GAIN,
  },
) => {
  if (
    typeof AudioWorkletNode !== 'function' ||
    !ctx?.audioWorklet ||
    typeof ctx.audioWorklet.addModule !== 'function'
  ) {
    return null
  }
  await ensureWorkletModule(ctx)
  return new AudioWorkletNode(ctx, WORKLET_NAME, {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [1],
    processorOptions: {
      refLevel,
      attackSec,
      releaseSec,
      minGain,
    },
  })
}
