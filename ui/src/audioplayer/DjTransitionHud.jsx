import React from 'react'
import { alpha, makeStyles, useTheme } from '@material-ui/core/styles'
import clsx from 'clsx'
import { RiDiscLine, RiMusic2Line } from 'react-icons/ri'
import { formatTransitionSummary, getDjMixProgress } from './djTransitionUtils'
import DjMoodEditor from './DjMoodEditor'
import DjWalkPicker from './DjWalkPicker'
import DjFeedback from './DjFeedback'
import { pairToRate } from './dj/feedback'

const useStyles = makeStyles(
  (theme) => {
    const isDark = theme.palette.type === 'dark'
    return {
      pill: {
        display: 'inline-flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        rowGap: 6,
        columnGap: 8,
        width: 'fit-content',
        minWidth: 0,
        maxWidth: 'min(100%, 1400px)',
        boxSizing: 'border-box',
        padding: '5px 12px 5px 10px',
        borderRadius: 18,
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
      pillWarning: {
        borderColor: alpha(theme.palette.warning.main, isDark ? 0.45 : 0.4),
      },
      seam: {
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        rowGap: 4,
        columnGap: 14,
        width: '100%',
        maxWidth: 'none',
        minHeight: 34,
        boxSizing: 'border-box',
        padding: '4px 20px',
        borderRadius: 0,
        backgroundColor: '#19191b',
        backdropFilter: 'none',
        WebkitBackdropFilter: 'none',
        border: 'none',
        borderTop: '1px solid rgba(240, 240, 244, 0.085)',
        boxShadow: 'none',
        color: '#c3c3c9',
        fontSize: '0.75rem',
        lineHeight: 1.2,
        pointerEvents: 'auto',
      },
      seamMixing: {
        borderTopColor: '#98a2eb',
      },
      seamWarning: {
        borderTopColor: '#e3ba69',
      },
      seamBadge: {
        fontFamily:
          "'SF Mono', 'Menlo', 'Monaco', 'Consolas', 'Liberation Mono', monospace",
        fontSize: '0.7rem',
        fontWeight: 500,
        fontVariantNumeric: 'tabular-nums',
        color: '#8e8e98',
        padding: 0,
        borderRadius: 0,
        backgroundColor: 'transparent',
        flexShrink: 0,
        whiteSpace: 'nowrap',
      },
      seamCrossfadeWrap: {
        position: 'relative',
        width: 110,
        height: 2,
        borderRadius: 0,
        backgroundColor: '#131315',
        overflow: 'hidden',
        flexShrink: 0,
      },
      seamCrossfadeFill: {
        height: '100%',
        borderRadius: 0,
        backgroundColor: '#98a2eb',
        transition: 'width 180ms linear',
      },
      statusWarning: {
        color: theme.palette.warning.main,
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
      lead: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 8,
        minWidth: 0,
        maxWidth: '100%',
        flex: '0 1 auto',
      },
      textGroup: {
        display: 'flex',
        alignItems: 'center',
        gap: 6,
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
        minWidth: 0,
        maxWidth: 320,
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
        maxWidth: '100%',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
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
  integrated = false,
  className,
}) => {
  const classes = useStyles()
  const theme = useTheme()
  const isSeam = Boolean(integrated || theme.studioNoir)

  const visible = Boolean(djStatus?.enabled || djStatus?.active)
  if (!visible) return null

  const { nextItem, transition, currentBpm, status } = djStatus
  const { isMixing, progress, startsIn } = getDjMixProgress(
    transition,
    currentTime,
  )
  const summary = formatTransitionSummary(transition)
  const nextTitle = nextItem?.song?.title || nextItem?.name || ''
  const showCountdown =
    !isMixing && startsIn !== null && startsIn > 0 && startsIn <= 20
  const isWarning = status === 'unanalysed' || status === 'unsupported'
  const feedbackPair = djStatus.active
    ? pairToRate({
        current: currentItem,
        nextItem,
        prevItem: djStatus.prevItem,
        isMixing,
      })
    : null
  const itemTitle = (item) => item?.song?.title || item?.name || ''

  let message = 'Auto-mix ready'
  if (status === 'unsupported') {
    message = 'Not supported in this browser'
  } else if (status === 'starting') {
    message = 'Starting mixer…'
  } else if (status === 'picking') {
    message = 'Picking next song…'
  } else if (status === 'planning') {
    message = nextTitle ? `Planning mix into ${nextTitle}…` : 'Planning mix…'
  } else if (status === 'unanalysed') {
    message = nextTitle
      ? `Not analysed yet — playing straight into ${nextTitle}`
      : 'Song not analysed yet — playing straight through'
  } else if (nextTitle) {
    message = isMixing ? `into ${nextTitle}` : `Next: ${nextTitle}`
  }

  return (
    <div
      className={clsx(
        isSeam ? classes.seam : classes.pill,
        isMixing && (isSeam ? classes.seamMixing : classes.pillMixing),
        isWarning && (isSeam ? classes.seamWarning : classes.pillWarning),
        className,
      )}
      data-testid="dj-transition-hud"
      data-layout={isSeam ? 'seam' : 'pill'}
      data-mixing={isMixing ? 'true' : 'false'}
      data-status={status || (djStatus.active ? 'ready' : 'off')}
      role="status"
      aria-live="polite"
    >
      <div className={classes.lead}>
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
            className={clsx(
              classes.discIcon,
              isWarning && classes.statusWarning,
              (!isPlaying || isWarning) && classes.discPaused,
            )}
          />
        )}

        <div className={classes.textGroup}>
          <span
            className={clsx(
              classes.statusLabel,
              isWarning && classes.statusWarning,
            )}
          >
            {isMixing ? 'Mixing' : 'DJ'}
          </span>
          <span className={classes.nextTitle} title={message}>
            {message}
          </span>
        </div>
      </div>

      {isMixing && (
        <div
          className={isSeam ? classes.seamCrossfadeWrap : classes.crossfadeWrap}
          data-testid="dj-crossfade-progress"
        >
          <div
            className={
              isSeam ? classes.seamCrossfadeFill : classes.crossfadeFill
            }
            style={{ width: `${Math.round(progress * 100)}%` }}
          />
          {(transition?.type === 'blend' ||
            transition?.type === 'filter' ||
            transition?.type === 'duck' ||
            transition?.type === 'stem_blend') &&
            transition.bassSwapAt > 0 && (
              <span
                className={classes.bassTick}
                style={{ left: `${Math.round(transition.bassSwapAt * 100)}%` }}
              />
            )}
        </div>
      )}

      {showCountdown && (
        <span
          className={isSeam ? classes.seamBadge : classes.badge}
          data-testid="dj-mix-countdown"
        >
          in {startsIn}s
        </span>
      )}

      {summary && (
        <span
          className={isSeam ? classes.seamBadge : classes.badge}
          data-testid="dj-transition-summary"
        >
          {summary}
        </span>
      )}

      {!isMixing && currentBpm && (
        <span
          className={isSeam ? classes.seamBadge : classes.badge}
          data-testid="dj-current-bpm"
        >
          {currentBpm} BPM
        </span>
      )}

      {feedbackPair && djStatus.rateMix && (
        <DjFeedback
          pair={feedbackPair}
          feedbackFor={djStatus.feedbackFor}
          rateMix={djStatus.rateMix}
          commentMix={djStatus.commentMix}
          variant={isMixing ? 'inline' : 'compact'}
          fromTitle={itemTitle(isMixing ? currentItem : djStatus.prevItem)}
          toTitle={itemTitle(isMixing ? nextItem : currentItem)}
        />
      )}

      {!isMixing && currentItem?.trackId && djStatus?.moodForTrack && (
        <DjMoodEditor
          trackId={currentItem.trackId}
          moodInfo={djStatus.moodForTrack(currentItem.trackId)}
          onUpdateMood={djStatus.updateTrackMood}
          maxVisible={2}
        />
      )}

      {!isMixing && djStatus?.chooseWalk && (
        <DjWalkPicker
          walk={djStatus.walk}
          walkStep={djStatus.walkStep}
          onChoose={djStatus.chooseWalk}
          disabled={!djStatus.canWalk}
        />
      )}
    </div>
  )
}

export default DjTransitionHud
