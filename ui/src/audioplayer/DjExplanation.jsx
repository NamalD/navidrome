import React, { useState } from 'react'
import Popover from '@material-ui/core/Popover'
import { alpha, makeStyles } from '@material-ui/core/styles'
import clsx from 'clsx'
import { RiQuestionLine } from 'react-icons/ri'
import { formatTransitionSummary } from './djTransitionUtils'
import { describePick } from './dj/explain'

const useStyles = makeStyles(
  (theme) => {
    const isDark = theme.palette.type === 'dark'
    const accent = `var(--nd-player-accent, ${theme.palette.primary.main})`
    return {
      trigger: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 3,
        alignSelf: 'flex-start',
        flexShrink: 0,
        whiteSpace: 'nowrap',
        border: `1px dashed ${alpha(theme.palette.text.primary, isDark ? 0.3 : 0.25)}`,
        background: 'none',
        color: theme.palette.text.secondary,
        borderRadius: 999,
        padding: '1px 7px',
        fontSize: '0.65rem',
        fontWeight: 600,
        lineHeight: 1.4,
        cursor: 'pointer',
        '&:hover': { color: theme.palette.text.primary, borderColor: accent },
      },
      paper: {
        padding: theme.spacing(1.5),
        width: 340,
        maxWidth: 'calc(100vw - 32px)',
        borderRadius: 12,
        backgroundColor: alpha(
          theme.palette.background.paper,
          isDark ? 0.96 : 0.98,
        ),
        backdropFilter: 'blur(20px)',
        border: `1px solid ${alpha(theme.palette.divider, 0.18)}`,
        fontSize: '0.76rem',
        lineHeight: 1.45,
      },
      title: {
        fontSize: '0.72rem',
        fontWeight: 700,
        textTransform: 'uppercase',
        letterSpacing: '0.04em',
        color: theme.palette.text.secondary,
      },
      songs: {
        color: theme.palette.text.secondary,
        margin: '2px 0 8px',
      },
      para: { margin: '0 0 6px' },
      heading: {
        fontSize: '0.68rem',
        fontWeight: 700,
        textTransform: 'uppercase',
        letterSpacing: '0.03em',
        color: theme.palette.text.secondary,
        margin: '10px 0 4px',
      },
      factor: {
        display: 'grid',
        gridTemplateColumns: '1fr 52px 44px',
        alignItems: 'center',
        gap: 6,
        padding: '2px 0',
      },
      bar: {
        height: 4,
        borderRadius: 999,
        backgroundColor: alpha(theme.palette.text.primary, 0.12),
        overflow: 'hidden',
      },
      details: {
        margin: '0 0 4px',
        paddingLeft: 14,
        color: theme.palette.text.secondary,
        fontSize: '0.72rem',
        lineHeight: 1.35,
      },
      barFill: { height: '100%', backgroundColor: accent },
      barFillNeg: { backgroundColor: theme.palette.error.main },
      points: {
        textAlign: 'right',
        fontVariantNumeric: 'tabular-nums',
        fontWeight: 600,
      },
      negative: { color: theme.palette.error.main },
      total: {
        display: 'flex',
        justifyContent: 'space-between',
        borderTop: `1px solid ${alpha(theme.palette.divider, 0.3)}`,
        marginTop: 4,
        paddingTop: 4,
        fontWeight: 700,
      },
      list: { margin: 0, paddingLeft: 18 },
    }
  },
  { name: 'NDDjExplanation' },
)

const stop = (e) => e.stopPropagation()

const signed = (v) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(2)}`

// A "Why?" button that opens how the DJ came to pick a song: `plan` is the planner's plan into it (with
// `explain` when Debug mode was on as it was planned).
const DjExplanation = ({ plan, fromTitle = '', toTitle = '', className }) => {
  const classes = useStyles()
  const [anchorEl, setAnchorEl] = useState(null)
  if (!plan) return null
  const e = plan.explain
  const factors = e?.factors || []
  const maxAbs = Math.max(0.01, ...factors.map((f) => Math.abs(f.points)))
  const transition = formatTransitionSummary(plan.transition)

  return (
    <>
      <button
        type="button"
        className={clsx(classes.trigger, className)}
        onClick={(ev) => {
          ev.stopPropagation()
          setAnchorEl(ev.currentTarget)
        }}
        onKeyDown={stop}
        title="Why did the DJ pick this song?"
        aria-label="Why did the DJ pick this song?"
        data-testid="dj-explain-open"
      >
        <RiQuestionLine size={11} aria-hidden="true" />
        <span>Why?</span>
      </button>
      <Popover
        open={Boolean(anchorEl)}
        anchorEl={anchorEl}
        onClose={(ev) => {
          ev?.stopPropagation?.()
          setAnchorEl(null)
        }}
        onClick={stop}
        onKeyDown={stop}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        transformOrigin={{ vertical: 'top', horizontal: 'left' }}
        PaperProps={{
          className: classes.paper,
          'data-testid': 'dj-explain-popover',
        }}
      >
        <div className={classes.title}>Why this song?</div>
        {(fromTitle || toTitle) && (
          <div className={classes.songs}>
            {fromTitle} → {toTitle}
          </div>
        )}
        {!e ? (
          <p className={classes.para}>
            No explanation was recorded for this song: it was planned while
            Debug mode was off, or ordered by Smart DJ Order. Songs the DJ plans
            from now on will have one.
          </p>
        ) : (
          <>
            {describePick(e).map((line) => (
              <p key={line} className={classes.para}>
                {line}
              </p>
            ))}
            <div className={classes.heading}>Its score</div>
            {factors.map((f) => (
              <React.Fragment key={`${f.name}-${f.label}`}>
                <div
                  className={classes.factor}
                  data-testid={`dj-explain-factor-${f.name}`}
                >
                  <span>
                    {f.label}
                    {f.weight > 0 && f.score !== undefined && (
                      <span className={classes.songs}>
                        {' '}
                        ({f.score.toFixed(2)} × {f.weight.toFixed(2)})
                      </span>
                    )}
                  </span>
                  <span className={classes.bar}>
                    <span
                      className={clsx(
                        classes.barFill,
                        f.points < 0 && classes.barFillNeg,
                      )}
                      style={{
                        display: 'block',
                        width: `${Math.round((Math.abs(f.points) / maxAbs) * 100)}%`,
                      }}
                    />
                  </span>
                  <span
                    className={clsx(
                      classes.points,
                      f.points < 0 && classes.negative,
                    )}
                  >
                    {f.score === undefined && f.points === 0
                      ? '–'
                      : signed(f.points)}
                  </span>
                </div>
                {f.details?.length > 0 && (
                  <ul
                    className={classes.details}
                    data-testid={`dj-explain-details-${f.name}`}
                  >
                    {f.details.map((d) => (
                      <li key={d}>{d}</li>
                    ))}
                  </ul>
                )}
              </React.Fragment>
            ))}
            <div className={classes.total}>
              <span>Score</span>
              <span>{Number(e.total).toFixed(2)} of 1</span>
            </div>
            {e.runnersUp?.length > 0 && (
              <>
                <div className={classes.heading}>
                  Best other songs at this point
                </div>
                <ol className={classes.list}>
                  {e.runnersUp.map((r) => (
                    <li key={r.songId}>
                      {r.label} ({Number(r.total).toFixed(2)})
                    </li>
                  ))}
                </ol>
              </>
            )}
          </>
        )}
        {transition && (
          <>
            <div className={classes.heading}>Planned mix</div>
            <p className={classes.para}>{transition}</p>
          </>
        )}
      </Popover>
    </>
  )
}

export default DjExplanation
