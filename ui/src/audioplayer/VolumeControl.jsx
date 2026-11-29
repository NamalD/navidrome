import React, { useCallback, useRef, useState } from 'react'
import IconButton from '@material-ui/core/IconButton'
import Tooltip from '@material-ui/core/Tooltip'
import { alpha, makeStyles } from '@material-ui/core/styles'
import clsx from 'clsx'
import {
  RiVolumeDownLine,
  RiVolumeMuteLine,
  RiVolumeUpLine,
} from 'react-icons/ri'

const clamp01 = (v) => Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0))

const useStyles = makeStyles(
  (theme) => {
    const isDark = theme.palette.type === 'dark'
    return {
      root: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
      },
      muteButton: {
        width: 34,
        height: 34,
        padding: 0,
        color: theme.palette.text.secondary,
        '&:hover': {
          color: theme.palette.text.primary,
          backgroundColor: alpha(theme.palette.text.primary, 0.08),
        },
      },
      slider: {
        position: 'relative',
        width: 82,
        height: 24,
        display: 'flex',
        alignItems: 'center',
        cursor: 'pointer',
        touchAction: 'none',
        outline: 'none',
        '&:hover $rail, &:focus-visible $rail, &$dragging $rail': {
          height: 5,
        },
        '&:hover $thumb, &:focus-visible $thumb, &$dragging $thumb': {
          opacity: 1,
          transform: 'translate(-50%, -50%) scale(1)',
        },
        '&:focus-visible $thumb': {
          boxShadow: `0 0 0 3px ${alpha(theme.palette.primary.main, 0.28)}`,
        },
      },
      dragging: {},
      rail: {
        position: 'relative',
        width: '100%',
        height: 4,
        borderRadius: 999,
        backgroundColor: alpha(
          theme.palette.text.primary,
          isDark ? 0.16 : 0.14,
        ),
        overflow: 'hidden',
        transition: 'height 140ms ease',
      },
      fill: {
        position: 'absolute',
        top: 0,
        left: 0,
        bottom: 0,
        borderRadius: 999,
        backgroundColor: `var(--nd-player-accent, ${theme.palette.primary.main})`,
      },
      thumb: {
        position: 'absolute',
        top: '50%',
        width: 11,
        height: 11,
        borderRadius: '50%',
        backgroundColor: theme.palette.text.primary,
        boxShadow: '0 1px 4px rgba(0, 0, 0, 0.35)',
        opacity: 0,
        transform: 'translate(-50%, -50%) scale(0.65)',
        transition: 'opacity 140ms ease, transform 140ms ease',
        pointerEvents: 'none',
      },
    }
  },
  { name: 'NDVolumeControl' },
)

const VolumeControl = ({
  volume = 1,
  muted = false,
  onVolumeChange,
  onToggleMute,
  label = 'Volume',
}) => {
  const classes = useStyles()
  const sliderRef = useRef(null)
  const [dragging, setDragging] = useState(false)

  const effectiveVolume = muted ? 0 : clamp01(volume)
  const VolumeIcon =
    effectiveVolume <= 0.01
      ? RiVolumeMuteLine
      : effectiveVolume < 0.55
        ? RiVolumeDownLine
        : RiVolumeUpLine

  const updateFromClientX = useCallback(
    (clientX) => {
      const el = sliderRef.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      if (rect.width <= 0) return
      const next = clamp01((clientX - rect.left) / rect.width)
      onVolumeChange?.(next)
    },
    [onVolumeChange],
  )

  const handlePointerDown = useCallback(
    (event) => {
      event.preventDefault()
      setDragging(true)
      updateFromClientX(event.clientX)
      if (typeof event.currentTarget.setPointerCapture === 'function') {
        try {
          event.currentTarget.setPointerCapture(event.pointerId)
        } catch {
          // Ignore.
        }
      }
    },
    [updateFromClientX],
  )

  const handlePointerMove = useCallback(
    (event) => {
      if (!dragging) return
      updateFromClientX(event.clientX)
    },
    [dragging, updateFromClientX],
  )

  const handlePointerUp = useCallback(() => {
    setDragging(false)
  }, [])

  const handleKeyDown = useCallback(
    (event) => {
      if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
        event.preventDefault()
        onVolumeChange?.(clamp01(effectiveVolume + 0.05))
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
        event.preventDefault()
        onVolumeChange?.(clamp01(effectiveVolume - 0.05))
      } else if (event.key === 'Home') {
        event.preventDefault()
        onVolumeChange?.(0)
      } else if (event.key === 'End') {
        event.preventDefault()
        onVolumeChange?.(1)
      }
    },
    [effectiveVolume, onVolumeChange],
  )

  return (
    <div className={classes.root}>
      <Tooltip title={label}>
        <IconButton
          size="small"
          className={classes.muteButton}
          onClick={onToggleMute}
          aria-label={label}
          aria-pressed={muted}
          data-testid="volume-mute-button"
        >
          <VolumeIcon size={18} />
        </IconButton>
      </Tooltip>
      <div
        ref={sliderRef}
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(effectiveVolume * 100)}
        data-testid="volume-slider"
        className={clsx(classes.slider, dragging && classes.dragging)}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onKeyDown={handleKeyDown}
      >
        <div className={classes.rail}>
          <div
            className={classes.fill}
            style={{ width: `${effectiveVolume * 100}%` }}
          />
        </div>
        <div
          className={classes.thumb}
          style={{ left: `${effectiveVolume * 100}%` }}
        />
      </div>
    </div>
  )
}

export default VolumeControl
