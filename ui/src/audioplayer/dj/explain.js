export const ordinal = (n) => {
  const s = ['th', 'st', 'nd', 'rd']
  const v = n % 100
  return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`
}

// The sentences saying how the song was picked, from the planner's explanation (core/djmix/explain.go).
export const describePick = (e) => {
  if (!e) return []
  const lines = []
  if (e.how === 'queued') {
    lines.push(
      'You queued this song yourself. The DJ only planned how to mix into it; the scores below say how well it fits.',
    )
    return lines
  }
  if (e.mode === 'lyrical') {
    lines.push('Lyrical mode: songs are picked by the mood of their lyrics.')
  }
  if (e.walk) {
    lines.push(`The set is following the "${e.walk}" mood walk.`)
  }
  if (e.rank && e.candidates) {
    lines.push(
      `Ranked ${ordinal(e.rank)} of ${e.candidates} songs that could come next at this point.`,
    )
  }
  if (e.how === 'set') {
    const run =
      e.pickedFrom > 1
        ? `That run was the ${ordinal(e.setRank)} best of the ${e.pickedFrom} best runs it found, and was picked at random, weighted towards the best.`
        : 'That run was the best one it found.'
    lines.push(
      `The DJ plans several songs ahead and scores whole runs of them; this was song ${e.step} of the run. ${run} So a song that isn't 1st on its own can be picked because the run around it scores higher.`,
    )
  } else if (e.how === 'next' && e.pickedFrom > 1) {
    lines.push(
      `Picked at random among the ${e.pickedFrom} best-scoring songs, weighted towards the best.`,
    )
  }
  return lines
}
