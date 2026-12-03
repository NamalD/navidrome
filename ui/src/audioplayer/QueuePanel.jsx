import React, { useCallback, useEffect, useRef, useState } from 'react'
import IconButton from '@material-ui/core/IconButton'
import Tooltip from '@material-ui/core/Tooltip'
import { alpha, makeStyles } from '@material-ui/core/styles'
import clsx from 'clsx'
import {
  RiCloseLine,
  RiDeleteBin6Line,
  RiDiscLine,
  RiDraggable,
  RiMusic2Line,
  RiPlayFill,
  RiSaveLine,
} from 'react-icons/ri'
import { formatDuration } from '../utils'
import { SongUnanalysedBadge } from '../common/DjAnalysisBadge'
import { SongContextMenu } from '../common/SongContextMenu'
import { usePositionContextMenu } from '../common/SongRowMenuContext'
import { formatTransitionSummary } from './djTransitionUtils'
import DjExplanation from './DjExplanation'
import DjFeedback from './DjFeedback'
import DjMoodEditor from './DjMoodEditor'
import EqualizerBars from './EqualizerBars'

const useStyles = makeStyles(
  (theme) => {
    const isDark = theme.palette.type === 'dark'
    return {
      root: {
        height: '100%',
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        color: theme.palette.text.primary,
      },
      header: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: theme.spacing(1.25, 2, 1),
        borderBottom: `1px solid ${alpha(theme.palette.divider, 0.08)}`,
        flexShrink: 0,
      },
      countText: {
        fontSize: '0.75rem',
        fontWeight: 600,
        letterSpacing: '0.03em',
        textTransform: 'uppercase',
        color: theme.palette.text.secondary,
        fontVariantNumeric: 'tabular-nums',
      },
      headerActions: {
        display: 'flex',
        alignItems: 'center',
        gap: 4,
      },
      headerButton: {
        width: 30,
        height: 30,
        padding: 0,
        color: theme.palette.text.secondary,
        '&:hover': {
          color: theme.palette.text.primary,
          backgroundColor: alpha(theme.palette.text.primary, 0.08),
        },
      },
      list: {
        flex: 1,
        minHeight: 0,
        overflowY: 'auto',
        overflowX: 'hidden',
        padding: theme.spacing(1, 1.25, 2),
        margin: 0,
        listStyle: 'none',
        overscrollBehavior: 'contain',
        scrollbarWidth: 'thin',
        '&::-webkit-scrollbar': {
          width: 6,
        },
        '&::-webkit-scrollbar-thumb': {
          backgroundColor: alpha(theme.palette.text.primary, 0.16),
          borderRadius: 999,
        },
        '&::-webkit-scrollbar-track': {
          backgroundColor: 'transparent',
        },
      },
      sectionLabel: {
        fontSize: '0.68rem',
        fontWeight: 700,
        letterSpacing: '0.08em',
        textTransform: 'uppercase',
        color: theme.palette.text.secondary,
        padding: theme.spacing(1.5, 1, 0.75),
        opacity: 0.8,
      },
      row: {
        position: 'relative',
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        padding: '7px 8px',
        borderRadius: 10,
        cursor: 'pointer',
        transition: 'background-color 140ms ease, opacity 140ms ease',
        '&:hover': {
          backgroundColor: alpha(
            theme.palette.text.primary,
            isDark ? 0.07 : 0.055,
          ),
        },
        '&:hover $removeBtn, &:focus-within $removeBtn': {
          opacity: 1,
        },
        '&:hover $dragHandle': {
          opacity: 0.7,
        },
        '&:hover $playOverlay': {
          opacity: 1,
        },
        '&:focus-visible': {
          outline: `2px solid ${theme.palette.primary.main}`,
          outlineOffset: -2,
        },
      },
      rowActive: {
        backgroundColor: alpha(
          theme.palette.primary.main,
          isDark ? 0.14 : 0.11,
        ),
        boxShadow: `inset 0 0 0 1px ${alpha(theme.palette.primary.main, 0.24)}`,
        '&:hover': {
          backgroundColor: alpha(
            theme.palette.primary.main,
            isDark ? 0.18 : 0.15,
          ),
        },
      },
      rowPast: {
        opacity: 0.62,
        '&:hover': {
          opacity: 1,
        },
      },
      rowDragging: {
        opacity: 0.4,
      },
      dropBefore: {
        '&::before': {
          content: '""',
          position: 'absolute',
          top: -1,
          left: 10,
          right: 10,
          height: 2,
          borderRadius: 2,
          backgroundColor: theme.palette.primary.main,
        },
      },
      dropAfter: {
        '&::after': {
          content: '""',
          position: 'absolute',
          bottom: -1,
          left: 10,
          right: 10,
          height: 2,
          borderRadius: 2,
          backgroundColor: theme.palette.primary.main,
        },
      },
      dragHandle: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        color: theme.palette.text.secondary,
        opacity: 0.25,
        cursor: 'grab',
        flexShrink: 0,
        marginLeft: -2,
        transition: 'opacity 140ms ease',
        '&:active': {
          cursor: 'grabbing',
        },
      },
      coverWrap: {
        position: 'relative',
        width: 40,
        height: 40,
        borderRadius: 7,
        overflow: 'hidden',
        flexShrink: 0,
        backgroundColor: alpha(theme.palette.text.primary, 0.08),
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        boxShadow: isDark
          ? '0 2px 6px rgba(0, 0, 0, 0.35)'
          : '0 2px 6px rgba(0, 0, 0, 0.12)',
      },
      coverImg: {
        width: '100%',
        height: '100%',
        objectFit: 'cover',
        display: 'block',
      },
      coverFallback: {
        color: theme.palette.text.secondary,
        opacity: 0.6,
      },
      activeOverlay: {
        position: 'absolute',
        inset: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: 'rgba(0, 0, 0, 0.5)',
        color: '#fff',
      },
      playOverlay: {
        position: 'absolute',
        inset: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: 'rgba(0, 0, 0, 0.45)',
        color: '#fff',
        opacity: 0,
        transition: 'opacity 140ms ease',
      },
      feedbackBtn: {
        alignSelf: 'flex-start',
      },
      meta: {
        flex: 1,
        minWidth: 0,
        display: 'flex',
        flexDirection: 'column',
        gap: 2,
      },
      title: {
        fontSize: '0.84rem',
        fontWeight: 600,
        lineHeight: 1.25,
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        color: theme.palette.text.primary,
      },
      titleActive: {
        color: theme.palette.primary.main,
      },
      artist: {
        fontSize: '0.74rem',
        lineHeight: 1.25,
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        color: theme.palette.text.secondary,
      },
      djBadge: {
        display: 'inline-flex',
        alignItems: 'center',
        alignSelf: 'flex-start',
        marginTop: 2,
        padding: '1px 6px',
        borderRadius: 999,
        fontSize: '0.64rem',
        fontWeight: 600,
        letterSpacing: '0.02em',
        color: `var(--nd-player-accent, ${theme.palette.primary.main})`,
        backgroundColor: alpha(
          theme.palette.primary.main,
          isDark ? 0.16 : 0.12,
        ),
      },
      unanalysedBadge: {
        alignSelf: 'flex-start',
        marginTop: 2,
      },
      duration: {
        fontSize: '0.72rem',
        fontVariantNumeric: 'tabular-nums',
        color: theme.palette.text.secondary,
        flexShrink: 0,
        paddingLeft: 4,
      },
      removeBtn: {
        width: 26,
        height: 26,
        padding: 0,
        flexShrink: 0,
        color: theme.palette.text.secondary,
        opacity: 0,
        transition: 'opacity 140ms ease, color 140ms ease',
        '&:hover': {
          color: theme.palette.error.main,
          backgroundColor: alpha(theme.palette.error.main, 0.1),
        },
        '@media (hover: none)': {
          opacity: 0.8,
        },
      },
      empty: {
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        padding: theme.spacing(4),
        color: theme.palette.text.secondary,
        textAlign: 'center',
        fontSize: '0.875rem',
      },
    }
  },
  { name: 'NDQueuePanel' },
)

