import React, { useCallback, useRef, useState } from 'react'
import { alpha, makeStyles } from '@material-ui/core/styles'
import clsx from 'clsx'
import { formatDuration } from '../utils'

const clamp01 = (v) => Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0))

const useStyles = makeStyles(
  (theme) => {
    const isDark = theme.palette.type === 'dark'
    return {
      root: {
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        width: '100%',
        userSelect: 'none',
      },
      time: {
        fontSize: '0.72rem',
        fontWeight: 500,
        letterSpacing: '0.01em',
        fontVariantNumeric: 'tabular-nums',
        color: theme.palette.text.secondary,
        minWidth: 36,
        flexShrink: 0,
        lineHeight: 1,
      },
      timeCurrent: {
        textAlign: 'right',
      },
      timeDuration: {
        textAlign: 'left',
        background: 'none',
        border: 0,
        padding: 0,
        margin: 0,
        font: 'inherit',
        color: 'inherit',
        cursor: 'pointer',
        '&:hover': {
          color: theme.palette.text.primary,
        },
        '&:focus-visible': {
          outline: `2px solid ${theme.palette.primary.main}`,
          outlineOffset: 2,
          borderRadius: 4,
        },
      },
      trackHitbox: {
        position: 'relative',
        flex: 1,
        height: 20,
        display: 'flex',
        alignItems: 'center',
        cursor: 'pointer',
        touchAction: 'none',
        outline: 'none',
        '&:hover $rail, &:focus-visible $rail, &$dragging $rail': {
          height: 6,
        },
        '&:hover $thumb, &:focus-visible $thumb, &$dragging $thumb': {
          opacity: 1,
          transform: 'translate(-50%, -50%) scale(1)',
        },
        '&:focus-visible $thumb': {
          boxShadow: `0 0 0 4px ${alpha(theme.palette.primary.main, 0.28)}`,
        },
      },
      disabled: {
        cursor: 'default',
        opacity: 0.5,
        pointerEvents: 'none',
      },
      dragging: {},
      rail: {
        position: 'relative',
        width: '100%',
        height: 4,
        borderRadius: 999,
        backgroundColor: alpha(
          theme.palette.text.primary,
          isDark ? 0.14 : 0.12,
        ),
        overflow: 'hidden',
        transition: 'height 140ms cubic-bezier(0.22, 1, 0.36, 1)',
      },
      buffered: {
        position: 'absolute',
        top: 0,
        left: 0,
        bottom: 0,
        borderRadius: 999,
        backgroundColor: alpha(
          theme.palette.text.primary,
          isDark ? 0.18 : 0.14,
        ),
        transition: 'width 200ms linear',
      },
      fill: {
        position: 'absolute',
        top: 0,
        left: 0,
        bottom: 0,
        borderRadius: 999,
        backgroundColor: `var(--nd-player-accent, ${theme.palette.primary.main})`,
      },
      djMixZone: {
        position: 'absolute',
        top: 0,
        bottom: 0,
        borderRadius: 999,
        backgroundColor: alpha(
          theme.palette.secondary.main,
          isDark ? 0.55 : 0.45,
        ),
        boxShadow: `0 0 8px ${alpha(theme.palette.secondary.main, 0.45)}`,
        pointerEvents: 'none',
      },
      djMixZoneActive: {
        animation: '$djZonePulse 1.4s ease-in-out infinite',
        '@media (prefers-reduced-motion: reduce)': {
          animation: 'none',
        },
      },
      '@keyframes djZonePulse': {
        '0%, 100%': { opacity: 0.65 },
        '50%': { opacity: 1 },
      },
      thumb: {
        position: 'absolute',
        top: '50%',
        width: 12,
        height: 12,
        borderRadius: '50%',
        backgroundColor: `var(--nd-player-accent, ${theme.palette.primary.main})`,
        boxShadow: isDark
          ? '0 1px 6px rgba(0, 0, 0, 0.55)'
          : '0 1px 4px rgba(0, 0, 0, 0.28)',
        opacity: 0,
        transform: 'translate(-50%, -50%) scale(0.6)',
        transition:
          'opacity 140ms ease, transform 140ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 140ms ease',
        pointerEvents: 'none',
      },
      tooltip: {
        position: 'absolute',
        bottom: 'calc(100% + 6px)',
        transform: 'translateX(-50%)',
        padding: '3px 7px',
        borderRadius: 6,
        fontSize: '0.7rem',
        fontWeight: 600,
        fontVariantNumeric: 'tabular-nums',
        lineHeight: 1.2,
        whiteSpace: 'nowrap',
        pointerEvents: 'none',
        color: theme.palette.text.primary,
        backgroundColor: alpha(
          theme.palette.background.paper,
          isDark ? 0.94 : 0.96,
        ),
        border: `1px solid ${alpha(theme.palette.divider, isDark ? 0.2 : 0.16)}`,
        boxShadow: isDark
          ? '0 4px 12px rgba(0, 0, 0, 0.4)'
          : '0 4px 12px rgba(0, 0, 0, 0.12)',
      },
    }
  },
  { name: 'NDScrubberBar' },
)

