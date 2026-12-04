// Pure helpers for passive DJ listening outcome telemetry (play outcomes & queue overrides).
// Keeps explicit ratings separate from passive signals while classifying skip timing cleanly:
// - skip during an audible mix overlap -> "skip_during_mix" (strongest transition/clash rejection)
// - natural finish or late outro skip (>= 85% played) -> "completed"
// - early skip (< 30 s and < 15% played) -> "early_skip" (song-choice context mismatch)
// - everything between -> "mid_skip" (logged as ambiguous, not counted as early rejection)

export const EARLY_SKIP_SECONDS = 30
export const EARLY_SKIP_FRACTION = 0.15
export const COMPLETE_FRACTION = 0.85
export const ACTIVE_WINDOW_MS = 45 * 60 * 1000 // 45 min since last user interaction

const round1 = (x) =>
  Number.isFinite(x) ? Math.round(Math.max(0, x) * 10) / 10 : undefined

export const classifyPlayOutcome = ({
  naturalEnd = false,
  skippedDuringMix = false,
  playedSec = 0,
  durationSec = 0,
}) => {
  if (skippedDuringMix) return 'skip_during_mix'
  if (naturalEnd) return 'completed'
  const played = Math.max(0, Number(playedSec) || 0)
  const dur = Math.max(0, Number(durationSec) || 0)
  const frac = dur > 0 ? played / dur : 0
  if (dur > 0 && frac >= COMPLETE_FRACTION) return 'completed'
  if (played < EARLY_SKIP_SECONDS && (dur <= 0 || frac < EARLY_SKIP_FRACTION)) {
    return 'early_skip'
  }
  return 'mid_skip'
}

export const buildPlayOutcomeEvent = ({
  sessionId,
  uiVersion,
  fromId,
  toId,
  autoAdded,
  activeSession,
  plannedType,
  actualType,
  naturalEnd = false,
  skippedDuringMix = false,
  playedSec = 0,
  durationSec = 0,
}) => ({
  kind: 'play_outcome',
  sessionId,
  uiVersion,
  fromId: fromId || '',
  toId,
  outcome: classifyPlayOutcome({
    naturalEnd,
    skippedDuringMix,
    playedSec,
    durationSec,
  }),
  playedSec: round1(playedSec),
  durationSec: round1(durationSec),
  autoAdded: Boolean(autoAdded),
  activeSession: Boolean(activeSession),
  plannedType: plannedType || '',
  actualType: actualType || '',
})

// Detects when the listener manually replaces, removes, or reorders a DJ auto-added next track
// before it starts playing (creating a passive rejection and, on replacement, a free pairwise
// preference: replacedById > toId).
export const detectQueueOverride = ({
  prevNextId,
  currNextId,
  prevPlayingId,
  currPlayingId,
  autoAddedIds,
  queueTrackIds,
  suppressed = false,
}) => {
  if (suppressed) return null
  if (!currPlayingId || currPlayingId !== prevPlayingId) return null
  if (!prevNextId || prevNextId === currNextId) return null
  if (!autoAddedIds?.has(prevNextId)) return null

  const stillQueued = Boolean(queueTrackIds?.has(prevNextId))
  if (currNextId && !autoAddedIds.has(currNextId)) {
    return {
      kind: 'queue_override',
      fromId: currPlayingId,
      toId: prevNextId,
      replacedById: currNextId,
      reason: 'replaced',
    }
  }
  if (!stillQueued) {
    return {
      kind: 'queue_override',
      fromId: currPlayingId,
      toId: prevNextId,
      reason: 'removed',
    }
  }
  if (currNextId) {
    return {
      kind: 'queue_override',
      fromId: currPlayingId,
      toId: prevNextId,
      replacedById: currNextId,
      reason: 'reordered',
    }
  }
  return null
}

export const isSessionActive = (lastInteractionMs, nowMs = Date.now()) =>
  Number.isFinite(lastInteractionMs) &&
  nowMs - lastInteractionMs <= ACTIVE_WINDOW_MS

export const createSessionId = () => {
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
  ) {
    return crypto.randomUUID()
  }
  return `dj-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}
