import React, { useState } from 'react'
import Popover from '@material-ui/core/Popover'
import { alpha, makeStyles } from '@material-ui/core/styles'
import clsx from 'clsx'
import { RiRouteLine } from 'react-icons/ri'
import {
  DEFAULT_WALK_LENGTH,
  WALK_LENGTHS,
  WALK_PRESETS,
  isLyrical,
  walkLabel,
} from './dj/walk'

const useStyles = makeStyles(
  (theme) => {
    const isDark = theme.palette.type === 'dark'
    const chip = {
      display: 'inline-flex',
      alignItems: 'center',
      padding: '4px 9px',
      borderRadius: 999,
      fontSize: '0.72rem',
      fontWeight: 600,
      border: `1px solid ${alpha(theme.palette.text.primary, 0.16)}`,
      backgroundColor: alpha(theme.palette.text.primary, 0.05),
      color: theme.palette.text.secondary,
      cursor: 'pointer',
      transition: 'all 120ms ease',
      '&:hover': {
        borderColor: alpha(theme.palette.primary.main, 0.6),
      },
      '&:disabled': {
        cursor: 'default',
        opacity: 0.5,
      },
    }
    return {
      trigger: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        border: `1px solid ${alpha(theme.palette.text.primary, isDark ? 0.14 : 0.12)}`,
        backgroundColor: alpha(
          theme.palette.text.primary,
          isDark ? 0.08 : 0.05,
        ),
        color: theme.palette.text.secondary,
        borderRadius: 999,
        padding: '1px 7px',
        fontSize: '0.65rem',
        fontWeight: 600,
        lineHeight: 1.4,
        cursor: 'pointer',
        whiteSpace: 'nowrap',
        flexShrink: 0,
        transition: 'background-color 140ms ease, border-color 140ms ease',
        '&:hover': {
          backgroundColor: alpha(
            theme.palette.primary.main,
            isDark ? 0.2 : 0.12,
          ),
          borderColor: alpha(theme.palette.primary.main, 0.5),
          color: theme.palette.text.primary,
        },
      },
      triggerActive: {
        borderColor: alpha(theme.palette.primary.main, 0.55),
        color: `var(--nd-player-accent, ${theme.palette.primary.main})`,
      },
      popoverPaper: {
        padding: theme.spacing(1.5),
        width: 272,
        borderRadius: 12,
        backgroundColor: alpha(
          theme.palette.background.paper,
          isDark ? 0.94 : 0.97,
        ),
        backdropFilter: 'blur(20px)',
        border: `1px solid ${alpha(theme.palette.divider, 0.18)}`,
      },
      title: {
        display: 'block',
        fontSize: '0.72rem',
        fontWeight: 700,
        textTransform: 'uppercase',
        letterSpacing: '0.04em',
        color: theme.palette.text.secondary,
        margin: theme.spacing(0, 0, 1),
      },
      sectionTitle: {
        display: 'block',
        fontSize: '0.66rem',
        fontWeight: 600,
        color: theme.palette.text.secondary,
        margin: theme.spacing(1.25, 0, 0.75),
      },
      chipGrid: {
        display: 'flex',
        flexWrap: 'wrap',
        gap: 6,
      },
      chip,
      chipActive: {
        backgroundColor: alpha(
          theme.palette.primary.main,
          isDark ? 0.28 : 0.16,
        ),
        borderColor: `var(--nd-player-accent, ${theme.palette.primary.main})`,
        color: theme.palette.text.primary,
      },
      hint: {
        display: 'block',
        marginTop: theme.spacing(1.25),
        fontSize: '0.66rem',
        color: theme.palette.text.secondary,
      },
    }
  },
  { name: 'NDDjWalkPicker' },
)

// The direction a DJ set follows: the default energy wave, or a mood walk over 8, 12 or 16 tracks starting
// from the playing song. Picking one replaces the songs the DJ queued but hasn't played yet.
const DjWalkPicker = ({
  walk,
  walkStep = 0,
  onChoose,
  disabled = false,
  className,
}) => {
  const classes = useStyles()
  const [anchorEl, setAnchorEl] = useState(null)
  const [length, setLength] = useState(walk?.length || DEFAULT_WALK_LENGTH)

  if (!onChoose) return null

  const summary = !walk
    ? 'Default wave'
    : isLyrical(walk)
      ? walkLabel(walk.preset)
      : `${walkLabel(walk.preset)} · ${walkStep}/${walk.length}`

  const handleOpen = (e) => {
    e.stopPropagation()
    setLength(walk?.length || length)
    setAnchorEl(e.currentTarget)
  }

  const handleClose = (e) => {
    e?.stopPropagation?.()
    setAnchorEl(null)
  }

  const choose = (e, preset) => {
    e.stopPropagation()
    setAnchorEl(null)
    const unchanged =
      preset === (walk?.preset || '') &&
      (!preset || isLyrical(walk) || length === walk.length)
    if (!unchanged) onChoose(preset, length)
  }

  const groups = [
    {
      title: 'Energy',
      presets: WALK_PRESETS.filter((p) => !p.mood && !p.lyrical),
    },
    { title: 'Toward a mood', presets: WALK_PRESETS.filter((p) => p.mood) },
    {
      title: 'By lyrics (ignores the sound, until changed)',
      presets: WALK_PRESETS.filter((p) => p.lyrical),
    },
  ]

  return (
    <>
      <button
        type="button"
        className={clsx(
          classes.trigger,
          walk && classes.triggerActive,
          className,
        )}
        onClick={handleOpen}
        onKeyDown={(e) => e.stopPropagation()}
        disabled={disabled}
        title={
          disabled
            ? 'Set direction needs the playing song to be analysed'
            : 'Choose where the DJ set heads next'
        }
        aria-label={`Set direction: ${summary}`}
        data-testid="dj-walk-trigger"
      >
        <RiRouteLine size={10} aria-hidden="true" />
        <span>{summary}</span>
      </button>
      <Popover
        open={Boolean(anchorEl)}
        anchorEl={anchorEl}
        onClose={handleClose}
        onClick={(e) => e.stopPropagation()}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        transformOrigin={{ vertical: 'top', horizontal: 'left' }}
        PaperProps={{ className: classes.popoverPaper }}
      >
        <span className={classes.title}>Set direction</span>
        <span className={classes.sectionTitle}>Over</span>
        <div className={classes.chipGrid}>
          {WALK_LENGTHS.map((n) => (
            <button
              key={n}
              type="button"
              className={clsx(classes.chip, n === length && classes.chipActive)}
              onClick={(e) => {
                e.stopPropagation()
                setLength(n)
              }}
              aria-pressed={n === length}
              data-testid={`dj-walk-length-${n}`}
            >
              {n} tracks
            </button>
          ))}
        </div>
        {groups.map(({ title, presets }) => (
          <React.Fragment key={title}>
            <span className={classes.sectionTitle}>{title}</span>
            <div className={classes.chipGrid}>
              {presets.map(({ key, label }) => {
                const selected = (walk?.preset || '') === key
                return (
                  <button
                    key={key || 'wave'}
                    type="button"
                    className={clsx(
                      classes.chip,
                      selected && classes.chipActive,
                    )}
                    onClick={(e) => choose(e, key)}
                    aria-pressed={selected}
                    data-testid={`dj-walk-preset-${key || 'wave'}`}
                  >
                    {label}
                  </button>
                )
              })}
            </div>
          </React.Fragment>
        ))}
        <span className={classes.hint}>
          Starts from the playing song. Songs the DJ queued but hasn’t played
          are re-picked; songs you queued stay.
        </span>
      </Popover>
    </>
  )
}

export default DjWalkPicker
