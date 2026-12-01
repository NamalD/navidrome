const TRANSITION_LABELS = {
  blend: 'Blend',
  filter: 'Filter sweep',
  duck: 'Sidechain duck',
  reverb: 'Reverb wash',
  echo: 'Echo out',
  cut: 'Drop cut',
  fade: 'Crossfade',
  stem_blend: 'Stem blend',
}

const BAR_TRANSITION_TYPES = new Set(['blend', 'filter', 'duck', 'stem_blend'])

export const formatTransitionSummary = (transition) => {
  if (!transition) return null
  const base = TRANSITION_LABELS[transition.type] || 'Mix'
  const parts = [base]
  if (BAR_TRANSITION_TYPES.has(transition.type) && transition.bars > 0) {
    parts.push(`${transition.bars} bars`)
  }
  if (transition.loopOut || transition.loopIn) {
    parts.push('Loop')
  }
  if (Number.isFinite(transition.semitones) && transition.semitones !== 0) {
    const sign = transition.semitones > 0 ? '+' : ''
    parts.push(`${sign}${transition.semitones} st`)
  }
  return parts.join(' · ')
}

export const getDjMixProgress = (transition, currentTime) => {
  if (
    !transition ||
    !Number.isFinite(transition.outStart) ||
    !Number.isFinite(transition.outEnd) ||
    transition.outEnd < transition.outStart
  ) {
    return { isMixing: false, progress: 0, startsIn: null }
  }
  const now = Number.isFinite(currentTime) ? currentTime : 0
  if (now < transition.outStart) {
    return {
      isMixing: false,
      progress: 0,
      startsIn: Math.ceil(transition.outStart - now),
    }
  }
  const span = transition.outEnd - transition.outStart
  if (span === 0) {
    if (now <= transition.outStart + 0.25) {
      return { isMixing: true, progress: 1, startsIn: 0 }
    }
    return { isMixing: false, progress: 1, startsIn: null }
  }
  if (now <= transition.outEnd) {
    const ratio = (now - transition.outStart) / span
    return {
      isMixing: true,
      progress: Math.min(1, Math.max(0, ratio)),
      startsIn: 0,
    }
  }
  return { isMixing: false, progress: 1, startsIn: null }
}
