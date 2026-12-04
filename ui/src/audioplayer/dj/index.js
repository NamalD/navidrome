import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useDispatch } from 'react-redux'
import { DjEngine } from './engine'
import { attachGaplessFacade } from '../gapless/mediaFacade'
import { createSessionKeeper } from '../gapless/sessionKeeper'
import {
  canDecodeFlac,
  isGaplessSupported,
  nextQueueItem,
  songIdFromStreamUrl,
} from '../gapless'
import { createDecisionService } from '../../transcode/decisionService'
import { fetchTranscodeDecision } from '../../transcode/fetchDecision'
import { httpClient } from '../../dataProvider'
import {
  clientUniqueId,
  clientUniqueIdHeader,
} from '../../dataProvider/httpClient'
import config from '../../config'
import { REST_URL } from '../../consts'
import { baseUrl } from '../../utils'
import subsonic from '../../subsonic'
import { addTracks, setDjMode, setTrack, syncQueue } from '../../actions'
import { processSongsForPlayback } from '../../common/playbackActions'
import { fetchContinuation } from '../useEndlessPlay'
import { getEffectiveMood } from '../djMoodUtils'
import { feedbackKey, postFeedback, putFeedback } from './feedback'
import {
  buildPlayOutcomeEvent,
  createSessionId,
  detectQueueOverride,
  isSessionActive,
} from './outcomes'
import {
  DEFAULT_LOOKAHEAD,
  MAX_LOOKAHEAD,
  createWalk,
  dropAutoAdded,
  lookaheadTarget,
  walkParams,
  walkProgress,
} from './walk'

export const isDjSupported = () =>
  isGaplessSupported() && typeof window.AudioWorkletNode === 'function'

// Every song as 44.1 kHz, 16-bit FLAC: FLAC files at that rate as they are, everything else converted. The mixer
// runs at 44.1 kHz and never resamples, and hi-res files (96 and 192 kHz) download at a fraction of their size.
export const DJ_PROFILE = {
  name: 'NavidromeDJ',
  platform: typeof navigator !== 'undefined' ? navigator.userAgent : '',
  directPlayProfiles: [
    { containers: ['flac'], audioCodecs: ['flac'], protocols: ['http'] },
  ],
  transcodingProfiles: [
    { container: 'flac', audioCodec: 'flac', protocol: 'http' },
  ],
  codecProfiles: [
    {
      type: 'AudioCodec',
      name: 'flac',
      limitations: [
        {
          name: 'audioSamplerate',
          comparison: 'Equals',
          values: ['44100'],
          required: true,
        },
        {
          name: 'audioBitdepth',
          comparison: 'LessThanEqual',
          values: ['16'],
          required: true,
        },
      ],
    },
  ],
}

const djDecisions = createDecisionService(fetchTranscodeDecision)
djDecisions.setProfile(DJ_PROFILE)

const analyses = new Map()
const resolvedAnalyses = new Map()
// A song's analysis (contrib/djanalysis), or null when it has none. Kept for the session.
export const fetchAnalysis = (id) => {
  if (!analyses.has(id)) {
    const p = httpClient(`${REST_URL}/dj/analysis/${encodeURIComponent(id)}`)
      .then(({ json }) => {
        resolvedAnalyses.set(id, json)
        return json
      })
      .catch(() => null)
    analyses.set(id, p)
    if (analyses.size > 80) {
      const oldest = analyses.keys().next().value
      analyses.delete(oldest)
      resolvedAnalyses.delete(oldest)
    }
  }
  return analyses.get(id)
}

// Saves a user mood override (or `{ reset: true }`) for song `id` and refreshes the cached analysis.
export const saveMoodOverride = async (id, payload) => {
  try {
    const { json } = await httpClient(
      `${REST_URL}/dj/analysis/${encodeURIComponent(id)}/mood`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      },
    )
    resolvedAnalyses.set(id, json)
    analyses.set(id, Promise.resolve(json))
    return json
  } catch {
    return null
  }
}

export const djStemUrl = (id, part) =>
  baseUrl(
    `${REST_URL}/dj/stems/${encodeURIComponent(id)}/${encodeURIComponent(part)}`,
  )

const fetchDjStem = (url, options = {}) => {
  const headers = new Headers(options.headers || {})
  headers.set(clientUniqueIdHeader, clientUniqueId)
  const token = localStorage.getItem('token')
  if (token) {
    headers.set('X-ND-Authorization', `Bearer ${token}`)
  }
  return fetch(url, { ...options, headers })
}

