// Mood walks: a direction the DJ set follows over a number of tracks (GET /api/dj/set walk parameters).
// The server builds the path from the song the walk starts on; this module keeps the client-side rules.
// "Lyrical" is chosen the same way but is not a walk: it has no length and asks the planner to pick by lyric
// mood (mode=lyrical) until another direction is chosen.

// Tracks kept planned ahead of the playing song without a walk, and the most the server plans at once.
export const DEFAULT_LOOKAHEAD = 3
export const MAX_LOOKAHEAD = 16

export const WALK_LENGTHS = [8, 12, 16]
export const DEFAULT_WALK_LENGTH = 12

export const LYRICAL = 'lyrical'

// Whether `walk` is the lyrical mode rather than a walk.
export const isLyrical = (walk) => walk?.preset === LYRICAL

// `key` is the server's preset name; '' is the default energy wave (no walk).
export const WALK_PRESETS = [
  { key: '', label: 'Default wave' },
  { key: 'build', label: 'Build energy' },
  { key: 'winddown', label: 'Wind down' },
  { key: 'arc', label: 'Warm-up → peak → cool-down' },
  { key: 'upbeat', label: 'Upbeat', mood: true },
  { key: 'groovy', label: 'Groovy', mood: true },
  { key: 'chill', label: 'Chill', mood: true },
  { key: 'party', label: 'Party', mood: true },
  { key: 'intense', label: 'Intense', mood: true },
  { key: 'melancholy', label: 'Melancholy', mood: true },
  { key: LYRICAL, label: 'Lyrical', lyrical: true },
]

export const walkLabel = (preset) =>
  WALK_PRESETS.find((p) => p.key === preset)?.label || preset

// A walk that starts on queue item `start` (its song `origin`) and takes `length` tracks.
export const createWalk = ({ preset, length, origin, start }) =>
  preset ? { preset, length, origin, start } : null

// How many tracks to keep planned after the playing song (queue index `currentIndex`): the rest of the walk
// while one is under way (at least DEFAULT_LOOKAHEAD, at most MAX_LOOKAHEAD), otherwise DEFAULT_LOOKAHEAD.
export const lookaheadTarget = (walk, currentIndex) => {
  if (!walk || isLyrical(walk)) return DEFAULT_LOOKAHEAD
  const remaining = walk.start + walk.length - Math.max(0, currentIndex)
  return Math.min(MAX_LOOKAHEAD, Math.max(DEFAULT_LOOKAHEAD, remaining))
}

// Tracks of the walk played or playing so far (0..length), for "3 / 12" progress.
export const walkProgress = (walk, currentIndex) => {
  if (!walk || isLyrical(walk)) return 0
  return Math.min(walk.length, Math.max(0, currentIndex - walk.start))
}

// Query parameters for GET /api/dj/set.
export const walkParams = (walk) => {
  if (isLyrical(walk)) return { mode: LYRICAL }
  return walk
    ? {
        walk: walk.preset,
        walkOrigin: walk.origin,
        walkStart: String(walk.start),
        walkLength: String(walk.length),
      }
    : {}
}

// The queue without the songs after index `keepThrough` that the DJ added itself (`autoIds`, a Set of song
// IDs). Songs the listener queued, and everything up to `keepThrough`, stay in place.
export const dropAutoAdded = (queue, keepThrough, autoIds) =>
  queue.filter((item, i) => i <= keepThrough || !autoIds.has(item.trackId))
