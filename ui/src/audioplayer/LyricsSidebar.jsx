import IconButton from '@material-ui/core/IconButton'
import { alpha, makeStyles, useTheme } from '@material-ui/core/styles'
import clsx from 'clsx'
import React, { useCallback, useEffect, useRef } from 'react'
import { RiCloseLine } from 'react-icons/ri'
import LyricsLayerControls from './LyricsLayerControls'
import LyricsPanel from './LyricsPanel'
import QueuePanel from './QueuePanel'
import {
  LYRICS_SIDEBAR_DEFAULT_WIDTH,
  LYRICS_SIDEBAR_MAX_WIDTH,
  LYRICS_SIDEBAR_MIN_WIDTH,
  LYRICS_SIDEBAR_TRANSITION_MS,
  LYRICS_SIDEBAR_WIDTH_STEP,
  clampSidebarMaxWidth,
  clampSidebarWidth,
} from './lyricsSidebarWidth'
import useEnterExitTransition from './useEnterExitTransition'
import useRestoreFocusOnExit from './useRestoreFocusOnExit'

const useStyles = makeStyles((theme) => {
  const isDark = theme.palette.type === 'dark'
  const isStudioNoir = Boolean(theme.studioNoir)
  return {
    sidebar: {
      position: 'fixed',
      top: 48,
      right: 0,
      bottom: isStudioNoir ? 76 : 80,
      minHeight: 0,
      minWidth: LYRICS_SIDEBAR_MIN_WIDTH,
      maxWidth: LYRICS_SIDEBAR_MAX_WIDTH,
      display: 'flex',
      flexDirection: 'column',
      color: theme.palette.text.primary,
      backgroundColor: isStudioNoir
        ? '#19191b'
        : theme.palette.background.default,
      backgroundImage: 'none',
      borderLeft: isStudioNoir
        ? '1px solid rgba(240, 240, 244, 0.085)'
        : `1px solid ${alpha(theme.palette.divider, 0.1)}`,
      boxShadow: 'none',
      zIndex: theme.zIndex.appBar - 1,
      transition: `transform ${LYRICS_SIDEBAR_TRANSITION_MS}ms cubic-bezier(0.22, 1, 0.36, 1), opacity ${LYRICS_SIDEBAR_TRANSITION_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`,
      willChange: 'transform, opacity',
      '@media (prefers-reduced-motion: reduce)': {
        transition: 'none',
      },
      '@media (hover: hover) and (pointer: fine)': {
        '&:hover $resizer::after': {
          background: alpha(theme.palette.primary.main, 0.32),
        },
      },
    },
    unifiedSidebar: {
      bottom: isStudioNoir ? 76 : 102,
      borderBottomLeftRadius: isStudioNoir ? 0 : 16,
      backgroundColor: isStudioNoir
        ? '#19191b'
        : alpha(theme.palette.background.paper, isDark ? 0.88 : 0.92),
      backdropFilter: isStudioNoir ? 'none' : 'blur(22px) saturate(160%)',
      WebkitBackdropFilter: isStudioNoir ? 'none' : 'blur(22px) saturate(160%)',
      borderLeft: isStudioNoir
        ? '1px solid rgba(240, 240, 244, 0.085)'
        : `1px solid ${alpha(
            isDark ? '#ffffff' : '#000000',
            isDark ? 0.09 : 0.08,
          )}`,
      borderBottom: isStudioNoir
        ? 'none'
        : `1px solid ${alpha(
            isDark ? '#ffffff' : '#000000',
            isDark ? 0.09 : 0.08,
          )}`,
      boxShadow: isStudioNoir
        ? 'none'
        : isDark
          ? '-10px 10px 32px rgba(0, 0, 0, 0.36)'
          : '-8px 8px 28px rgba(0, 0, 0, 0.08)',
      overflow: 'hidden',
    },
    drawerHeader: {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
      padding: isStudioNoir
        ? theme.spacing(0, 1.5, 0, 0)
        : theme.spacing(1.25, 1.5, 1),
      borderBottom: isStudioNoir
        ? '1px solid rgba(240, 240, 244, 0.085)'
        : `1px solid ${alpha(theme.palette.divider, 0.1)}`,
      flexShrink: 0,
    },
    tabGroup: {
      display: 'inline-flex',
      alignItems: 'center',
      flex: isStudioNoir ? 1 : undefined,
      padding: isStudioNoir ? 0 : 3,
      borderRadius: isStudioNoir ? 0 : 10,
      backgroundColor: isStudioNoir
        ? 'transparent'
        : alpha(theme.palette.text.primary, isDark ? 0.08 : 0.06),
      gap: isStudioNoir ? 0 : 2,
    },
    tabButton: {
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      flex: isStudioNoir ? 1 : undefined,
      gap: 6,
      border: 0,
      borderBottom: isStudioNoir ? '2px solid transparent' : 'none',
      background: 'transparent',
      color: isStudioNoir ? '#6a6a73' : theme.palette.text.secondary,
      fontSize: '0.78rem',
      fontWeight: isStudioNoir ? 500 : 600,
      lineHeight: 1.2,
      padding: isStudioNoir ? '13px 12px' : '6px 12px',
      borderRadius: isStudioNoir ? 0 : 8,
      cursor: 'pointer',
      transition:
        'background-color 140ms ease, color 140ms ease, border-color 140ms ease',
      '&:hover:not(:disabled)': {
        color: theme.palette.text.primary,
      },
      '&:disabled': {
        opacity: 0.4,
        cursor: 'default',
      },
      '&:focus-visible': {
        outline: `2px solid ${theme.palette.primary.main}`,
        outlineOffset: -1,
      },
    },
    tabButtonActive: {
      backgroundColor: isStudioNoir
        ? 'transparent'
        : theme.palette.background.default,
      color: theme.palette.text.primary,
      borderBottomColor: isStudioNoir ? theme.palette.primary.main : undefined,
      boxShadow: isStudioNoir
        ? 'none'
        : isDark
          ? '0 2px 6px rgba(0, 0, 0, 0.35)'
          : '0 1px 4px rgba(0, 0, 0, 0.1)',
    },
    tabCount: {
      fontSize: '0.68rem',
      fontWeight: 700,
      fontVariantNumeric: 'tabular-nums',
      padding: '1px 6px',
      borderRadius: 999,
      backgroundColor: alpha(theme.palette.text.primary, isDark ? 0.14 : 0.1),
      color: 'inherit',
    },
    closeButton: {
      width: 30,
      height: 30,
      padding: 0,
      color: theme.palette.text.secondary,
      '&:hover': {
        color: theme.palette.text.primary,
        backgroundColor: alpha(theme.palette.text.primary, 0.08),
      },
    },
    resizer: {
      position: 'absolute',
      top: 0,
      bottom: 0,
      left: -6,
      width: 12,
      padding: 0,
      border: 0,
      background: 'transparent',
      cursor: 'ew-resize',
      zIndex: 3,
      '&::after': {
        content: '""',
        position: 'absolute',
        top: 0,
        bottom: 0,
        left: 5,
        width: 2,
        background: 'transparent',
        transition: 'background 160ms ease',
      },
      '&:focus::after': {
        background: alpha(theme.palette.primary.main, 0.48),
      },
      '@media (hover: hover) and (pointer: fine)': {
        '&:hover::after': {
          background: alpha(theme.palette.primary.main, 0.48),
        },
      },
      '&:focus': {
        outline: 'none',
      },
    },
    panel: {
      flex: 1,
      minHeight: 0,
      position: 'relative',
      display: 'flex',
      flexDirection: 'column',
    },
  }
})

