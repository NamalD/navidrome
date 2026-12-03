import React, { useRef, useState } from 'react'
import Button from '@material-ui/core/Button'
import Popover from '@material-ui/core/Popover'
import { alpha, makeStyles } from '@material-ui/core/styles'
import clsx from 'clsx'
import {
  RiThumbDownFill,
  RiThumbDownLine,
  RiThumbUpFill,
  RiThumbUpLine,
} from 'react-icons/ri'
import {
  FEEDBACK_LABELS,
  FEEDBACK_TARGETS,
  downloadFeedback,
  tagsFor,
} from './dj/feedback'

const SHORT_LABELS = { song: 'Song', transition: 'Mix' }
const MAX_COMMENT = 2000

const useStyles = makeStyles(
  (theme) => {
    const isDark = theme.palette.type === 'dark'
    const accent = `var(--nd-player-accent, ${theme.palette.primary.main})`
    return {
      group: {
        display: 'inline-flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 6,
        minWidth: 0,
        maxWidth: '100%',
        flexShrink: 0,
      },
      pair: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 1,
        padding: '0 2px 0 7px',
        borderRadius: 999,
        border: `1px solid ${alpha(theme.palette.text.primary, isDark ? 0.14 : 0.12)}`,
        backgroundColor: alpha(
          theme.palette.text.primary,
          isDark ? 0.08 : 0.05,
        ),
      },
      pairLabel: {
        fontSize: '0.62rem',
        fontWeight: 700,
        letterSpacing: '0.03em',
        textTransform: 'uppercase',
        color: theme.palette.text.secondary,
        marginRight: 2,
      },
      thumb: {
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: 22,
        height: 20,
        padding: 0,
        border: 'none',
        borderRadius: 999,
        background: 'none',
        color: theme.palette.text.secondary,
        cursor: 'pointer',
        transition: 'color 120ms ease, background-color 120ms ease',
        '&:hover': {
          color: theme.palette.text.primary,
          backgroundColor: alpha(theme.palette.text.primary, 0.1),
        },
        '&:disabled': { cursor: 'default', opacity: 0.6 },
      },
      thumbUpOn: { color: accent },
      thumbDownOn: { color: theme.palette.error.main },
      compact: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        minWidth: 0,
        maxWidth: '100%',
        flexShrink: 0,
        whiteSpace: 'nowrap',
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
        '&:hover': {
          borderColor: alpha(theme.palette.primary.main, 0.5),
          color: theme.palette.text.primary,
        },
      },
      paper: {
        padding: theme.spacing(1.5),
        width: 280,
        borderRadius: 12,
        backgroundColor: alpha(
          theme.palette.background.paper,
          isDark ? 0.94 : 0.97,
        ),
        backdropFilter: 'blur(20px)',
        border: `1px solid ${alpha(theme.palette.divider, 0.18)}`,
      },
      title: {
        fontSize: '0.72rem',
        fontWeight: 700,
        textTransform: 'uppercase',
        letterSpacing: '0.04em',
        color: theme.palette.text.secondary,
      },
      songs: {
        fontSize: '0.72rem',
        color: theme.palette.text.secondary,
        margin: '2px 0 8px',
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
      },
      row: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '3px 4px 3px 8px',
        borderRadius: 8,
        fontSize: '0.78rem',
        fontWeight: 600,
        cursor: 'pointer',
      },
      rowSelected: {
        backgroundColor: alpha(theme.palette.text.primary, 0.07),
      },
      question: {
        fontSize: '0.72rem',
        color: theme.palette.text.secondary,
        margin: '10px 0 6px',
      },
      chips: { display: 'flex', flexWrap: 'wrap', gap: 5 },
      chip: {
        padding: '3px 8px',
        borderRadius: 999,
        fontSize: '0.7rem',
        fontWeight: 600,
        border: `1px solid ${alpha(theme.palette.text.primary, 0.16)}`,
        backgroundColor: alpha(theme.palette.text.primary, 0.05),
        color: theme.palette.text.secondary,
        cursor: 'pointer',
        '&:hover': { borderColor: alpha(theme.palette.primary.main, 0.6) },
      },
      chipOn: {
        backgroundColor: alpha(
          theme.palette.primary.main,
          isDark ? 0.28 : 0.16,
        ),
        borderColor: accent,
        color: theme.palette.text.primary,
      },
      comment: {
        width: '100%',
        boxSizing: 'border-box',
        marginTop: 8,
        padding: '6px 8px',
        borderRadius: 8,
        resize: 'vertical',
        minHeight: 56,
        font: 'inherit',
        fontSize: '0.78rem',
        color: theme.palette.text.primary,
        backgroundColor: alpha(theme.palette.text.primary, 0.05),
        border: `1px solid ${alpha(theme.palette.text.primary, 0.18)}`,
        '&:focus': { outline: 'none', borderColor: accent },
      },
      footer: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        marginTop: 6,
        gap: 8,
      },
      status: { fontSize: '0.68rem', color: theme.palette.text.secondary },
      statusError: { color: theme.palette.error.main },
      btn: { fontSize: '0.72rem', textTransform: 'none', minWidth: 0 },
      download: {
        display: 'block',
        marginTop: 6,
        padding: 0,
        border: 'none',
        background: 'none',
        fontSize: '0.66rem',
        color: theme.palette.text.secondary,
        textDecoration: 'underline',
        cursor: 'pointer',
        '&:hover': { color: theme.palette.text.primary },
      },
    }
  },
  { name: 'NDDjFeedback' },
)