// Asks the planner how to leave `current`: into a song of its choosing, or into `next` when given. Resolves to
// the plan (with `from` set to `current`), or null when there is none (a song not analysed, nothing left).
export const fetchPlan = async ({
  current,
  next,
  rate = 1,
  semitones = 0,
  exclude = [],
  history = [],
  lastTransition = '',
  explain = false,
}) => {
  const params = new URLSearchParams({
    current,
    rate: String(rate),
    semitones: String(semitones),
  })
  if (next) params.set('next', next)
  if (exclude.length) params.set('exclude', exclude.join(','))
  if (history.length) params.set('history', history.slice(-5).join(','))
  if (lastTransition) params.set('lastTransition', lastTransition)
  // Debug mode: the planner says why it picked each song (Plan.explain).
  if (explain) params.set('explain', '1')
  try {
    const { json } = await httpClient(`${REST_URL}/dj/next?${params}`)
    return { ...json, from: current }
  } catch {
    return null
  }
}

// Plans `count` upcoming tracks via multi-step beam search along the energy wave, or along `walk` (see walk.js).
export const fetchSet = async ({
  current,
  count = DEFAULT_LOOKAHEAD,
  rate = 1,
  semitones = 0,
  step = 0,
  exclude = [],
  history = [],
  lastTransition = '',
  walk = null,
  explain = false,
}) => {
  const params = new URLSearchParams({
    current,
    count: String(count),
    rate: String(rate),
    semitones: String(semitones),
    step: String(step),
    ...walkParams(walk),
  })
  if (exclude.length) params.set('exclude', exclude.join(','))
  if (history.length) params.set('history', history.slice(-6).join(','))
  if (lastTransition) params.set('lastTransition', lastTransition)
  // Debug mode: the planner says why it picked each song (Plan.explain).
  if (explain) params.set('explain', '1')
  try {
    const { json } = await httpClient(`${REST_URL}/dj/set?${params}`)
    return Array.isArray(json?.tracks) ? json.tracks : null
  } catch {
    return null
  }
}

// Reorders `trackIds` into the smoothest DJ set ("Smart DJ Order"), pinning `currentId` at index 0 if given.
export const fetchSequence = async ({
  trackIds,
  currentId = '',
  rate = 1,
  semitones = 0,
}) => {
  try {
    const { json } = await httpClient(`${REST_URL}/dj/sequence`, {
      method: 'POST',
      body: JSON.stringify({ trackIds, currentId, rate, semitones }),
    })
    return json
  } catch {
    return null
  }
}

const fetchSong = async (id) => {
  const res = await httpClient(subsonic.url('getSong', id))
  const data = res.json['subsonic-response']
  if (data.status !== 'ok') throw new Error(data.error?.message || 'getSong')
  return data.song
}

const planKey = (from, to) => `${from}>${to}`

const trackFor = (item, plan) => ({
  key: item.trackId,
  url: () => djDecisions.resolveStreamUrl(item.trackId),
  stemUrl: (part) => djStemUrl(item.trackId, part),
  gain: 1,
  duration: item.duration,
  analysis: () => fetchAnalysis(item.trackId),
  plan: plan || null,
})

// "Start DJ mix" on a song (a song list record): a new queue of just that song, played in DJ mode, so the mixer
// plans a rolling multi-track set from it.
export const startDjMix = (dispatch, record) => {
  dispatch(setDjMode(true))
  dispatch(setTrack(record))
}

