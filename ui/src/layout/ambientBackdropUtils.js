/**
 * Resolves the active track's cover URL from Redux player state using the same
 * index precedence as useAudioController. Returns null when the queue is empty.
 */
export const selectActiveCoverUrl = (playerState) => {
  const queue = Array.isArray(playerState?.queue) ? playerState.queue : []
  if (queue.length === 0) return null

  const { playIndex, savedPlayIndex, current } = playerState
  let activeItem = null
  if (playIndex != null && queue[playIndex]) {
    activeItem = queue[playIndex]
  } else if (current?.uuid) {
    activeItem = queue.find((item) => item.uuid === current.uuid) || null
  }
  if (
    !activeItem &&
    savedPlayIndex != null &&
    savedPlayIndex >= 0 &&
    queue[savedPlayIndex]
  ) {
    activeItem = queue[savedPlayIndex]
  }
  if (!activeItem) {
    activeItem = queue[0]
  }

  return activeItem?.cover || current?.cover || null
}

/**
 * Composes a soft, multi-point radial backdrop wash from the perceptually
 * tamed cover palette tokens.
 */
export const buildAmbientGradient = (coverPalette, isDark = true) => {
  if (!coverPalette) return null
  const primary = coverPalette.backdropPrimaryRgb || coverPalette.glowRgb
  if (!primary) return null
  const secondary =
    coverPalette.backdropSecondaryRgb || coverPalette.secondaryRgb || primary

  const [topPeak, topMid, bottomPeak, sidePeak] = isDark
    ? [0.26, 0.1, 0.22, 0.17]
    : [0.18, 0.07, 0.15, 0.12]

  return [
    `radial-gradient(62% 54% at 14% 8%, rgba(${primary}, ${topPeak}), rgba(${primary}, ${topMid}) 46%, transparent 78%)`,
    `radial-gradient(58% 42% at 52% 98%, rgba(${primary}, ${bottomPeak}), transparent 74%)`,
    `radial-gradient(50% 48% at 88% 22%, rgba(${secondary}, ${sidePeak}), transparent 76%)`,
  ].join(', ')
}