const QueuePanel = ({
  queue = [],
  activeIndex = -1,
  isPlaying = false,
  isRadio = false,
  onPlayTrackAt,
  onTogglePlay,
  onRemoveTrack,
  onReorderQueue,
  onSaveQueue,
  onClearQueue,
  onNavigate,
  djStatus = null,
  labels = {},
}) => {
  const classes = useStyles()
  const activeRowRef = useRef(null)
  const [dragIndex, setDragIndex] = useState(null)
  const [dropTarget, setDropTarget] = useState(null)
  const { menuState, openContextMenu, closeContextMenu } =
    usePositionContextMenu()

  useEffect(() => {
    const el = activeRowRef.current
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    }
  }, [activeIndex])

  const handleDragStart = useCallback((event, index) => {
    setDragIndex(index)
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', String(index))
  }, [])

  const handleDragOver = useCallback(
    (event, index) => {
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
      if (dragIndex === null || dragIndex === index) {
        setDropTarget(null)
        return
      }
      const rect = event.currentTarget.getBoundingClientRect()
      const position =
        event.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
      setDropTarget({ index, position })
    },
    [dragIndex],
  )

  const handleDrop = useCallback(
    (event, index) => {
      event.preventDefault()
      if (dragIndex === null) return
      let targetIndex = index
      if (dropTarget?.position === 'after' && dragIndex > index) {
        targetIndex = index + 1
      } else if (dropTarget?.position === 'before' && dragIndex < index) {
        targetIndex = index - 1
      }
      if (targetIndex !== dragIndex) {
        onReorderQueue?.(dragIndex, targetIndex)
      }
      setDragIndex(null)
      setDropTarget(null)
    },
    [dragIndex, dropTarget, onReorderQueue],
  )

  const handleDragEnd = useCallback(() => {
    setDragIndex(null)
    setDropTarget(null)
  }, [])

  const handleRowActivate = useCallback(
    (index) => {
      if (index === activeIndex) {
        onTogglePlay?.()
      } else {
        onPlayTrackAt?.(index)
      }
    },
    [activeIndex, onPlayTrackAt, onTogglePlay],
  )

  return (
    <div className={classes.root} data-testid="queue-panel">
      <div className={classes.header}>
        <span className={classes.countText} data-testid="queue-count">
          {queue.length} {queue.length === 1 ? 'track' : 'tracks'}
        </span>
        <div className={classes.headerActions}>
          {djStatus?.smartOrderQueue && (
            <Tooltip title={labels.smartDjOrder || 'Smart DJ order'}>
              <span>
                <IconButton
                  size="small"
                  className={classes.headerButton}
                  onClick={djStatus.smartOrderQueue}
                  disabled={
                    isRadio ||
                    queue.length - Math.max(0, activeIndex) < 3 ||
                    Boolean(djStatus.sequencing)
                  }
                  aria-label={labels.smartDjOrder || 'Smart DJ order'}
                  data-testid="queue-smart-dj-order-button"
                >
                  <RiDiscLine size={16} />
                </IconButton>
              </span>
            </Tooltip>
          )}
          {onSaveQueue && (
            <Tooltip title={labels.saveQueue || 'Save queue'}>
              <span>
                <IconButton
                  size="small"
                  className={classes.headerButton}
                  onClick={onSaveQueue}
                  disabled={isRadio || queue.length === 0}
                  aria-label={labels.saveQueue || 'Save queue'}
                  data-testid="queue-save-button"
                >
                  <RiSaveLine size={16} />
                </IconButton>
              </span>
            </Tooltip>
          )}
          {onClearQueue && (
            <Tooltip title={labels.clearQueue || 'Clear queue'}>
              <span>
                <IconButton
                  size="small"
                  className={classes.headerButton}
                  onClick={onClearQueue}
                  disabled={queue.length === 0}
                  aria-label={labels.clearQueue || 'Clear queue'}
                  data-testid="queue-clear-button"
                >
                  <RiDeleteBin6Line size={16} />
                </IconButton>
              </span>
            </Tooltip>
          )}
        </div>
      </div>

      {queue.length === 0 ? (
        <div className={classes.empty}>
          <RiMusic2Line size={28} />
          <span>{labels.empty || 'No music'}</span>
        </div>
      ) : (
        <ul
          className={classes.list}
          role="list"
          aria-label={labels.title || 'Play Queue'}
        >
          {queue.map((item, index) => {
            const isActive = index === activeIndex
            const isPast = activeIndex >= 0 && index < activeIndex
            const showUpNextLabel =
              activeIndex >= 0 && index === activeIndex + 1
            const prevItem = index > 0 ? queue[index - 1] : null
            const plannedTransition =
              djStatus?.active && activeIndex >= 0 && index > activeIndex
                ? (djStatus.planForPair?.(prevItem?.trackId, item.trackId)
                    ?.transition ??
                  (showUpNextLabel && djStatus?.nextItem?.uuid === item.uuid
                    ? djStatus.transition
                    : null))
                : null
            const djTransitionBadge = plannedTransition
              ? formatTransitionSummary(plannedTransition)
              : null
            const title = item.song?.title || item.name || ''
            const artist = item.song?.artist || item.singer || ''
            const dur = item.duration ?? item.song?.duration
            const isDropBefore =
              dropTarget?.index === index && dropTarget.position === 'before'
            const isDropAfter =
              dropTarget?.index === index && dropTarget.position === 'after'

            return (
              <React.Fragment key={item.uuid || `${item.trackId}-${index}`}>
                {isActive && (
                  <li className={classes.sectionLabel} aria-hidden="true">
                    Now Playing
                  </li>
                )}
                {showUpNextLabel && (
                  <li className={classes.sectionLabel} aria-hidden="true">
                    Up Next
                  </li>
                )}
                <li
                  ref={isActive ? activeRowRef : null}
                  draggable
                  onDragStart={(e) => handleDragStart(e, index)}
                  onDragOver={(e) => handleDragOver(e, index)}
                  onDrop={(e) => handleDrop(e, index)}
                  onDragEnd={handleDragEnd}
                  onClick={() => handleRowActivate(index)}
                  onContextMenu={(e) => {
                    if (!item.isRadio && (item.song || item.trackId)) {
                      openContextMenu(e, {
                        id: item.trackId,
                        title,
                        artist,
                        duration: dur,
                        ...item.song,
                      })
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      handleRowActivate(index)
                    }
                  }}
                  tabIndex={0}
                  data-testid={`queue-item-${index}`}
                  data-active={isActive ? 'true' : 'false'}
                  className={clsx(
                    classes.row,
                    isActive && classes.rowActive,
                    isPast && classes.rowPast,
                    dragIndex === index && classes.rowDragging,
                    isDropBefore && classes.dropBefore,
                    isDropAfter && classes.dropAfter,
                  )}
                >
                  <span className={classes.dragHandle} aria-hidden="true">
                    <RiDraggable size={14} />
                  </span>
                  <div className={classes.coverWrap}>
                    {item.cover ? (
                      <img
                        src={item.cover}
                        alt=""
                        className={classes.coverImg}
                        loading="lazy"
                      />
                    ) : (
                      <RiMusic2Line
                        size={18}
                        className={classes.coverFallback}
                      />
                    )}
                    {isActive ? (
                      <div className={classes.activeOverlay}>
                        <EqualizerBars playing={isPlaying} />
                      </div>
                    ) : (
                      <div className={classes.playOverlay} aria-hidden="true">
                        <RiPlayFill size={16} />
                      </div>
                    )}
                  </div>
                  <div className={classes.meta}>
                    <span
                      className={clsx(
                        classes.title,
                        isActive && classes.titleActive,
                      )}
                      title={title}
                    >
                      {title}
                    </span>
                    {artist && (
                      <span className={classes.artist} title={artist}>
                        {artist}
                      </span>
                    )}
                    {!item.isRadio && (
                      <SongUnanalysedBadge
                        record={item.song}
                        className={classes.unanalysedBadge}
                      />
                    )}
                    {djTransitionBadge && (
                      <span
                        className={classes.djBadge}
                        data-testid="queue-dj-transition-badge"
                      >
                        DJ · {djTransitionBadge}
                      </span>
                    )}
                    {djStatus?.active &&
                      djStatus?.debugMode &&
                      prevItem?.trackId &&
                      item.trackId &&
                      djStatus.planForPair?.(
                        prevItem.trackId,
                        item.trackId,
                      ) && (
                        <DjExplanation
                          plan={djStatus.planForPair(
                            prevItem.trackId,
                            item.trackId,
                          )}
                          fromTitle={
                            prevItem.song?.title || prevItem.name || ''
                          }
                          toTitle={title}
                        />
                      )}
                    {djStatus?.active &&
                      djStatus?.rateMix &&
                      activeIndex >= 0 &&
                      index > 0 &&
                      index <= activeIndex &&
                      prevItem?.trackId &&
                      !prevItem.isRadio &&
                      item.trackId &&
                      !item.isRadio && (
                        <DjFeedback
                          variant="compact"
                          className={classes.feedbackBtn}
                          pair={{
                            fromId: prevItem.trackId,
                            toId: item.trackId,
                            during: 'after',
                          }}
                          feedbackFor={djStatus.feedbackFor}
                          rateMix={djStatus.rateMix}
                          commentMix={djStatus.commentMix}
                          fromTitle={
                            prevItem.song?.title || prevItem.name || ''
                          }
                          toTitle={title}
                        />
                      )}
                    {djStatus?.active &&
                      item.trackId &&
                      djStatus?.moodForTrack && (
                        <DjMoodEditor
                          trackId={item.trackId}
                          moodInfo={djStatus.moodForTrack(item.trackId)}
                          onUpdateMood={djStatus.updateTrackMood}
                          maxVisible={2}
                        />
                      )}
                  </div>
                  {!item.isRadio && Number.isFinite(dur) && dur > 0 && (
                    <span className={classes.duration}>
                      {formatDuration(dur)}
                    </span>
                  )}
                  <IconButton
                    size="small"
                    className={classes.removeBtn}
                    onClick={(e) => {
                      e.stopPropagation()
                      onRemoveTrack?.(item.uuid)
                    }}
                    aria-label={
                      labels.deleteTrack
                        ? labels.deleteTrack(title)
                        : `Remove ${title}`
                    }
                    data-testid={`queue-remove-${index}`}
                  >
                    <RiCloseLine size={15} />
                  </IconButton>
                </li>
              </React.Fragment>
            )
          })}
        </ul>
      )}
      {menuState && (
        <SongContextMenu
          headless
          record={menuState.record}
          anchorPosition={menuState.anchorPosition}
          onClose={closeContextMenu}
          onAction={(key) => {
            if (key === 'showInPlaylist') {
              onNavigate?.()
            }
          }}
        />
      )}
    </div>
  )
}

export default QueuePanel
