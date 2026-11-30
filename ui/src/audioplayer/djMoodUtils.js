export const MOOD_THRESHOLD = 0.5

export const MOOD_DEFINITIONS = [
  { key: 'sad', label: 'Melancholy' },
  { key: 'happy', label: 'Upbeat' },
  { key: 'relaxed', label: 'Chill' },
  { key: 'aggressive', label: 'Intense' },
  { key: 'party', label: 'Party' },
  { key: 'danceable', label: 'Groovy' },
]

export const getEffectiveMood = (analysis) => {
  if (!analysis) return null
  if (analysis.mood_override) {
    return {
      mood: analysis.mood_override,
      autoMood: analysis.mood || null,
      isOverride: true,
    }
  }
  if (analysis.mood) {
    return {
      mood: analysis.mood,
      autoMood: analysis.mood,
      isOverride: false,
    }
  }
  return null
}

export const getActiveMoodTags = (mood, threshold = MOOD_THRESHOLD) => {
  if (!mood) return []
  return MOOD_DEFINITIONS.filter(
    ({ key }) => Number(mood[key]) >= threshold,
  ).sort((a, b) => Number(mood[b.key] || 0) - Number(mood[a.key] || 0))
}

export const toggleMoodKey = (mood, targetKey) => {
  const next = {}
  for (const { key } of MOOD_DEFINITIONS) {
    const val = Number(mood?.[key])
    next[key] = Number.isFinite(val) ? val : 0
  }
  next[targetKey] = next[targetKey] >= MOOD_THRESHOLD ? 0 : 1
  return next
}
