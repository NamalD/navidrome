import React from 'react'
import PropTypes from 'prop-types'
import { Tooltip } from '@material-ui/core'
import { alpha, makeStyles } from '@material-ui/core/styles'
import clsx from 'clsx'
import { RiTimeLine } from 'react-icons/ri'
import config from '../config'

const useStyles = makeStyles(
  (theme) => {
    const isDark = theme.palette.type === 'dark'
    const amber = isDark ? '#fbbf24' : '#b45309'
    const amberBg = alpha(isDark ? '#f59e0b' : '#d97706', isDark ? 0.16 : 0.12)
    const amberBorder = alpha(
      isDark ? '#fbbf24' : '#b45309',
      isDark ? 0.34 : 0.28,
    )
    return {
      inlineBadge: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 3,
        padding: '1px 6px',
        borderRadius: 999,
        fontSize: '0.66rem',
        fontWeight: 600,
        lineHeight: 1.35,
        letterSpacing: '0.01em',
        color: amber,
        backgroundColor: amberBg,
        border: `1px solid ${amberBorder}`,
        verticalAlign: 'middle',
        whiteSpace: 'nowrap',
        flexShrink: 0,
      },
      overlayBadge: {
        position: 'absolute',
        top: 8,
        left: 8,
        zIndex: 2,
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        padding: '2px 7px',
        borderRadius: 999,
        fontSize: '0.68rem',
        fontWeight: 600,
        lineHeight: 1.3,
        letterSpacing: '0.01em',
        color: '#fde68a',
        backgroundColor: 'rgba(14, 16, 20, 0.72)',
        border: '1px solid rgba(251, 191, 36, 0.42)',
        backdropFilter: 'blur(8px)',
        WebkitBackdropFilter: 'blur(8px)',
        whiteSpace: 'nowrap',
        pointerEvents: 'auto',
      },
      icon: {
        flexShrink: 0,
      },
    }
  },
  { name: 'NDDjAnalysisBadge' },
)

const isSongUnanalysed = (record) =>
  Boolean(
    config.enableDJAnalysis &&
    record &&
    !record.missing &&
    record.djAnalysed === false,
  )

const getAlbumAnalysisState = (record) => {
  if (
    !config.enableDJAnalysis ||
    !record ||
    record.missing ||
    typeof record.djAnalysedCount !== 'number' ||
    !record.songCount ||
    record.djAnalysedCount >= record.songCount
  ) {
    return null
  }
  return {
    analysed: record.djAnalysedCount,
    total: record.songCount,
    partial: record.djAnalysedCount > 0,
  }
}

export const SongUnanalysedBadge = ({ record, className }) => {
  const classes = useStyles()
  if (!isSongUnanalysed(record)) {
    return null
  }
  return (
    <Tooltip title="Not analysed yet for DJ mixing">
      <span
        className={clsx(classes.inlineBadge, className)}
        data-testid="song-unanalysed-badge"
        aria-label="Not analysed yet for DJ mixing"
      >
        <RiTimeLine size={11} className={classes.icon} aria-hidden="true" />
        <span>Unanalysed</span>
      </span>
    </Tooltip>
  )
}

SongUnanalysedBadge.propTypes = {
  record: PropTypes.object,
  className: PropTypes.string,
}

export const AlbumUnanalysedBadge = ({
  record,
  variant = 'inline',
  className,
}) => {
  const classes = useStyles()
  const state = getAlbumAnalysisState(record)
  if (!state) {
    return null
  }
  const tooltip = state.partial
    ? `${state.analysed} of ${state.total} songs analysed for DJ mixing`
    : 'Not analysed yet for DJ mixing'
  const label = state.partial
    ? variant === 'overlay'
      ? `${state.analysed}/${state.total}`
      : `${state.analysed}/${state.total} analysed`
    : variant === 'overlay'
      ? 'Unanalysed'
      : 'Not analysed yet'

  return (
    <Tooltip title={tooltip}>
      <span
        className={clsx(
          variant === 'overlay' ? classes.overlayBadge : classes.inlineBadge,
          className,
        )}
        data-testid="album-unanalysed-badge"
        aria-label={tooltip}
      >
        <RiTimeLine size={11} className={classes.icon} aria-hidden="true" />
        <span>{label}</span>
      </span>
    </Tooltip>
  )
}

AlbumUnanalysedBadge.propTypes = {
  record: PropTypes.object,
  variant: PropTypes.oneOf(['inline', 'overlay']),
  className: PropTypes.string,
}
