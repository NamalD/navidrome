import React, { useState } from 'react'
import Button from '@material-ui/core/Button'
import Popover from '@material-ui/core/Popover'
import { alpha, makeStyles } from '@material-ui/core/styles'
import clsx from 'clsx'
import { RiEdit2Line, RiRestartLine } from 'react-icons/ri'
import {
  MOOD_DEFINITIONS,
  MOOD_THRESHOLD,
  getActiveMoodTags,
  toggleMoodKey,
} from './djMoodUtils'

const useStyles = makeStyles(
  (theme) => {
    const isDark = theme.palette.type === 'dark'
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
        minWidth: 0,
        maxWidth: '100%',
        flexShrink: 0,
        '& svg': {
          flexShrink: 0,
        },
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
      triggerLabel: {
        minWidth: 0,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
      },
      triggerOverride: {
        borderColor: alpha(theme.palette.primary.main, 0.55),
        color: `var(--nd-player-accent, ${theme.palette.primary.main})`,
      },
      popoverPaper: {
        padding: theme.spacing(1.5),
        width: 248,
        borderRadius: 12,
        backgroundColor: alpha(
          theme.palette.background.paper,
          isDark ? 0.94 : 0.97,
        ),
        backdropFilter: 'blur(20px)',
        border: `1px solid ${alpha(theme.palette.divider, 0.18)}`,
      },
      titleRow: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        marginBottom: theme.spacing(1),
      },
      title: {
        fontSize: '0.72rem',
        fontWeight: 700,
        textTransform: 'uppercase',
        letterSpacing: '0.04em',
        color: theme.palette.text.secondary,
      },
      chipGrid: {
        display: 'flex',
        flexWrap: 'wrap',
        gap: 6,
      },
      chip: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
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
      },
      chipActive: {
        backgroundColor: alpha(
          theme.palette.primary.main,
          isDark ? 0.28 : 0.16,
        ),
        borderColor: `var(--nd-player-accent, ${theme.palette.primary.main})`,
        color: theme.palette.text.primary,
      },
      pct: {
        fontSize: '0.64rem',
        opacity: 0.72,
        fontVariantNumeric: 'tabular-nums',
      },
      footer: {
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        marginTop: theme.spacing(1.25),
      },
      hint: {
        fontSize: '0.66rem',
        color: theme.palette.text.secondary,
      },
      resetBtn: {
        fontSize: '0.68rem',
        padding: '2px 6px',
        minWidth: 0,
        textTransform: 'none',
      },
    }
  },
  { name: 'NDDjMoodEditor' },
)

const DjMoodEditor = ({
  trackId,
  moodInfo,
  onUpdateMood,
  maxVisible = 2,
  className,
}) => {
  const classes = useStyles()
  const [anchorEl, setAnchorEl] = useState(null)
  const [saving, setSaving] = useState(false)

  if (!trackId || !moodInfo?.mood) return null

  const { mood, autoMood, isOverride } = moodInfo
  const activeTags = getActiveMoodTags(mood)
  const summary =
    activeTags.length > 0
      ? activeTags
          .slice(0, maxVisible)
          .map((t) => t.label)
          .join(' · ')
      : 'Neutral'

  const handleOpen = (e) => {
    e.stopPropagation()
    setAnchorEl(e.currentTarget)
  }

  const handleClose = (e) => {
    e?.stopPropagation?.()
    setAnchorEl(null)
  }

  const handleToggle = async (e, key) => {
    e.stopPropagation()
    if (!onUpdateMood || saving) return
    setSaving(true)
    try {
      await onUpdateMood(trackId, toggleMoodKey(mood, key))
    } finally {
      setSaving(false)
    }
  }

  const handleReset = async (e) => {
    e.stopPropagation()
    if (!onUpdateMood || saving) return
    setSaving(true)
    try {
      await onUpdateMood(trackId, { reset: true })
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <button
        type="button"
        className={clsx(
          classes.trigger,
          isOverride && classes.triggerOverride,
          className,
        )}
        onClick={handleOpen}
        onKeyDown={(e) => e.stopPropagation()}
        title={
          isOverride
            ? 'Edited mood tags — click to change'
            : 'Auto-tagged mood — click to correct'
        }
        aria-label={`Edit mood tags: ${summary}`}
        data-testid={`dj-mood-pill-${trackId}`}
      >
        <span className={classes.triggerLabel}>{summary}</span>
        <RiEdit2Line size={10} aria-hidden="true" />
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
        <div className={classes.titleRow}>
          <span className={classes.title}>Track Mood</span>
          {isOverride && (
            <Button
              size="small"
              className={classes.resetBtn}
              startIcon={<RiRestartLine size={12} />}
              onClick={handleReset}
              disabled={saving}
              data-testid="dj-mood-reset"
            >
              Reset auto
            </Button>
          )}
        </div>
        <div className={classes.chipGrid}>
          {MOOD_DEFINITIONS.map(({ key, label }) => {
            const active = Number(mood[key]) >= MOOD_THRESHOLD
            const autoPct =
              autoMood && Number.isFinite(Number(autoMood[key]))
                ? Math.round(Number(autoMood[key]) * 100)
                : null
            return (
              <button
                key={key}
                type="button"
                className={clsx(classes.chip, active && classes.chipActive)}
                onClick={(e) => handleToggle(e, key)}
                disabled={saving}
                aria-pressed={active}
                data-testid={`dj-mood-chip-${key}`}
              >
                <span>{label}</span>
                {autoPct !== null && (
                  <span className={classes.pct}>{autoPct}%</span>
                )}
              </button>
            )
          })}
        </div>
        <div className={classes.footer}>
          <span className={classes.hint}>
            {isOverride
              ? 'Custom override (kept across re-scans)'
              : 'Click any tag to correct the DJ planner'}
          </span>
        </div>
      </Popover>
    </>
  )
}

export default DjMoodEditor
