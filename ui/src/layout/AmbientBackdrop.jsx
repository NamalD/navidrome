import React, { useEffect, useState } from 'react'
import { makeStyles } from '@material-ui/core/styles'
import { buildAmbientGradient } from './ambientBackdropUtils'

const useStyles = makeStyles(
  {
    root: {
      position: 'fixed',
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
      zIndex: 0,
      pointerEvents: 'none',
      overflow: 'hidden',
    },
    layer: {
      position: 'absolute',
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
      opacity: 0,
      transition: 'opacity 800ms ease',
      willChange: 'opacity',
      '@media (prefers-reduced-motion: reduce)': {
        transition: 'none',
      },
    },
  },
  { name: 'NDAmbientBackdrop' },
)

const AmbientBackdrop = ({
  coverPalette = null,
  isDark = true,
  baseBackground = null,
}) => {
  const classes = useStyles()
  const gradient = buildAmbientGradient(coverPalette, isDark)

  const [crossfade, setCrossfade] = useState(() => ({
    slots: [gradient, null],
    activeSlot: gradient ? 0 : -1,
  }))

  useEffect(() => {
    setCrossfade((prev) => {
      if (!gradient) {
        if (prev.activeSlot === -1) return prev
        return { slots: prev.slots, activeSlot: -1 }
      }
      if (prev.activeSlot >= 0 && prev.slots[prev.activeSlot] === gradient) {
        return prev
      }
      const nextSlot = prev.activeSlot === 0 ? 1 : 0
      const nextSlots = [...prev.slots]
      nextSlots[nextSlot] = gradient
      return { slots: nextSlots, activeSlot: nextSlot }
    })
  }, [gradient])

  return (
    <div
      className={classes.root}
      style={baseBackground ? { backgroundColor: baseBackground } : undefined}
      aria-hidden="true"
      data-testid="ambient-backdrop"
      data-ambient-active={crossfade.activeSlot >= 0 ? 'true' : 'false'}
    >
      <div
        className={classes.layer}
        data-testid="ambient-backdrop-layer-0"
        style={{
          backgroundImage: crossfade.slots[0] || undefined,
          opacity: crossfade.activeSlot === 0 ? 1 : 0,
        }}
      />
      <div
        className={classes.layer}
        data-testid="ambient-backdrop-layer-1"
        style={{
          backgroundImage: crossfade.slots[1] || undefined,
          opacity: crossfade.activeSlot === 1 ? 1 : 0,
        }}
      />
    </div>
  )
}

export default AmbientBackdrop
