import { describe, expect, it } from 'vitest'
import {
  ACTIVE_WINDOW_MS,
  buildPlayOutcomeEvent,
  classifyPlayOutcome,
  detectQueueOverride,
  isSessionActive,
} from './outcomes'

describe('DJ passive outcome classification', () => {
  it('classifies skip timing without penalising late outro skips', () => {
    expect(
      classifyPlayOutcome({
        skippedDuringMix: true,
        playedSec: 180,
        durationSec: 200,
      }),
    ).toBe('skip_during_mix')

    expect(
      classifyPlayOutcome({
        naturalEnd: true,
        playedSec: 160,
        durationSec: 200,
      }),
    ).toBe('completed')

    // Skipping at 90% (outro trim) counts as completed, not rejected.
    expect(
      classifyPlayOutcome({
        naturalEnd: false,
        playedSec: 180,
        durationSec: 200,
      }),
    ).toBe('completed')

    // Under 30 s and under 15% of duration -> early_skip.
    expect(
      classifyPlayOutcome({
        naturalEnd: false,
        playedSec: 14,
        durationSec: 210,
      }),
    ).toBe('early_skip')

    // Short 90 s song skipped at 20 s is 22% played -> ambiguous mid_skip, not early_skip.
    expect(
      classifyPlayOutcome({
        naturalEnd: false,
        playedSec: 20,
        durationSec: 90,
      }),
    ).toBe('mid_skip')

    // Mid-song skip at 45% -> mid_skip.
    expect(
      classifyPlayOutcome({
        naturalEnd: false,
        playedSec: 90,
        durationSec: 200,
      }),
    ).toBe('mid_skip')
  })

  it('builds a rounded play_outcome payload with version and session metadata', () => {
    const ev = buildPlayOutcomeEvent({
      sessionId: 'sess-1',
      uiVersion: '0.64.2 (abc)',
      fromId: 'a',
      toId: 'b',
      autoAdded: true,
      activeSession: true,
      plannedType: 'blend',
      actualType: 'reverb',
      playedSec: 11.46,
      durationSec: 204.34,
    })
    expect(ev).toEqual({
      kind: 'play_outcome',
      sessionId: 'sess-1',
      uiVersion: '0.64.2 (abc)',
      fromId: 'a',
      toId: 'b',
      outcome: 'early_skip',
      playedSec: 11.5,
      durationSec: 204.3,
      autoAdded: true,
      activeSession: true,
      plannedType: 'blend',
      actualType: 'reverb',
    })
  })

  it('detects manual queue replacements, removals, and reorders of DJ picks', () => {
    const auto = new Set(['dj-1', 'dj-2'])

    // User queued a manual song ahead of dj-1 -> replaced with pairwise preference.
    expect(
      detectQueueOverride({
        prevNextId: 'dj-1',
        currNextId: 'manual-1',
        prevPlayingId: 'cur',
        currPlayingId: 'cur',
        autoAddedIds: auto,
        queueTrackIds: new Set(['cur', 'manual-1', 'dj-1']),
      }),
    ).toEqual({
      kind: 'queue_override',
      fromId: 'cur',
      toId: 'dj-1',
      replacedById: 'manual-1',
      reason: 'replaced',
    })

    // User deleted dj-1 from the queue.
    expect(
      detectQueueOverride({
        prevNextId: 'dj-1',
        currNextId: 'dj-2',
        prevPlayingId: 'cur',
        currPlayingId: 'cur',
        autoAddedIds: auto,
        queueTrackIds: new Set(['cur', 'dj-2']),
      }),
    ).toEqual({
      kind: 'queue_override',
      fromId: 'cur',
      toId: 'dj-1',
      reason: 'removed',
    })

    // User dragged dj-2 ahead of dj-1.
    expect(
      detectQueueOverride({
        prevNextId: 'dj-1',
        currNextId: 'dj-2',
        prevPlayingId: 'cur',
        currPlayingId: 'cur',
        autoAddedIds: auto,
        queueTrackIds: new Set(['cur', 'dj-2', 'dj-1']),
      }),
    ).toEqual({
      kind: 'queue_override',
      fromId: 'cur',
      toId: 'dj-1',
      replacedById: 'dj-2',
      reason: 'reordered',
    })

    // Ignored when suppressed (walk / Smart DJ Order), when track advanced, or for manual tracks.
    expect(
      detectQueueOverride({
        prevNextId: 'dj-1',
        currNextId: 'dj-2',
        prevPlayingId: 'cur',
        currPlayingId: 'cur',
        autoAddedIds: auto,
        queueTrackIds: new Set(['cur', 'dj-2']),
        suppressed: true,
      }),
    ).toBeNull()
    expect(
      detectQueueOverride({
        prevNextId: 'dj-1',
        currNextId: 'dj-2',
        prevPlayingId: 'cur',
        currPlayingId: 'dj-1',
        autoAddedIds: auto,
        queueTrackIds: new Set(['cur', 'dj-1', 'dj-2']),
      }),
    ).toBeNull()
    expect(
      detectQueueOverride({
        prevNextId: 'manual-1',
        currNextId: 'manual-2',
        prevPlayingId: 'cur',
        currPlayingId: 'cur',
        autoAddedIds: auto,
        queueTrackIds: new Set(['cur', 'manual-2']),
      }),
    ).toBeNull()
  })

  it('guards against AFK sessions after the interaction window expires', () => {
    const now = 1_000_000_000
    expect(isSessionActive(now - 60_000, now)).toBe(true)
    expect(isSessionActive(now - ACTIVE_WINDOW_MS - 1, now)).toBe(false)
    expect(isSessionActive(NaN, now)).toBe(false)
  })
})