// While `enabled`, songs play through the DJ mixer (engine.js) behind the player's <audio> element.
// In endless mode it keeps a rolling 3-track lookahead via GET /api/dj/set (the rest of the walk, up to 16 tracks,
// while a mood walk chosen with `chooseWalk` is under way); for user-queued tracks it plans
// transitions cleanly and exposes `smartOrderQueue` (POST /api/dj/sequence) for one-click Smart DJ Order.
export const useDjPlayback = ({
  audioInstance,
  playerState,
  enabled,
  explain = false,
}) => {
  const dispatch = useDispatch()
  const engineRef = useRef(null)
  const latest = useRef(playerState)
  latest.current = playerState
  const explainRef = useRef(explain)
  explainRef.current = explain
  const plans = useRef(new Map())
  const picking = useRef(new Set())
  const autoExtended = useRef(false)
  const lastTransition = useRef('')
  // Song IDs the DJ queued itself, so a new walk can replace the ones not yet played.
  const autoAddedIds = useRef(new Set())
  // The mood walk under way (walk.js), mirrored in a ref for the planning effect. walkGen counts walk changes
  // so set requests made for an earlier walk are dropped when they answer.
  const [walk, setWalk] = useState(null)
  const walkRef = useRef(null)
  const walkGen = useRef(0)
  const [plansVersion, setPlansVersion] = useState(0)
  const [moodVersion, setMoodVersion] = useState(0)
  const [sequencing, setSequencing] = useState(false)
  // The mixer's last mix_start/mix_fallback report per song pair (planKey), kept to go with a rating of it.
  const mixEvents = useRef(new Map())
  // Per-DJ-session ID and last user interaction timestamp (for passive listening outcomes and AFK filtering).
  const sessionIdRef = useRef(null)
  const lastInteractionRef = useRef(Date.now())
  const suppressOverrideRef = useRef(false)
  const prevQueueSnapRef = useRef({ playingId: null, nextId: null })
  const logEventRef = useRef(null)
  // The listener's ratings this session, by feedbackKey: { id, rating, comment, tags, pending, error }.
  const feedback = useRef(new Map())
  const [feedbackVersion, setFeedbackVersion] = useState(0)
  const mounted = useRef(true)
  useEffect(
    () => () => {
      mounted.current = false
    },
    [],
  )
  const wanted = enabled && !!audioInstance && isDjSupported()
  const [decodes, setDecodes] = useState(null)
  const active = wanted && decodes === true

  // Where playback was before the engines swap (read during render, before the old one detaches), so the new
  // one carries on from there.
  const snapshot = useRef(null)
  const wasActive = useRef(active)
  const seen = useRef({ wanted, active })
  if (
    (seen.current.wanted !== wanted || seen.current.active !== active) &&
    audioInstance
  ) {
    seen.current = { wanted, active }
    snapshot.current ??= {
      key: latest.current.current?.trackId,
      time: audioInstance.currentTime,
      playing: !audioInstance.paused,
    }
  }

  useEffect(() => {
    if (!wanted || decodes !== null) return undefined
    let live = true
    canDecodeFlac().then((ok) => live && setDecodes(ok))
    return () => {
      live = false
    }
  }, [wanted, decodes])

  useEffect(() => {
    if (!active) return undefined
    const sid = createSessionId()
    sessionIdRef.current = sid
    lastInteractionRef.current = Date.now()
    const markActive = () => {
      lastInteractionRef.current = Date.now()
    }
    window.addEventListener('pointerdown', markActive, { passive: true })
    window.addEventListener('keydown', markActive, { passive: true })

    const reportMixEvent = (event) => {
      if (
        event?.fromId &&
        event?.toId &&
        (event.kind === 'mix_start' || event.kind === 'mix_fallback')
      ) {
        mixEvents.current.set(planKey(event.fromId, event.toId), event)
        if (mixEvents.current.size > 64) {
          mixEvents.current.delete(mixEvents.current.keys().next().value)
        }
      }
      httpClient(`${REST_URL}/dj/log`, {
        method: 'POST',
        body: JSON.stringify({
          sessionId: sid,
          uiVersion: config.version,
          ...event,
        }),
      }).catch(() => {})
    }
    logEventRef.current = reportMixEvent

    const prevTrackBefore = (trackId) => {
      const q = latest.current?.queue || []
      const idx = q.findIndex((i) => i.trackId === trackId)
      return idx > 0 ? q[idx - 1]?.trackId || '' : ''
    }

    const engine = new DjEngine({
      onMixEvent: reportMixEvent,
      stemFetchFn: fetchDjStem,
    })
    const offEnded = engine.on('ended', ({ key, playedSec, durationSec }) => {
      if (!key) return
      const fromId = prevTrackBefore(key)
      const pair = fromId ? planKey(fromId, key) : null
      const plan = pair ? plans.current.get(pair) : null
      const mix = pair ? mixEvents.current.get(pair) : null
      reportMixEvent(
        buildPlayOutcomeEvent({
          sessionId: sid,
          uiVersion: config.version,
          fromId,
          toId: key,
          autoAdded: autoAddedIds.current.has(key),
          activeSession: isSessionActive(lastInteractionRef.current),
          plannedType: plan?.transition?.type || mix?.plannedType || '',
          actualType: mix?.actualType || plan?.transition?.type || '',
          naturalEnd: true,
          playedSec,
          durationSec,
        }),
      )
    })
    const offSkipped = engine.on(
      'skipped',
      ({ key, playedSec, durationSec, duringMix, mixToId, mixType }) => {
        markActive()
        if (duringMix && mixToId) {
          const pair = planKey(key, mixToId)
          const plan = plans.current.get(pair)
          const mix = mixEvents.current.get(pair)
          reportMixEvent(
            buildPlayOutcomeEvent({
              sessionId: sid,
              uiVersion: config.version,
              fromId: key,
              toId: mixToId,
              autoAdded: autoAddedIds.current.has(mixToId),
              activeSession: true,
              plannedType: plan?.transition?.type || mix?.plannedType || '',
              actualType: mixType || mix?.actualType || '',
              skippedDuringMix: true,
              playedSec,
              durationSec,
            }),
          )
          return
        }
        if (!key) return
        const fromId = prevTrackBefore(key)
        const pair = fromId ? planKey(fromId, key) : null
        const plan = pair ? plans.current.get(pair) : null
        const mix = pair ? mixEvents.current.get(pair) : null
        reportMixEvent(
          buildPlayOutcomeEvent({
            sessionId: sid,
            uiVersion: config.version,
            fromId,
            toId: key,
            autoAdded: autoAddedIds.current.has(key),
            activeSession: true,
            plannedType: plan?.transition?.type || mix?.plannedType || '',
            actualType: mix?.actualType || plan?.transition?.type || '',
            naturalEnd: false,
            playedSec,
            durationSec,
          }),
        )
      },
    )
    const keeper = createSessionKeeper()
    const resolveTrack = (src) => {
      const id = songIdFromStreamUrl(src)
      if (!id) return null
      const ps = latest.current
      const item = (ps.current?.trackId === id && ps.current) ||
        ps.queue.find((i) => i.trackId === id) || { trackId: id }
      if (item.isRadio) return null
      return trackFor(item)
    }
    const detach = attachGaplessFacade(audioInstance, engine, {
      resolveTrack,
      keeper,
    })
    engineRef.current = engine
    return () => {
      offEnded()
      offSkipped()
      window.removeEventListener('pointerdown', markActive)
      window.removeEventListener('keydown', markActive)
      logEventRef.current = null
      sessionIdRef.current = null
      engineRef.current = null
      detach()
      engine.destroy()
      keeper.destroy()
    }
  }, [active, audioInstance])

  // After switching engines, carry on where the last one was.
  useEffect(() => {
    if (wasActive.current === active) {
      if (!wanted) snapshot.current = null
      return
    }
    wasActive.current = active
    const snap = snapshot.current
    snapshot.current = null
    if (!snap || !audioInstance || !snap.playing) return
    if (snap.key !== latest.current.current?.trackId) return
    const resume = () => {
      if (snap.time > 1) audioInstance.currentTime = snap.time
      audioInstance.play().catch(() => {})
    }
    if (audioInstance.readyState >= 1) resume()
    else
      audioInstance.addEventListener('loadedmetadata', resume, { once: true })
  }, [active, wanted, audioInstance])

  // Keep the next song(s) lined up with transitions.
  const current = playerState.current
  const queueLen = playerState.queue?.length || 0
  const next = active ? nextQueueItem(playerState) : null
  const currentId = current?.isRadio ? null : current?.trackId
  const nextId = next?.trackId
  const [currentBpm, setCurrentBpm] = useState(null)
  const [currentAnalysed, setCurrentAnalysed] = useState(null)
  const [planningKey, setPlanningKey] = useState(null)
  const [pickingUuid, setPickingUuid] = useState(null)

  useEffect(() => {
    if (!active || !currentId) {
      setCurrentBpm(null)
      setCurrentAnalysed(null)
      return undefined
    }
    let live = true
    setCurrentAnalysed(null)
    fetchAnalysis(currentId).then((analysis) => {
      if (!live) return
      setCurrentAnalysed(Boolean(analysis))
      const bpm = Number(analysis?.bpm)
      setCurrentBpm(Number.isFinite(bpm) && bpm > 0 ? Math.round(bpm) : null)
      setMoodVersion((v) => v + 1)
    })
    return () => {
      live = false
    }
  }, [active, currentId])

  // Pre-fetch analyses for upcoming queued tracks so mood pills display in QueuePanel.
  const queueIdsKey = (playerState.queue || [])
    .slice(0, 20)
    .map((i) => i.trackId)
    .join(',')
  useEffect(() => {
    if (!active) return undefined
    let live = true
    const ps = latest.current
    const idx = ps.queue.findIndex((i) => i.uuid === ps.current?.uuid)
    const start = Math.max(0, idx)
    const ids = ps.queue
      .slice(start, start + 8)
      .map((i) => i.trackId)
      .filter((id) => id && !resolvedAnalyses.has(id))
    if (ids.length === 0) return undefined
    Promise.all(ids.map((id) => fetchAnalysis(id))).then(() => {
      if (live) setMoodVersion((v) => v + 1)
    })
    return () => {
      live = false
    }
  }, [active, currentId, queueIdsKey])

  useEffect(() => {
    const engine = engineRef.current
    if (!engine || !currentId) return undefined
    const ps = latest.current
    const index = ps.queue.findIndex((i) => i.uuid === ps.current?.uuid)
    const history = ps.queue.slice(0, Math.max(0, index)).map((i) => i.trackId)
    const remainingAhead = index >= 0 ? ps.queue.length - 1 - index : 0
    const settledRate = engine.currentKey === currentId ? engine.targetRate : 1
    const curSemis =
      engine.currentKey === currentId ? engine.currentSemitones : 0

    const request = {
      current: currentId,
      rate: settledRate,
      semitones: curSemis,
      exclude: ps.queue.map((i) => i.trackId),
      history,
      lastTransition: lastTransition.current,
      explain: explainRef.current,
    }

    if (nextId) {
      const key = planKey(currentId, nextId)
      const known = plans.current.has(key)
      const existingPlan = plans.current.get(key)
      engine.setNext(trackFor(next, existingPlan))
      if (existingPlan?.transition?.type) {
        lastTransition.current = existingPlan.transition.type
      }
      if (!known) {
        plans.current.set(key, null)
        setPlanningKey(key)
        fetchPlan({ ...request, next: nextId }).then((plan) => {
          plans.current.set(key, plan)
          if (plan?.transition?.type) {
            lastTransition.current = plan.transition.type
          }
          if (mounted.current) {
            setPlanningKey((cur) => (cur === key ? null : cur))
            setPlansVersion((v) => v + 1)
          }
        })
      }
    } else {
      engine.setNext(null)
    }

    // Endless DJ rolling lookahead: when queue reaches the end (or an auto-extended queue drops below the
    // lookahead target: 3 songs, or the rest of a mood walk), plan the next batch via GET /api/dj/set.
    const { mode } = ps
    if (mode === 'singleLoop' || mode === 'shufflePlay') return
    const currentWalk = walkRef.current
    const target = lookaheadTarget(currentWalk, index)
    const needsBatch =
      !nextId || (autoExtended.current && remainingAhead < target)
    if (!needsBatch) return

    const gen = walkGen.current
    const anchorItem = ps.queue[ps.queue.length - 1]
    const anchorKey = `${gen}:${anchorItem?.uuid || current?.uuid}:${remainingAhead}`
    if (!anchorItem?.trackId || picking.current.has(anchorKey)) return
    picking.current.add(anchorKey)
    if (!nextId) setPickingUuid(ps.current?.uuid || null)

    const countNeeded = Math.min(
      MAX_LOOKAHEAD,
      Math.max(1, target - remainingAhead),
    )
    const tailHistory = ps.queue
      .slice(0, Math.max(0, ps.queue.length - 1))
      .map((i) => i.trackId)

    fetchSet({
      current: anchorItem.trackId,
      count: countNeeded,
      rate: anchorItem.trackId === currentId ? settledRate : 1,
      semitones: anchorItem.trackId === currentId ? curSemis : 0,
      step: Math.max(0, ps.queue.length - 1),
      exclude: ps.queue.map((i) => i.trackId),
      history: tailHistory,
      lastTransition: lastTransition.current,
      walk: currentWalk,
      explain: explainRef.current,
    })
      .then(async (tracks) => {
        if (gen !== walkGen.current) return // planned for a walk since replaced
        if (tracks && tracks.length > 0) {
          const songs = await Promise.all(
            tracks.map((p) => fetchSong(p.songId).catch(() => null)),
          )
          const validSongs = []
          let prevId = anchorItem.trackId
          for (let i = 0; i < tracks.length; i++) {
            if (!songs[i]) break
            validSongs.push(songs[i])
            const p = { ...tracks[i], from: prevId }
            plans.current.set(planKey(prevId, p.songId), p)
            prevId = p.songId
          }
          if (
            validSongs.length > 0 &&
            mounted.current &&
            gen === walkGen.current
          ) {
            autoExtended.current = true
            validSongs.forEach((s) => autoAddedIds.current.add(s.id))
            const { songData, ids } = processSongsForPlayback(validSongs)
            dispatch(addTracks(songData, ids))
            setPlansVersion((v) => v + 1)
            return
          }
        }
        // Fallback when playing song isn't analysed (or nothing fits): pick 1 similar song.
        if (!nextId) {
          const [song] = await fetchContinuation(currentId, request.exclude, 1)
          if (!song || !mounted.current || gen !== walkGen.current) return
          autoAddedIds.current.add(song.id)
          const { songData, ids } = processSongsForPlayback([song])
          dispatch(addTracks(songData, ids))
        }
      })
      .catch((e) => {
        // eslint-disable-next-line no-console
        console.log('DJ mix error:', e)
      })
      .finally(() => {
        if (mounted.current) {
          setPickingUuid((cur) => (cur === ps.current?.uuid ? null : cur))
        }
      })
    // `next` is read through nextId; queueLen and plansVersion re-run when tracks or plans arrive.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentId, nextId, queueLen, plansVersion, active, dispatch])

  // Smart DJ Order: reorders upcoming queue items for optimal harmonic/tempo/energy flow while keeping
  // the currently playing song uninterrupted.
  const smartOrderQueue = useCallback(async () => {
    const ps = latest.current
    const queue = Array.isArray(ps?.queue) ? ps.queue : []
    if (queue.length < 3 || sequencing) return false
    const idx = queue.findIndex((i) => i.uuid === ps.current?.uuid)
    const activeIdx = idx >= 0 ? idx : 0
    const past = queue.slice(0, activeIdx)
    const tail = queue.slice(activeIdx)
    if (tail.length < 3) return false

    const engine = engineRef.current
    const currentTrack = tail[0]
    setSequencing(true)
    try {
      const res = await fetchSequence({
        trackIds: tail.map((i) => i.trackId),
        currentId: currentTrack?.trackId || '',
        rate:
          engine && engine.currentKey === currentTrack?.trackId
            ? engine.targetRate
            : 1,
        semitones:
          engine && engine.currentKey === currentTrack?.trackId
            ? engine.currentSemitones
            : 0,
      })
      if (!res || !Array.isArray(res.trackIds) || !mounted.current) return false

      // Reconstruct ordered queue items matching res.trackIds (preserving uuids and metadata).
      const buckets = new Map()
      for (const item of tail) {
        if (!buckets.has(item.trackId)) buckets.set(item.trackId, [])
        buckets.get(item.trackId).push(item)
      }
      const reorderedTail = []
      for (const id of res.trackIds) {
        const list = buckets.get(id)
        if (list && list.length > 0) {
          reorderedTail.push(list.shift())
        }
      }
      for (const leftover of buckets.values()) {
        reorderedTail.push(...leftover)
      }

      if (Array.isArray(res.plans)) {
        for (const pair of res.plans) {
          plans.current.set(planKey(pair.from, pair.to), {
            from: pair.from,
            songId: pair.to,
            transition: pair.transition,
            score: pair.score,
          })
        }
      }
      const nextQueue = [...past, ...reorderedTail]
      suppressOverrideRef.current = true
      dispatch(syncQueue(ps.current || reorderedTail[0] || {}, nextQueue))
      setPlansVersion((v) => v + 1)
      return true
    } finally {
      if (mounted.current) setSequencing(false)
    }
  }, [dispatch, sequencing])

  // Sets the direction the set follows from now on: a walk preset (walk.js WALK_PRESETS) over `length` tracks,
  // or '' for the default energy wave. Songs the DJ queued but hasn't played are removed and re-planned along
  // the new direction; songs the listener queued stay. While a mix into the next song is under way, that song
  // stays too and the walk starts from it.
  const chooseWalk = useCallback(
    (preset, length) => {
      const ps = latest.current
      const index = ps.queue.findIndex((i) => i.uuid === ps.current?.uuid)
      if (index < 0 || !ps.current?.trackId) return
      const keepThrough = engineRef.current?.mixing ? index + 1 : index
      const originItem = ps.queue[keepThrough] || ps.current
      const nextWalk = createWalk({
        preset,
        length,
        origin: originItem.trackId,
        start: keepThrough,
      })
      walkGen.current += 1
      walkRef.current = nextWalk
      setWalk(nextWalk)
      const queue = dropAutoAdded(ps.queue, keepThrough, autoAddedIds.current)
      if (queue.length !== ps.queue.length) {
        suppressOverrideRef.current = true
        dispatch(syncQueue(ps.current, queue))
      }
      autoExtended.current = true
      setPlansVersion((v) => v + 1)
    },
    [dispatch],
  )

  const currentIndex = (playerState.queue || []).findIndex(
    (i) => i.uuid === current?.uuid,
  )
  const walkStep = walkProgress(walk, currentIndex)
  const prevItem =
    currentIndex > 0 ? playerState.queue[currentIndex - 1] || null : null

  // Log when the listener manually replaces, removes, or reorders a DJ-picked next song before it plays.
  useEffect(() => {
    const prev = prevQueueSnapRef.current
    const suppressed = suppressOverrideRef.current
    suppressOverrideRef.current = false
    if (active && logEventRef.current) {
      const queueTrackIds = new Set(
        (latest.current?.queue || []).map((i) => i.trackId).filter(Boolean),
      )
      const override = detectQueueOverride({
        prevNextId: prev.nextId,
        currNextId: nextId,
        prevPlayingId: prev.playingId,
        currPlayingId: currentId,
        autoAddedIds: autoAddedIds.current,
        queueTrackIds,
        suppressed,
      })
      if (override) {
        lastInteractionRef.current = Date.now()
        const plan = plans.current.get(planKey(override.fromId, override.toId))
        logEventRef.current({
          ...override,
          plannedType: plan?.transition?.type || '',
          autoAdded: true,
          activeSession: true,
        })
      }
    }
    prevQueueSnapRef.current = {
      playingId: active ? currentId : null,
      nextId: active ? nextId : null,
    }
  }, [active, currentId, nextId, queueIdsKey])

  // A walk ends when DJ mode turns off or the queue no longer holds its starting song where it began (a new
  // queue was played, or songs before it were removed).
  const walkOriginAt = walk ? playerState.queue?.[walk.start]?.trackId : null
  useEffect(() => {
    if (!walkRef.current) return
    if (active && walkOriginAt === walkRef.current.origin) return
    walkGen.current += 1
    walkRef.current = null
    setWalk(null)
  }, [active, walkOriginAt])

  const planForPair = useCallback(
    (fromId, toId) => {
      if (!fromId || !toId || plansVersion < 0) return null
      return plans.current.get(planKey(fromId, toId)) || null
    },
    [plansVersion],
  )

  const moodForTrack = useCallback(
    (trackId) => {
      if (!trackId || moodVersion < 0) return null
      return getEffectiveMood(resolvedAnalyses.get(trackId))
    },
    [moodVersion],
  )

  const updateTrackMood = useCallback(async (trackId, payload) => {
    const updated = await saveMoodOverride(trackId, payload)
    if (!updated || !mounted.current) return null
    setMoodVersion((v) => v + 1)
    return updated
  }, [])

  const feedbackFor = useCallback(
    (fromId, toId, target) => {
      if (!fromId || !toId || feedbackVersion < 0) return null
      return feedback.current.get(feedbackKey(fromId, toId, target)) || null
    },
    [feedbackVersion],
  )

  const storeFeedback = useCallback((key, entry) => {
    feedback.current.set(key, entry)
    if (mounted.current) setFeedbackVersion((v) => v + 1)
  }, [])

  // Thumbs up (rating 1) or down (-1) on the DJ's song choice (target 'song') or on the transition
  // ('transition') from fromId into toId. The first rating of a pair is stored with what the player knew:
  // the plan, the mixer's report of the mix, the mood walk, and whether it was rated during the mix; later
  // ones change that stored rating. Resolves to the rating's entry ({ id, rating, comment, tags }), with
  // `error: true` when it couldn't be saved.
  const rateMix = useCallback(
    async ({ fromId, toId, target, rating, during = 'after' }) => {
      const key = feedbackKey(fromId, toId, target)
      const prev = feedback.current.get(key)
      if (prev?.pending) return prev
      if (prev?.id && prev.rating === rating) return prev
      storeFeedback(key, {
        comment: '',
        tags: [],
        ...prev,
        rating,
        pending: true,
        error: false,
      })
      let saved
      if (prev?.id) {
        saved = await putFeedback(prev.id, {
          rating,
          comment: prev.comment,
          // Quick tags belong to a thumb direction; flipping the thumb drops them.
          tags: prev.rating === rating ? prev.tags : [],
        })
      } else {
        const pair = planKey(fromId, toId)
        const plan = plans.current.get(pair)
        const w = walkRef.current
        saved = await postFeedback({
          fromId,
          toId,
          target,
          rating,
          client: {
            uiVersion: config.version,
            sessionId: sessionIdRef.current || undefined,
            ratedDuring: during,
            plan: plan
              ? { transition: plan.transition, score: plan.score }
              : null,
            mix: mixEvents.current.get(pair) || null,
            walk: w ? { preset: w.preset, length: w.length } : null,
          },
        })
      }
      const entry = saved
        ? {
            id: saved.id,
            rating: saved.rating,
            comment: saved.comment || '',
            tags: saved.tags || [],
          }
        : { comment: '', tags: [], ...prev, error: true, pending: false }
      storeFeedback(key, entry)
      return entry
    },
    [storeFeedback],
  )

  // Saves a comment and quick tags on a rating made with rateMix. Resolves to the entry, with `error: true`
  // when it couldn't be saved (or there is no stored rating yet).
  const commentMix = useCallback(
    async ({ fromId, toId, target, comment = '', tags = [] }) => {
      const key = feedbackKey(fromId, toId, target)
      const prev = feedback.current.get(key)
      if (!prev?.id) return { ...prev, error: true }
      storeFeedback(key, { ...prev, comment, tags, pending: true })
      const saved = await putFeedback(prev.id, {
        rating: prev.rating,
        comment,
        tags,
      })
      const entry = saved
        ? {
            id: saved.id,
            rating: saved.rating,
            comment: saved.comment || '',
            tags: saved.tags || [],
          }
        : { ...prev, error: true, pending: false }
      storeFeedback(key, entry)
      return entry
    },
    [storeFeedback],
  )

  const activePlanKey = currentId && nextId ? planKey(currentId, nextId) : null
  const planKnown = Boolean(
    active &&
    activePlanKey &&
    plansVersion >= 0 &&
    plans.current.has(activePlanKey),
  )
  const currentPlan = planKnown
    ? plans.current.get(activePlanKey) || null
    : null
  const transition = currentPlan?.transition || null

  let status = 'off'
  if (enabled) {
    if (!isDjSupported() || decodes === false) {
      status = 'unsupported'
    } else if (!active) {
      status = 'starting'
    } else if (transition) {
      status = 'ready'
    } else if (pickingUuid && pickingUuid === current?.uuid) {
      status = 'picking'
    } else if (planningKey && planningKey === activePlanKey) {
      status = 'planning'
    } else if (
      currentAnalysed === false ||
      (planKnown && !currentPlan && nextId)
    ) {
      status = 'unanalysed'
    } else {
      status = 'ready'
    }
  }

  return useMemo(
    () => ({
      enabled: Boolean(enabled),
      active,
      status,
      nextItem: next,
      prevItem,
      transition,
      currentBpm,
      sequencing,
      planForPair,
      smartOrderQueue,
      moodForTrack,
      updateTrackMood,
      walk,
      walkStep,
      chooseWalk,
      canWalk: Boolean(active && currentAnalysed),
      feedbackFor,
      rateMix,
      commentMix,
      debugMode: Boolean(explain),
    }),
    [
      enabled,
      active,
      status,
      next,
      prevItem,
      transition,
      currentBpm,
      sequencing,
      planForPair,
      smartOrderQueue,
      moodForTrack,
      updateTrackMood,
      walk,
      walkStep,
      chooseWalk,
      currentAnalysed,
      feedbackFor,
      rateMix,
      commentMix,
      explain,
    ],
  )
}
