import React from 'react'
import { alpha, makeStyles } from '@material-ui/core/styles'
import clsx from 'clsx'
import { RiDiscLine, RiMusic2Line } from 'react-icons/ri'
import { formatTransitionSummary, getDjMixProgress } from './djTransitionUtils'

const useStyles = makeStyles(
  (theme) => {
    const isDark = theme.palette.type === 'dark'
    return {
      pill: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 10,
        maxWidth: 'min(520px, calc(100vw - 48px))',
        padding: '5px 12px 5px 8px',
        borderRadius: 999,
        backgroundColor: alpha(
          theme.palette.background.paper,
          isDark ? 0.86 : 0.92,
        ),
        backdropFilter: 'blur(20px) saturate(165%)',
        WebkitBackdropFilter: 'blur(20px) saturate(165%)',
        border: `1px solid ${alpha(
          isDark ? '#ffffff' : '#000000',
          isDark ? 0.12 : 0.08,
        )}`,
        boxShadow: isDark
          ? '0 8px 26px rgba(0, 0, 0, 0.44)'
          : '0 6px 20px rgba(0, 0, 0, 0.12)',
        color: theme.palette.text.primary,
        fontSize: '0.74rem',
        lineHeight: 1.2,
        pointerEvents: 'auto',
        transition:
          'border-color 280ms ease, box-shadow 280ms ease, transform 220ms cubic-bezier(0.22, 1, 0.36, 1)',
        animation: '$hudIn 220ms cubic-bezier(0.22, 1, 0.36, 1) both',
        '@media (prefers-reduced-motion: reduce)': {
          animation: 'none',
          transition: 'none',
        },
      },
      pillMixing: {
        borderColor: `var(--nd-player-accent, ${theme.palette.primary.main})`,
        boxShadow: `0 8px 28px ${alpha(theme.palette.primary.main, isDark ? 0.34 : 0.22)}`,
      },
      '@keyframes hudIn': {
        from: { opacity: 0, transform: 'translateY(6px) scale(0.97)' },
        to: { opacity: 1, transform: 'translateY(0) scale(1)' },
      },
      discIcon: {
        color: `var(--nd-player-accent, ${theme.palette.primary.main})`,
        flexShrink: 0,
        animation: '$discSpin 5s linear infinite',
        '@media (prefers-reduced-motion: reduce)': {
          animation: 'none',
        },
      },
      discPaused: {
        animationPlayState: 'paused',
      },
      '@keyframes discSpin': {
        from: { transform: 'rotate(0deg)' },
        to: { transform: 'rotate(360deg)' },
      },
      dualCovers: {
        display: 'inline-flex',
        alignItems: 'center',
        flexShrink: 0,
      },
      miniCover: {
        width: 22,
        height: 22,
        borderRadius: 6,
        overflow: 'hidden',
        backgroundColor: alpha(theme.palette.text.primary, 0.1),
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        border: `1.5px solid ${theme.palette.background.paper}`,
        flexShrink: 0,
      },
      miniCoverOverlap: {
        marginLeft: -7,
      },
      miniCoverImg: {
        width: '100%',
        height: '100%',
        objectFit: 'cover',
        display: 'block',
      },
      textGroup: {
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        minWidth: 0,
        overflow: 'hidden',
      },
      statusLabel: {
        fontWeight: 700,
        letterSpacing: '0.04em',
        textTransform: 'uppercase',
        fontSize: '0.66rem',
        color: `var(--nd-player-accent, ${theme.palette.primary.main})`,
        flexShrink: 0,
      },
      nextTitle: {
        fontWeight: 600,
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        color: theme.palette.text.primary,
      },
      badge: {
        fontSize: '0.66rem',
        fontWeight: 600,
        fontVariantNumeric: 'tabular-nums',
        color: theme.palette.text.secondary,
        padding: '2px 7px',
        borderRadius: 999,
        backgroundColor: alpha(
          theme.palette.text.primary,
          isDark ? 0.08 : 0.06,
        ),
        flexShrink: 0,
        whiteSpace: 'nowrap',
      },
      crossfadeWrap: {
        position: 'relative',
        width: 58,
        height: 4,
        borderRadius: 999,
        backgroundColor: alpha(theme.palette.text.primary, 0.16),
        overflow: 'hidden',
        flexShrink: 0,
      },
      crossfadeFill: {
        height: '100%',
        borderRadius: 999,
        backgroundColor: `var(--nd-player-accent, ${theme.palette.primary.main})`,
        transition: 'width 180ms linear',
      },
      bassTick: {
        position: 'absolute',
        top: 0,
        bottom: 0,
        width: 2,
        backgroundColor: theme.palette.background.paper,
        opacity: 0.9,
      },
    }
  },
  { name: 'NDDjTransitionHud' },
)