const stop = (e) => e.stopPropagation()

const Thumbs = ({ classes, entry, onRate, label }) => {
  const up = entry?.rating === 1
  const down = entry?.rating === -1
  const busy = Boolean(entry?.pending)
  return (
    <>
      <button
        type="button"
        className={clsx(classes.thumb, up && classes.thumbUpOn)}
        onClick={(e) => onRate(e, 1)}
        onKeyDown={stop}
        disabled={busy}
        aria-pressed={up}
        aria-label={`${label}: thumbs up`}
        title={`${label}: thumbs up`}
      >
        {up ? <RiThumbUpFill size={13} /> : <RiThumbUpLine size={13} />}
      </button>
      <button
        type="button"
        className={clsx(classes.thumb, down && classes.thumbDownOn)}
        onClick={(e) => onRate(e, -1)}
        onKeyDown={stop}
        disabled={busy}
        aria-pressed={down}
        aria-label={`${label}: thumbs down`}
        title={`${label}: thumbs down`}
      >
        {down ? <RiThumbDownFill size={13} /> : <RiThumbDownLine size={13} />}
      </button>
    </>
  )
}

// Thumbs up/down on a DJ mix decision, the move from song `pair.fromId` into `pair.toId`: on the DJ's choice
// of that song, and on the transition into it. A thumb saves at once and opens a box for an optional comment
// and quick tags. `variant` 'inline' shows both thumb pairs; 'compact' shows one button that opens them.
// `feedbackFor`, `rateMix` and `commentMix` come from useDjPlayback.
const DjFeedback = ({
  pair,
  feedbackFor,
  rateMix,
  commentMix,
  variant = 'inline',
  fromTitle = '',
  toTitle = '',
  className,
}) => {
  const classes = useStyles()
  const groupRef = useRef(null)
  const [anchorEl, setAnchorEl] = useState(null)
  // The pair the box is open for, so a pair change (the mix ending) doesn't move a comment being typed.
  const [openPair, setOpenPair] = useState(null)
  const [target, setTarget] = useState('transition')
  const [comment, setComment] = useState('')
  const [tags, setTags] = useState([])
  const [status, setStatus] = useState(null) // null, 'saving', 'error'

  if (!pair?.fromId || !pair?.toId || !feedbackFor || !rateMix) return null

  const shown = openPair || pair
  const entryFor = (p, t) => feedbackFor(p.fromId, p.toId, t)

  const open = (p, t, anchor) => {
    const entry = entryFor(p, t)
    setOpenPair(p)
    setTarget(t)
    setComment(entry?.comment || '')
    setTags(entry?.tags || [])
    setStatus(null)
    setAnchorEl(anchor)
  }

  const close = (e) => {
    e?.stopPropagation?.()
    setAnchorEl(null)
    setOpenPair(null)
  }

  const rate = async (p, t, rating) => {
    const prev = entryFor(p, t)
    if (prev?.rating !== rating) {
      setTags([])
    }
    setTarget(t)
    setStatus('saving')
    const entry = await rateMix({
      fromId: p.fromId,
      toId: p.toId,
      target: t,
      rating,
      during: p.during,
    })
    setStatus(entry?.error ? 'error' : null)
  }

  const handleInlineThumb = (t) => (e, rating) => {
    e.stopPropagation()
    if (anchorEl) {
      // Rating the other target, or flipping a thumb, while the box is open: keep it open on that one.
      const prev = entryFor(shown, t)
      if (t !== target) {
        setComment(prev?.comment || '')
        setTags(prev?.tags || [])
      }
      rate(shown, t, rating)
      return
    }
    open(pair, t, groupRef.current || e.currentTarget)
    rate(pair, t, rating)
  }

  const handlePopoverThumb = (t) => (e, rating) => {
    e.stopPropagation()
    if (t !== target) {
      const prev = entryFor(shown, t)
      setComment(prev?.comment || '')
      setTags(prev?.tags || [])
    }
    rate(shown, t, rating)
  }

  const selectRow = (t) => {
    if (t === target) return
    const entry = entryFor(shown, t)
    setTarget(t)
    setComment(entry?.comment || '')
    setTags(entry?.tags || [])
    setStatus(null)
  }

  const toggleTag = (tag) =>
    setTags((cur) =>
      cur.includes(tag) ? cur.filter((x) => x !== tag) : [...cur, tag],
    )

  const current = entryFor(shown, target)
  const rated = current?.rating === 1 || current?.rating === -1

  const save = async (e) => {
    e?.stopPropagation?.()
    if (!rated || !commentMix) return
    setStatus('saving')
    const entry = await commentMix({
      fromId: shown.fromId,
      toId: shown.toId,
      target,
      comment: comment.trim(),
      tags,
    })
    if (entry?.error) {
      setStatus('error')
      return
    }
    close()
  }

  const handleKeyDown = (e) => {
    e.stopPropagation()
    if (e.key === 'Enter' && !e.shiftKey && e.target.tagName === 'TEXTAREA') {
      e.preventDefault()
      save()
    }
  }

  const ratedCount = FEEDBACK_TARGETS.filter((t) =>
    Boolean(entryFor(pair, t)?.id),
  ).length

  return (
    <>
      {variant === 'compact' ? (
        <button
          type="button"
          ref={groupRef}
          className={clsx(classes.compact, className)}
          onClick={(e) => {
            e.stopPropagation()
            const first =
              FEEDBACK_TARGETS.find((t) => !entryFor(pair, t)?.id) ||
              'transition'
            open(pair, first, e.currentTarget)
          }}
          onKeyDown={stop}
          title="Rate the song choice and the transition"
          aria-label="Rate this DJ mix"
          data-testid="dj-feedback-open"
        >
          <RiThumbUpLine size={11} aria-hidden="true" />
          <RiThumbDownLine size={11} aria-hidden="true" />
          <span>{ratedCount > 0 ? `Rated ${ratedCount}/2` : 'Rate'}</span>
        </button>
      ) : (
        <span
          ref={groupRef}
          className={clsx(classes.group, className)}
          data-testid="dj-feedback"
        >
          {FEEDBACK_TARGETS.map((t) => (
            <span key={t} className={classes.pair}>
              <span className={classes.pairLabel}>{SHORT_LABELS[t]}</span>
              <Thumbs
                classes={classes}
                entry={entryFor(pair, t)}
                label={FEEDBACK_LABELS[t]}
                onRate={handleInlineThumb(t)}
              />
            </span>
          ))}
        </span>
      )}
      <Popover
        open={Boolean(anchorEl)}
        anchorEl={anchorEl}
        onClose={close}
        onClick={stop}
        onKeyDown={handleKeyDown}
        anchorOrigin={{ vertical: 'top', horizontal: 'center' }}
        transformOrigin={{ vertical: 'bottom', horizontal: 'center' }}
        PaperProps={{
          className: classes.paper,
          'data-testid': 'dj-feedback-popover',
        }}
      >
        <div className={classes.title}>Rate this mix</div>
        {(fromTitle || toTitle) && (
          <div className={classes.songs} title={`${fromTitle} → ${toTitle}`}>
            {fromTitle} → {toTitle}
          </div>
        )}
        {FEEDBACK_TARGETS.map((t) => (
          <div
            key={t}
            className={clsx(classes.row, t === target && classes.rowSelected)}
            onClick={() => selectRow(t)}
            role="presentation"
          >
            <span>{FEEDBACK_LABELS[t]}</span>
            <span>
              <Thumbs
                classes={classes}
                entry={entryFor(shown, t)}
                label={FEEDBACK_LABELS[t]}
                onRate={handlePopoverThumb(t)}
              />
            </span>
          </div>
        ))}
        {rated && (
          <>
            <div className={classes.question}>
              What made the {FEEDBACK_LABELS[target].toLowerCase()}{' '}
              {current.rating > 0 ? 'good' : 'bad'}? (optional)
            </div>
            <div className={classes.chips}>
              {tagsFor(target, current.rating).map((tag) => (
                <button
                  key={tag}
                  type="button"
                  className={clsx(
                    classes.chip,
                    tags.includes(tag) && classes.chipOn,
                  )}
                  onClick={() => toggleTag(tag)}
                  aria-pressed={tags.includes(tag)}
                >
                  {tag}
                </button>
              ))}
            </div>
            <textarea
              className={classes.comment}
              value={comment}
              maxLength={MAX_COMMENT}
              onChange={(e) => setComment(e.target.value)}
              placeholder="Add a comment…"
              aria-label={`Comment on the ${FEEDBACK_LABELS[target].toLowerCase()}`}
              data-testid="dj-feedback-comment"
              autoFocus
            />
          </>
        )}
        <div className={classes.footer}>
          <span
            className={clsx(
              classes.status,
              (status === 'error' || status === 'download-error') &&
                classes.statusError,
            )}
          >
            {status === 'saving' && 'Saving…'}
            {status === 'error' && "Couldn't save. Try again."}
            {status === 'download-error' && "Couldn't download ratings."}
            {!status && current?.id && 'Thumb saved'}
            {!status && !current?.id && 'Pick a thumb'}
          </span>
          <span>
            <Button size="small" className={classes.btn} onClick={close}>
              Close
            </Button>
            {rated && (
              <Button
                size="small"
                color="primary"
                className={classes.btn}
                onClick={save}
                disabled={status === 'saving' || !current?.id}
                data-testid="dj-feedback-save"
              >
                Save
              </Button>
            )}
          </span>
        </div>
        <button
          type="button"
          className={classes.download}
          onClick={async () => {
            if (!(await downloadFeedback())) setStatus('download-error')
          }}
          data-testid="dj-feedback-download"
        >
          Download all ratings (.jsonl)
        </button>
      </Popover>
    </>
  )
}

export default DjFeedback
