import { describe, expect, it } from 'vitest'
import {
  DEFAULT_LOOKAHEAD,
  MAX_LOOKAHEAD,
  createWalk,
  dropAutoAdded,
  isLyrical,
  lookaheadTarget,
  walkLabel,
  walkParams,
  walkProgress,
} from './walk'

describe('mood walks', () => {
  const walk = createWalk({
    preset: 'upbeat',
    length: 12,
    origin: 's4',
    start: 3,
  })

  it('keeps 3 tracks ahead without a walk and the rest of the walk during one', () => {
    expect(lookaheadTarget(null, 5)).toBe(DEFAULT_LOOKAHEAD)
    expect(lookaheadTarget(walk, 3)).toBe(12)
    expect(lookaheadTarget(walk, 8)).toBe(7)
    expect(lookaheadTarget(walk, 14)).toBe(DEFAULT_LOOKAHEAD) // walk nearly over
    expect(lookaheadTarget({ ...walk, length: 40 }, 3)).toBe(MAX_LOOKAHEAD)
  })

  it('reports progress through the walk', () => {
    expect(walkProgress(walk, 3)).toBe(0)
    expect(walkProgress(walk, 6)).toBe(3)
    expect(walkProgress(walk, 30)).toBe(12)
    expect(walkProgress(null, 6)).toBe(0)
  })

  it('builds /dj/set parameters, and none for the default wave', () => {
    expect(walkParams(walk)).toEqual({
      walk: 'upbeat',
      walkOrigin: 's4',
      walkStart: '3',
      walkLength: '12',
    })
    expect(createWalk({ preset: '', length: 12 })).toBeNull()
    expect(walkParams(null)).toEqual({})
  })

  it('asks for lyrical mode instead of a walk, open-ended', () => {
    const lyrical = createWalk({
      preset: 'lyrical',
      length: 12,
      origin: 's4',
      start: 3,
    })
    expect(isLyrical(lyrical)).toBe(true)
    expect(isLyrical(walk)).toBe(false)
    expect(walkParams(lyrical)).toEqual({ mode: 'lyrical' })
    expect(lookaheadTarget(lyrical, 3)).toBe(DEFAULT_LOOKAHEAD)
    expect(walkProgress(lyrical, 9)).toBe(0)
    expect(walkLabel('lyrical')).toBe('Lyrical')
  })

  it('drops only DJ-added songs after the kept index', () => {
    const q = ['a', 'b', 'c', 'd', 'e'].map((trackId) => ({ trackId }))
    const auto = new Set(['b', 'd', 'e'])
    expect(dropAutoAdded(q, 1, auto).map((i) => i.trackId)).toEqual([
      'a',
      'b',
      'c',
    ])
  })

  it('labels presets for the listener', () => {
    expect(walkLabel('arc')).toBe('Warm-up → peak → cool-down')
    expect(walkLabel('')).toBe('Default wave')
  })
})