const ScrubberBar = ({
  currentTime = 0,
  duration = 0,
  buffered = 0,
  disabled = false,
  onSeek,
  className,
  showTimestamps = true,
  ariaLabel = 'Seek',
  djTransition = null,
}) => {
  const classes = useStyles()
  const trackRef = useRef(null)
  const [dragRatio, setDragRatio] = useState(null)
  const [hoverRatio, setHoverRatio] = useState(null)
  const [showRemaining, setShowRemaining] = useState(false)

  const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : 0
  const safeCurrent = Number.isFinite(currentTime)
    ? Math.min(Math.max(0, currentTime), safeDuration || currentTime)
    : 0
  const liveRatio = safeDuration > 0 ? clamp01(safeCurrent / safeDuration) : 0
  const displayRatio = dragRatio !== null ? dragRatio : liveRatio
  const displayTime =
    dragRatio !== null ? dragRatio * safeDuration : safeCurrent

  const ratioFromClientX = useCallback((clientX) => {
    if (!Number.isFinite(clientX)) return null
    const el = trackRef.current
    if (!el) return null
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0) return null
    return clamp01((clientX - rect.left) / rect.width)
  }, [])

  const handlePointerDown = useCallback(
    (event) => {
      if (disabled || safeDuration <= 0) return
      event.preventDefault()
      const ratio = ratioFromClientX(event.clientX)
      if (ratio === null) return
      setDragRatio(ratio)
      setHoverRatio(ratio)
      const target = event.currentTarget
      if (typeof target.setPointerCapture === 'function') {
        try {
          target.setPointerCapture(event.pointerId)
        } catch {
          // Ignore environments without pointer capture.
        }
      }
    },
    [disabled, ratioFromClientX, safeDuration],
  )

  const handlePointerMove = useCallback(
    (event) => {
      if (disabled || safeDuration <= 0) return
      const ratio = ratioFromClientX(event.clientX)
      if (ratio === null) return
      setHoverRatio(ratio)
      if (dragRatio !== null) {
        setDragRatio(ratio)
      }
    },
    [disabled, dragRatio, ratioFromClientX, safeDuration],
  )

  const finishDrag = useCallback(
    (event, commit) => {
      if (dragRatio === null) return
      const eventRatio = event ? ratioFromClientX(event.clientX) : null
      const finalRatio = eventRatio !== null ? eventRatio : dragRatio
      setDragRatio(null)
      if (commit && safeDuration > 0) {
        onSeek?.(finalRatio * safeDuration)
      }
    },
    [dragRatio, onSeek, ratioFromClientX, safeDuration],
  )

  const handlePointerUp = useCallback(
    (event) => finishDrag(event, true),
    [finishDrag],
  )

  const handlePointerCancel = useCallback(
    (event) => finishDrag(event, false),
    [finishDrag],
  )

  const handlePointerLeave = useCallback(() => {
    if (dragRatio === null) {
      setHoverRatio(null)
    }
  }, [dragRatio])

  const handleKeyDown = useCallback(
    (event) => {
      if (disabled || safeDuration <= 0) return
      const step = event.shiftKey ? 15 : 5
      if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
        event.preventDefault()
        onSeek?.(Math.min(safeDuration, safeCurrent + step))
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
        event.preventDefault()
        onSeek?.(Math.max(0, safeCurrent - step))
      } else if (event.key === 'Home') {
        event.preventDefault()
        onSeek?.(0)
      } else if (event.key === 'End') {
        event.preventDefault()
        onSeek?.(safeDuration)
      }
    },
    [disabled, onSeek, safeCurrent, safeDuration],
  )

  const remaining = Math.max(0, safeDuration - displayTime)
  const durationLabel =
    showRemaining && safeDuration > 0
      ? `-${formatDuration(remaining)}`
      : formatDuration(safeDuration)

  const tooltipRatio = dragRatio !== null ? dragRatio : hoverRatio

  const djZone =
    djTransition &&
    safeDuration > 0 &&
    Number.isFinite(djTransition.outStart) &&
    Number.isFinite(djTransition.outEnd) &&
    djTransition.outEnd > djTransition.outStart
      ? {
          leftPct: clamp01(djTransition.outStart / safeDuration) * 100,
          widthPct:
            clamp01(
              (Math.min(djTransition.outEnd, safeDuration) -
                djTransition.outStart) /
                safeDuration,
            ) * 100,
          active:
            safeCurrent >= djTransition.outStart &&
            safeCurrent <= djTransition.outEnd,
        }
      : null

  return (
    <div className={clsx(classes.root, className)}>
      {showTimestamps && (
        <span
          className={clsx(classes.time, classes.timeCurrent)}
          data-testid="scrubber-current-time"
        >
          {formatDuration(displayTime)}
        </span>
      )}
      <div
        ref={trackRef}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={ariaLabel}
        aria-valuemin={0}
        aria-valuemax={Math.round(safeDuration)}
        aria-valuenow={Math.round(displayTime)}
        aria-valuetext={`${formatDuration(displayTime)} / ${formatDuration(safeDuration)}`}
        aria-disabled={disabled || safeDuration <= 0}
        data-testid="player-scrubber"
        className={clsx(
          classes.trackHitbox,
          (disabled || safeDuration <= 0) && classes.disabled,
          dragRatio !== null && classes.dragging,
        )}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onPointerLeave={handlePointerLeave}
        onKeyDown={handleKeyDown}
      >
        <div className={classes.rail}>
          <div
            className={classes.buffered}
            style={{ width: `${clamp01(buffered) * 100}%` }}
          />
          {djZone && djZone.widthPct > 0 && (
            <div
              className={clsx(
                classes.djMixZone,
                djZone.active && classes.djMixZoneActive,
              )}
              data-testid="scrubber-dj-zone"
              style={{
                left: `${djZone.leftPct}%`,
                width: `${djZone.widthPct}%`,
              }}
            />
          )}
          <div
            className={classes.fill}
            style={{ width: `${displayRatio * 100}%` }}
          />
        </div>
        <div
          className={classes.thumb}
          style={{ left: `${displayRatio * 100}%` }}
        />
        {tooltipRatio !== null && safeDuration > 0 && (
          <div
            className={classes.tooltip}
            style={{ left: `${tooltipRatio * 100}%` }}
          >
            {formatDuration(tooltipRatio * safeDuration)}
          </div>
        )}
      </div>
      {showTimestamps && (
        <button
          type="button"
          className={clsx(classes.time, classes.timeDuration)}
          onClick={() => setShowRemaining((prev) => !prev)}
          data-testid="scrubber-duration"
        >
          {durationLabel}
        </button>
      )}
    </div>
  )
}

export default ScrubberBar