const noop = () => {}

const LyricsSidebar = ({
  visible,
  obscuredByQueue = false,
  width = LYRICS_SIDEBAR_DEFAULT_WIDTH,
  maxWidth = LYRICS_SIDEBAR_MAX_WIDTH,
  onWidthChange = noop,
  trackId,
  mainLyric,
  translationLyric,
  pronunciationLyric,
  showTranslation,
  showPronunciation,
  letterWave = false,
  translationEnabled,
  pronunciationEnabled,
  letterWaveEnabled,
  onToggleTranslation,
  onTogglePronunciation,
  onToggleLetterWave,
  audioInstance,
  loading = false,
  error = null,
  errorMessage = null,
  labels = {},
  returnFocusRef,
  queueProps = null,
}) => {
  const hasUnifiedDrawer = Boolean(queueProps)
  const activeTab = hasUnifiedDrawer
    ? queueProps.activeTab || (queueProps.visible ? 'queue' : 'lyrics')
    : 'lyrics'
  const effectiveReturnFocusRef =
    hasUnifiedDrawer && activeTab === 'queue' && queueProps.returnFocusRef
      ? queueProps.returnFocusRef
      : returnFocusRef
  const resolvedMaxWidth = clampSidebarMaxWidth(maxWidth)
  const resolvedWidth = clampSidebarWidth(width, resolvedMaxWidth)
  const sidebarRef = useRef(null)
  const resizerRef = useRef(null)
  const widthRef = useRef(resolvedWidth)
  const resizeCleanupRef = useRef(null)
  const { rendered, entered } = useEnterExitTransition(
    visible,
    LYRICS_SIDEBAR_TRANSITION_MS,
  )
  const interactive = entered && !obscuredByQueue
  const classes = useStyles()
  const isDark = useTheme().palette.type === 'dark'
  const coverPalette = queueProps?.coverPalette || null
  const drawerAmbientStyle =
    hasUnifiedDrawer && coverPalette
      ? {
          '--nd-player-accent': coverPalette.accent,
          backgroundImage: `radial-gradient(360px 320px at 88% 4%, rgba(${coverPalette.glowRgb}, ${isDark ? 0.16 : 0.1}), rgba(${coverPalette.secondaryRgb}, ${isDark ? 0.08 : 0.05}) 45%, transparent 72%)`,
        }
      : undefined

  useRestoreFocusOnExit({
    surfaceRef: sidebarRef,
    entered: interactive,
    returnFocusRef: effectiveReturnFocusRef,
  })

  useEffect(() => {
    widthRef.current = resolvedWidth
  }, [resolvedWidth])

  useEffect(
    () => () => {
      resizeCleanupRef.current?.()
      resizeCleanupRef.current = null
    },
    [],
  )

  const applyWidth = useCallback(
    (next, { persist = false } = {}) => {
      const nextWidth = clampSidebarWidth(
        typeof next === 'function' ? next(widthRef.current) : next,
        resolvedMaxWidth,
      )
      widthRef.current = nextWidth
      if (sidebarRef.current) {
        sidebarRef.current.style.width = `${nextWidth}px`
      }
      resizerRef.current?.setAttribute('aria-valuenow', String(nextWidth))
      onWidthChange(nextWidth, { persist })
      return nextWidth
    },
    [onWidthChange, resolvedMaxWidth],
  )

  const handleResizePointerDown = useCallback(
    (event) => {
      event.preventDefault()
      resizeCleanupRef.current?.()

      const target = event.currentTarget
      const pointerId = event.pointerId
      const startX = event.clientX
      const startWidth = widthRef.current
      let latestWidth = startWidth
      let cleanedUp = false
      const canCapture =
        pointerId != null && typeof target.setPointerCapture === 'function'
      const listenerTarget = window

      const handlePointerMove = (moveEvent) => {
        latestWidth = applyWidth(startWidth + startX - moveEvent.clientX)
      }

      const cleanupResize = ({ persist = false } = {}) => {
        if (cleanedUp) return
        cleanedUp = true
        listenerTarget.removeEventListener('pointermove', handlePointerMove)
        listenerTarget.removeEventListener('pointerup', handlePointerUp)
        listenerTarget.removeEventListener('pointercancel', handlePointerCancel)
        target.removeEventListener('lostpointercapture', handlePointerCancel)
        if (
          canCapture &&
          typeof target.releasePointerCapture === 'function' &&
          (!target.hasPointerCapture || target.hasPointerCapture(pointerId))
        ) {
          try {
            target.releasePointerCapture(pointerId)
          } catch {
            // Ignore stale pointer capture state.
          }
        }
        if (persist) onWidthChange(latestWidth, { persist: true })
        if (resizeCleanupRef.current === cleanupResize) {
          resizeCleanupRef.current = null
        }
      }

      const handlePointerUp = () => cleanupResize({ persist: true })
      const handlePointerCancel = () => cleanupResize()

      resizeCleanupRef.current = cleanupResize
      listenerTarget.addEventListener('pointermove', handlePointerMove)
      listenerTarget.addEventListener('pointerup', handlePointerUp)
      listenerTarget.addEventListener('pointercancel', handlePointerCancel)
      target.addEventListener('lostpointercapture', handlePointerCancel)
      if (canCapture) {
        try {
          target.setPointerCapture(pointerId)
        } catch {
          // Window-level listeners keep resize working when capture is unavailable.
        }
      }
    },
    [applyWidth, onWidthChange],
  )

  const handleResizeKeyDown = useCallback(
    (event) => {
      if (event.key === 'ArrowLeft') {
        event.preventDefault()
        applyWidth((current) => current + LYRICS_SIDEBAR_WIDTH_STEP, {
          persist: true,
        })
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        applyWidth((current) => current - LYRICS_SIDEBAR_WIDTH_STEP, {
          persist: true,
        })
      } else if (event.key === 'Home') {
        event.preventDefault()
        applyWidth(LYRICS_SIDEBAR_MIN_WIDTH, { persist: true })
      } else if (event.key === 'End') {
        event.preventDefault()
        applyWidth(resolvedMaxWidth, { persist: true })
      }
    },
    [applyWidth, resolvedMaxWidth],
  )

  if (!rendered) return null

  return (
    <aside
      className={clsx(
        classes.sidebar,
        hasUnifiedDrawer && classes.unifiedSidebar,
      )}
      data-testid="lyrics-sidebar"
      data-active-tab={activeTab}
      ref={sidebarRef}
      style={{
        width: resolvedWidth,
        transform: entered ? 'translateX(0)' : 'translateX(100%)',
        opacity: entered ? 1 : 0,
        pointerEvents: interactive ? 'auto' : 'none',
        ...drawerAmbientStyle,
      }}
      aria-label={
        activeTab === 'queue'
          ? queueProps?.labels?.title || 'Play Queue'
          : labels.title || 'Lyrics'
      }
      aria-hidden={!interactive}
      inert={interactive ? undefined : ''}
    >
      <div
        tabIndex={0}
        ref={resizerRef}
        className={classes.resizer}
        data-testid="lyrics-sidebar-resizer"
        aria-label={labels.resize || 'Resize lyrics sidebar'}
        aria-orientation="vertical"
        aria-valuemin={LYRICS_SIDEBAR_MIN_WIDTH}
        aria-valuemax={resolvedMaxWidth}
        aria-valuenow={resolvedWidth}
        role="separator"
        onPointerDown={handleResizePointerDown}
        onKeyDown={handleResizeKeyDown}
      />
      {hasUnifiedDrawer && (
        <div
          className={classes.drawerHeader}
          data-testid="player-drawer-header"
        >
          <div className={classes.tabGroup} role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'queue'}
              data-testid="drawer-tab-queue"
              className={clsx(
                classes.tabButton,
                activeTab === 'queue' && classes.tabButtonActive,
              )}
              onClick={() => queueProps.onSelectTab?.('queue')}
            >
              <span>{queueProps.labels?.title || 'Queue'}</span>
              {Array.isArray(queueProps.queue) &&
                queueProps.queue.length > 0 && (
                  <span className={classes.tabCount}>
                    {queueProps.queue.length}
                  </span>
                )}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'lyrics'}
              disabled={queueProps.lyricsDisabled}
              data-testid="drawer-tab-lyrics"
              className={clsx(
                classes.tabButton,
                activeTab === 'lyrics' && classes.tabButtonActive,
              )}
              onClick={() => queueProps.onSelectTab?.('lyrics')}
            >
              <span>{labels.title || 'Lyrics'}</span>
            </button>
          </div>
          {queueProps.onCloseDrawer && (
            <IconButton
              size="small"
              className={classes.closeButton}
              onClick={queueProps.onCloseDrawer}
              aria-label={queueProps.labels?.close || 'Close'}
              data-testid="drawer-close-button"
            >
              <RiCloseLine size={18} />
            </IconButton>
          )}
        </div>
      )}
      <div className={classes.panel}>
        {hasUnifiedDrawer && activeTab === 'queue' ? (
          <QueuePanel
            queue={queueProps.queue}
            activeIndex={queueProps.activeIndex}
            isPlaying={queueProps.isPlaying}
            isRadio={queueProps.isRadio}
            onPlayTrackAt={queueProps.onPlayTrackAt}
            onTogglePlay={queueProps.onTogglePlay}
            onRemoveTrack={queueProps.onRemoveTrack}
            onReorderQueue={queueProps.onReorderQueue}
            onSaveQueue={queueProps.onSaveQueue}
            onClearQueue={queueProps.onClearQueue}
            djStatus={queueProps.djStatus}
            labels={queueProps.labels}
          />
        ) : (
          <>
            <LyricsLayerControls
              showPronunciation={showPronunciation}
              showTranslation={showTranslation}
              letterWave={letterWave}
              pronunciationEnabled={pronunciationEnabled}
              translationEnabled={translationEnabled}
              letterWaveEnabled={letterWaveEnabled}
              onTogglePronunciation={onTogglePronunciation}
              onToggleTranslation={onToggleTranslation}
              onToggleLetterWave={onToggleLetterWave}
              labels={labels}
              testId="lyrics-sidebar-floating-controls"
            />
            <LyricsPanel
              visible={visible && activeTab === 'lyrics'}
              obscured={obscuredByQueue}
              trackId={trackId}
              mainLyric={mainLyric}
              translationLyric={translationLyric}
              pronunciationLyric={pronunciationLyric}
              showTranslation={showTranslation}
              showPronunciation={showPronunciation}
              letterWave={letterWave}
              audioInstance={audioInstance}
              loading={loading}
              error={error}
              errorMessage={errorMessage}
              labels={labels}
            />
          </>
        )}
      </div>
    </aside>
  )
}

export default LyricsSidebar
