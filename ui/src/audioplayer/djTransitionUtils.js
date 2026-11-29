const TRANSITION_LABELS = {
  blend: 'Blend',
  echo: 'Echo out',
  fade: 'Crossfade',
}

export const formatTransitionSummary = (transition) => {
  if (!transition) return null
  const base = TRANSITION_LABELS[transition.type] || 'Mix'
  const parts = [base]
  if (transition.type === 'blend' && transition.bars > 0) {
    parts.push(`${transition.bars} bars`)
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
    transition.outEnd <= transition.outStart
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
  if (now <= transition.outEnd) {
    const ratio =
      (now - transition.outStart) / (transition.outEnd - transition.outStart)
    return {
      isMixing: true,
      progress: Math.min(1, Math.max(0, ratio)),
      startsIn: 0,
    }
  }
  return { isMixing: false, progress: 1, startsIn: null }
}