const DjTransitionHud = ({
  djStatus,
  currentItem,
  currentTime = 0,
  isPlaying = false,
  className,
}) => {
  const classes = useStyles()

  if (!djStatus?.active) return null

  const { nextItem, transition, currentBpm } = djStatus
  const { isMixing, progress, startsIn } = getDjMixProgress(
    transition,
    currentTime,
  )
  const summary = formatTransitionSummary(transition)
  const nextTitle = nextItem?.song?.title || nextItem?.name || ''
  const showCountdown =
    !isMixing && startsIn !== null && startsIn > 0 && startsIn <= 20

  return (
    <div
      className={clsx(classes.pill, isMixing && classes.pillMixing, className)}
      data-testid="dj-transition-hud"
      data-mixing={isMixing ? 'true' : 'false'}
      role="status"
      aria-live="polite"
    >
      {isMixing ? (
        <span className={classes.dualCovers}>
          <span className={classes.miniCover}>
            {currentItem?.cover ? (
              <img
                src={currentItem.cover}
                alt=""
                className={classes.miniCoverImg}
              />
            ) : (
              <RiMusic2Line size={12} />
            )}
          </span>
          <span className={clsx(classes.miniCover, classes.miniCoverOverlap)}>
            {nextItem?.cover ? (
              <img
                src={nextItem.cover}
                alt=""
                className={classes.miniCoverImg}
              />
            ) : (
              <RiMusic2Line size={12} />
            )}
          </span>
        </span>
      ) : (
        <RiDiscLine
          size={16}
          className={clsx(classes.discIcon, !isPlaying && classes.discPaused)}
        />
      )}

      <div className={classes.textGroup}>
        <span className={classes.statusLabel}>
          {isMixing ? 'Mixing' : 'DJ'}
        </span>
        {nextTitle ? (
          <span className={classes.nextTitle} title={nextTitle}>
            {isMixing ? `into ${nextTitle}` : `Next: ${nextTitle}`}
          </span>
        ) : (
          <span className={classes.nextTitle}>Auto-mix ready</span>
        )}
      </div>

      {isMixing && (
        <div
          className={classes.crossfadeWrap}
          data-testid="dj-crossfade-progress"
        >
          <div
            className={classes.crossfadeFill}
            style={{ width: `${Math.round(progress * 100)}%` }}
          />
          {transition?.type === 'blend' && transition.bassSwapAt > 0 && (
            <span
              className={classes.bassTick}
              style={{ left: `${Math.round(transition.bassSwapAt * 100)}%` }}
            />
          )}
        </div>
      )}

      {showCountdown && (
        <span className={classes.badge} data-testid="dj-mix-countdown">
          in {startsIn}s
        </span>
      )}

      {summary && (
        <span className={classes.badge} data-testid="dj-transition-summary">
          {summary}
        </span>
      )}

      {!isMixing && currentBpm && (
        <span className={classes.badge} data-testid="dj-current-bpm">
          {currentBpm} BPM
        </span>
      )}
    </div>
  )
}

export default DjTransitionHud
