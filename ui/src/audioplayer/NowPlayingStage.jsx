import React, { useCallback, useEffect, useState } from 'react'
import { useDispatch, useSelector } from 'react-redux'
import { useGetOne, useTranslate } from 'react-admin'
import CircularProgress from '@material-ui/core/CircularProgress'
import IconButton from '@material-ui/core/IconButton'
import Tooltip from '@material-ui/core/Tooltip'
import { alpha, makeStyles, useTheme } from '@material-ui/core/styles'
import clsx from 'clsx'
import {
  RiCloseLine,
  RiDiscLine,
  RiFullscreenExitLine,
  RiFullscreenLine,
  RiInfinityLine,
  RiMusic2Line,
  RiPauseFill,
  RiPlayFill,
  RiRadio2Line,
  RiRepeat2Line,
  RiRepeatOneLine,
  RiShuffleLine,
  RiSkipBackFill,
  RiSkipForwardFill,
} from 'react-icons/ri'
import { LoveButton, QualityInfo, useToggleLove } from '../common'
import { SongContextMenu } from '../common/SongContextMenu'
import { usePositionContextMenu } from '../common/SongRowMenuContext'
import { setDjMode, setEndlessPlay, setPlayMode, setShuffle } from '../actions'
import subsonic from '../subsonic'
import { decisionService } from '../transcode'
import DjTransitionHud from './DjTransitionHud'
import LyricsLayerControls from './LyricsLayerControls'
import LyricsPanel from './LyricsPanel'
import QueuePanel from './QueuePanel'
import ScrubberBar from './ScrubberBar'
import VolumeControl from './VolumeControl'
import { isDjSupported } from './dj'

const REPEAT_MODES = ['order', 'orderLoop', 'singleLoop']

const useStyles = makeStyles(
  (theme) => {
    const isDark = theme.palette.type === 'dark'
    const isStudioNoir = Boolean(theme.studioNoir)
    return {
      overlay: {
        position: 'fixed',
        inset: 0,
        zIndex: theme.zIndex.drawer + 20,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        backgroundColor: isStudioNoir
          ? '#19191b'
          : isDark
            ? '#0c0e14'
            : '#f4f6fa',
        color: theme.palette.text.primary,
        animation: isStudioNoir
          ? 'none'
          : '$stageEnter 260ms cubic-bezier(0.22, 1, 0.36, 1) both',
        '@media (prefers-reduced-motion: reduce)': {
          animation: 'none',
        },
      },
      '@keyframes stageEnter': {
        from: {
          opacity: 0,
          transform: 'scale(0.985)',
        },
        to: {
          opacity: 1,
          transform: 'scale(1)',
        },
      },
      backdrop: {
        position: 'absolute',
        inset: -80,
        pointerEvents: 'none',
        overflow: 'hidden',
        zIndex: 0,
      },
      meshLayerA: {
        position: 'absolute',
        top: '-10%',
        left: '-10%',
        width: '78%',
        height: '78%',
        backgroundSize: 'cover',
        backgroundPosition: 'center',
        filter: 'blur(90px) saturate(185%)',
        opacity: isDark ? 0.48 : 0.32,
        transform: 'scale(1.15)',
        animation: '$driftA 30s ease-in-out infinite alternate',
        '@media (prefers-reduced-motion: reduce)': {
          animation: 'none',
        },
      },
      meshLayerB: {
        position: 'absolute',
        right: '-12%',
        bottom: '-12%',
        width: '72%',
        height: '72%',
        backgroundSize: 'cover',
        backgroundPosition: 'center',
        filter: 'blur(100px) saturate(170%)',
        opacity: isDark ? 0.38 : 0.24,
        transform: 'scale(1.2)',
        animation: '$driftB 36s ease-in-out infinite alternate',
        '@media (prefers-reduced-motion: reduce)': {
          animation: 'none',
        },
      },
      '@keyframes driftA': {
        from: {
          transform: 'translate3d(-3%, -2%, 0) scale(1.14) rotate(0deg)',
        },
        to: { transform: 'translate3d(4%, 3%, 0) scale(1.22) rotate(6deg)' },
      },
      '@keyframes driftB': {
        from: { transform: 'translate3d(3%, 2%, 0) scale(1.18) rotate(0deg)' },
        to: { transform: 'translate3d(-4%, -3%, 0) scale(1.25) rotate(-6deg)' },
      },
      scrim: {
        position: 'absolute',
        inset: 0,
        backgroundColor: isDark
          ? 'rgba(10, 12, 18, 0.58)'
          : 'rgba(246, 248, 252, 0.72)',
        backdropFilter: 'blur(24px)',
        WebkitBackdropFilter: 'blur(24px)',
      },
      chrome: {
        position: 'relative',
        zIndex: 2,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: isStudioNoir ? '20px 48px 8px' : '18px 28px 8px',
        flexShrink: 0,
        opacity: isStudioNoir ? 0.45 : 1,
        transition: isStudioNoir ? 'opacity 200ms ease' : undefined,
        '&:hover, &:focus-within': isStudioNoir ? { opacity: 1 } : undefined,
      },
      contextPill: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 8,
        padding: isStudioNoir ? '4px 0' : '6px 14px',
        borderRadius: isStudioNoir ? 0 : 999,
        fontSize: '0.78rem',
        fontWeight: isStudioNoir ? 500 : 600,
        letterSpacing: '0.02em',
        color: isStudioNoir ? '#8e8e98' : theme.palette.text.secondary,
        backgroundColor: isStudioNoir
          ? 'transparent'
          : alpha(theme.palette.background.paper, isDark ? 0.42 : 0.6),
        backdropFilter: isStudioNoir ? 'none' : 'blur(14px)',
        WebkitBackdropFilter: isStudioNoir ? 'none' : 'blur(14px)',
        border: isStudioNoir
          ? 'none'
          : `1px solid ${alpha(
              isDark ? '#ffffff' : '#000000',
              isDark ? 0.1 : 0.08,
            )}`,
        maxWidth: '40vw',
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
      },
      topRight: {
        display: 'flex',
        alignItems: 'center',
        gap: 10,
      },
      modeTabs: {
        display: 'inline-flex',
        alignItems: 'center',
        padding: isStudioNoir ? 2 : 3,
        borderRadius: isStudioNoir ? 4 : 999,
        backgroundColor: isStudioNoir
          ? '#131315'
          : alpha(theme.palette.background.paper, isDark ? 0.48 : 0.65),
        backdropFilter: isStudioNoir ? 'none' : 'blur(16px)',
        WebkitBackdropFilter: isStudioNoir ? 'none' : 'blur(16px)',
        border: isStudioNoir
          ? '1px solid rgba(240, 240, 244, 0.085)'
          : `1px solid ${alpha(
              isDark ? '#ffffff' : '#000000',
              isDark ? 0.1 : 0.08,
            )}`,
        gap: 2,
      },
      modeTabBtn: {
        border: 0,
        background: 'transparent',
        color: isStudioNoir ? '#6a6a73' : theme.palette.text.secondary,
        fontSize: '0.76rem',
        fontWeight: isStudioNoir ? 500 : 600,
        padding: isStudioNoir ? '5px 12px' : '6px 14px',
        borderRadius: isStudioNoir ? 2 : 999,
        cursor: 'pointer',
        transition: 'background-color 150ms ease, color 150ms ease',
        '&:hover:not(:disabled)': {
          color: theme.palette.text.primary,
        },
        '&:disabled': {
          opacity: 0.35,
          cursor: 'default',
        },
      },
      modeTabBtnActive: {
        backgroundColor: isStudioNoir
          ? '#212124'
          : alpha(theme.palette.text.primary, isDark ? 0.16 : 0.1),
        color: theme.palette.text.primary,
      },
      topIconBtn: {
        width: 34,
        height: 34,
        borderRadius: isStudioNoir ? 4 : undefined,
        color: theme.palette.text.secondary,
        backgroundColor: isStudioNoir
          ? 'transparent'
          : alpha(theme.palette.background.paper, isDark ? 0.42 : 0.6),
        backdropFilter: isStudioNoir ? 'none' : 'blur(14px)',
        WebkitBackdropFilter: isStudioNoir ? 'none' : 'blur(14px)',
        border: isStudioNoir
          ? '1px solid rgba(240, 240, 244, 0.085)'
          : `1px solid ${alpha(
              isDark ? '#ffffff' : '#000000',
              isDark ? 0.1 : 0.08,
            )}`,
        '&:hover': {
          color: theme.palette.text.primary,
          backgroundColor: isStudioNoir
            ? '#212124'
            : alpha(theme.palette.background.paper, isDark ? 0.68 : 0.85),
        },
      },
      body: {
        position: 'relative',
        zIndex: 2,
        flex: 1,
        minHeight: 0,
        display: 'grid',
        gridTemplateColumns: isStudioNoir
          ? 'minmax(320px, 420px) minmax(360px, 1fr)'
          : 'minmax(340px, 44%) minmax(360px, 56%)',
        alignItems: 'center',
        gap: isStudioNoir ? 64 : 40,
        padding: isStudioNoir ? '16px 48px 40px' : '16px 56px 36px',
        maxWidth: isStudioNoir ? 1360 : 1520,
        width: '100%',
        margin: '0 auto',
      },
      bodyCentered: {
        gridTemplateColumns: 'minmax(320px, 520px)',
        justifyContent: 'center',
      },
      leftStage: {
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 20,
        minWidth: 0,
        width: '100%',
      },
      artworkFrame: {
        width: isStudioNoir ? 'min(40vh, 360px)' : 'min(42vh, 400px)',
        maxWidth: '100%',
        aspectRatio: '1 / 1',
        borderRadius: isStudioNoir ? 4 : 22,
        overflow: 'hidden',
        backgroundColor: isStudioNoir
          ? '#131315'
          : alpha(theme.palette.text.primary, 0.08),
        boxShadow: isStudioNoir
          ? 'none'
          : isDark
            ? '0 28px 72px rgba(0, 0, 0, 0.6)'
            : '0 22px 54px rgba(0, 0, 0, 0.22)',
        transform: 'scale(1)',
        transition:
          'transform 420ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 450ms ease',
        border: isStudioNoir ? '1px solid rgba(240, 240, 244, 0.085)' : 0,
        padding: 0,
        cursor: 'pointer',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        '@media (prefers-reduced-motion: reduce)': {
          transition: 'none',
        },
      },
      artworkPaused: {
        transform: isStudioNoir ? 'scale(0.98)' : 'scale(0.94)',
      },
      artworkImg: {
        width: '100%',
        height: '100%',
        objectFit: 'cover',
        display: 'block',
      },
      trackBlock: {
        width: '100%',
        maxWidth: 440,
        display: 'flex',
        flexDirection: 'column',
        gap: 14,
      },
      metaHeader: {
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'space-between',
        gap: 12,
      },
      titleGroup: {
        minWidth: 0,
        flex: 1,
      },
      title: {
        margin: 0,
        fontSize: '1.55rem',
        fontWeight: 700,
        letterSpacing: '-0.025em',
        lineHeight: 1.2,
        color: theme.palette.text.primary,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        display: '-webkit-box',
        WebkitLineClamp: 2,
        WebkitBoxOrient: 'vertical',
      },
      subtitle: {
        marginTop: 5,
        fontSize: '0.96rem',
        fontWeight: 500,
        color: theme.palette.text.secondary,
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
      },
      qualityRow: {
        marginTop: 8,
        display: 'flex',
        alignItems: 'center',
        gap: 8,
      },
      qualityChip: {
        height: 20,
        fontSize: '0.66rem',
        fontWeight: 600,
        transform: 'none',
        borderColor: alpha(theme.palette.text.secondary, 0.32),
        color: theme.palette.text.secondary,
      },
      transportRow: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 16,
      },
      playCircle: {
        width: isStudioNoir ? 48 : 54,
        height: isStudioNoir ? 48 : 54,
        padding: 0,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        lineHeight: 0,
        borderRadius: '50%',
        backgroundColor: isStudioNoir
          ? '#212124'
          : `var(--nd-player-accent, ${theme.palette.primary.main})`,
        color: isStudioNoir
          ? '#eaeaed'
          : `var(--nd-player-accent-contrast, ${theme.palette.primary.contrastText})`,
        border: isStudioNoir ? '1px solid rgba(240, 240, 244, 0.12)' : 'none',
        boxShadow: isStudioNoir
          ? 'none'
          : `0 8px 26px ${alpha(theme.palette.primary.main, isDark ? 0.45 : 0.34)}`,
        transition:
          'transform 140ms cubic-bezier(0.22, 1, 0.36, 1), background-color 300ms ease',
        '& .MuiIconButton-label': {
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: '100%',
          height: '100%',
        },
        '& svg': {
          display: 'block',
        },
        '&:hover': {
          backgroundColor: isStudioNoir
            ? '#2a2a2e'
            : `var(--nd-player-accent, ${theme.palette.primary.dark})`,
          filter: isStudioNoir ? 'none' : 'brightness(1.08)',
          transform: isStudioNoir ? 'none' : 'scale(1.06)',
        },
        '&:active': {
          transform: 'scale(0.95)',
        },
      },
      skipBtn: {
        color: theme.palette.text.primary,
        '&:disabled': { opacity: 0.35 },
      },
      utilityRow: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
        paddingTop: 2,
      },
      utilityLeft: {
        display: 'flex',
        alignItems: 'center',
        gap: 4,
      },
      iconBtn: {
        position: 'relative',
        color: theme.palette.text.secondary,
        '&:hover': {
          color: theme.palette.text.primary,
          backgroundColor: alpha(theme.palette.text.primary, 0.08),
        },
        '&:disabled': { opacity: 0.35 },
      },
      iconBtnActive: {
        color: `var(--nd-player-accent, ${theme.palette.primary.main})`,
        '&::after': {
          content: '""',
          position: 'absolute',
          bottom: 3,
          left: '50%',
          transform: 'translateX(-50%)',
          width: 4,
          height: 4,
          borderRadius: '50%',
          backgroundColor: 'currentColor',
        },
      },
      rightStage: {
        height: '100%',
        maxHeight: 'calc(100vh - 110px)',
        minHeight: 0,
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
        borderRadius: isStudioNoir ? 4 : 22,
        overflow: 'hidden',
      },
      queueSurface: {
        backgroundColor: isStudioNoir
          ? '#131315'
          : alpha(theme.palette.background.paper, isDark ? 0.52 : 0.68),
        backdropFilter: isStudioNoir ? 'none' : 'blur(20px) saturate(155%)',
        WebkitBackdropFilter: isStudioNoir
          ? 'none'
          : 'blur(20px) saturate(155%)',
        border: isStudioNoir
          ? '1px solid rgba(240, 240, 244, 0.085)'
          : `1px solid ${alpha(
              isDark ? '#ffffff' : '#000000',
              isDark ? 0.1 : 0.08,
            )}`,
      },
      nextUpRow: {
        marginTop: 4,
        paddingTop: 12,
        borderTop: '1px solid rgba(240, 240, 244, 0.085)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
        fontSize: '0.78rem',
        color: '#6a6a73',
      },
      nextUpTitle: {
        color: '#9b9ba4',
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        minWidth: 0,
      },
      livePill: {
        alignSelf: 'flex-start',
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        fontSize: '0.75rem',
        fontWeight: 700,
        letterSpacing: '0.08em',
        color: `var(--nd-player-accent, ${theme.palette.primary.main})`,
        padding: '4px 12px',
        borderRadius: 999,
        backgroundColor: alpha(theme.palette.primary.main, 0.14),
      },
    }
  },
  { name: 'NDNowPlayingStage' },
)

const NowPlayingStage = ({
  open = false,
  onClose,
  currentItem,
  queue = [],
  activeIndex = -1,
  isPlaying = false,
  isLoading = false,
  currentTime = 0,
  duration = 0,
  buffered = 0,
  volume = 1,
  muted = false,
  canGoPrev = false,
  canGoNext = false,
  gainInfo = {},
  coverPalette = null,
  djStatus = null,
  onTogglePlay,
  onPrev,
  onNext,
  onSeek,
  onVolumeChange,
  onToggleMute,
  onPlayTrackAt,
  onRemoveTrack,
  onReorderQueue,
  onSaveQueue,
  onClearQueue,
  onCoverClick,
  lyricsProps = {},
  onOpenLyrics,
}) => {
  const classes = useStyles()
  const dispatch = useDispatch()
  const translate = useTranslate()
  const theme = useTheme()
  const isDark = theme.palette.type === 'dark'
  const isStudioNoir = Boolean(theme.studioNoir)

  const isRadio = Boolean(currentItem?.isRadio)
  const trackId = currentItem?.trackId

  const [rightMode, setRightMode] = useState(isRadio ? 'stage' : 'lyrics')
  const [isFullscreen, setIsFullscreen] = useState(false)
  const { menuState, openContextMenu, closeContextMenu } =
    usePositionContextMenu()

  const endlessPlay = useSelector(
    (state) => state.settings.endlessPlay || false,
  )
  const djMode = useSelector((state) => state.settings.djMode || false)
  const shuffle = useSelector((state) => state.player.shuffle || false)
  const playMode = useSelector((state) => state.player.mode)
  const repeatMode = REPEAT_MODES.includes(playMode) ? playMode : 'order'

  const { data: songRecord, loading: songLoading } = useGetOne(
    'song',
    trackId,
    {
      enabled: open && !!trackId && !isRadio,
    },
  )
  const [, togglingLove] = useToggleLove('song', songRecord)

  useEffect(() => {
    if (!open) return undefined
    if (isRadio && rightMode === 'lyrics') {
      setRightMode('stage')
    }
    if (!isRadio && rightMode === 'lyrics') {
      onOpenLyrics?.()
    }
    return undefined
  }, [isRadio, onOpenLyrics, open, rightMode])

  useEffect(() => {
    if (!open) return undefined
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose?.()
      }
    }
    const handleFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement))
    }
    window.addEventListener('keydown', handleKeyDown)
    document.addEventListener('fullscreenchange', handleFsChange)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      document.removeEventListener('fullscreenchange', handleFsChange)
    }
  }, [onClose, open])

  const handleToggleFullscreen = useCallback(() => {
    if (typeof document === 'undefined') return
    if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {})
    } else {
      document.documentElement?.requestFullscreen?.().catch(() => {})
    }
  }, [])

  const handleExit = useCallback(() => {
    if (typeof document !== 'undefined' && document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {})
    }
    onClose?.()
  }, [onClose])

  if (!open || !currentItem) return null

  const song = currentItem.song || {}
  const activeSongRecord = !isRadio
    ? songRecord ||
      (currentItem.song || trackId
        ? { id: trackId, ...currentItem.song }
        : null)
    : null
  const handleSongContextMenu = (e) => {
    if (activeSongRecord) {
      openContextMenu(e, activeSongRecord)
    }
  }
  const title = song.title || currentItem.name || ''
  const artist = song.artist || currentItem.singer || ''
  const album = song.album || ''
  const highResCover =
    !isRadio && trackId
      ? subsonic.getCoverArtUrl(
          { id: trackId, updatedAt: song.updatedAt, album },
          600,
        )
      : currentItem.cover

  const decision = trackId ? decisionService.getCachedDecision(trackId) : null
  const transcodeProps = decision
    ? {
        transcodeStream: decision.transcodeStream || null,
        isDirectPlay: decision.canDirectPlay,
      }
    : {}

  const RepeatIcon =
    repeatMode === 'singleLoop' ? RiRepeatOneLine : RiRepeat2Line
  const repeatActive = repeatMode !== 'order'

  const accentStyle =
    coverPalette && !isStudioNoir
      ? {
          '--nd-player-accent': coverPalette.accent,
          '--nd-player-accent-rgb': coverPalette.accentRgb,
          '--nd-player-accent-contrast': coverPalette.accentContrastText,
        }
      : undefined

  const scrimGradient =
    coverPalette && !isStudioNoir
      ? {
          backgroundImage: `radial-gradient(65% 65% at 22% 35%, rgba(${coverPalette.glowRgb}, ${isDark ? 0.3 : 0.18}), transparent 72%), radial-gradient(60% 60% at 82% 70%, rgba(${coverPalette.secondaryRgb}, ${isDark ? 0.24 : 0.14}), transparent 72%)`,
        }
      : undefined

  const coverGlow =
    coverPalette && !isStudioNoir
      ? {
          boxShadow: `0 32px 84px rgba(${coverPalette.glowRgb}, ${isDark ? 0.56 : 0.34})`,
        }
      : undefined

  const nextQueueItem =
    !isRadio && activeIndex >= 0 && activeIndex + 1 < queue.length
      ? queue[activeIndex + 1]
      : null
  const nextQueueLabel = nextQueueItem
    ? [
        nextQueueItem.song?.title || nextQueueItem.name,
        nextQueueItem.song?.artist || nextQueueItem.singer,
      ]
        .filter(Boolean)
        .join(' — ')
    : ''

  const showRightColumn = rightMode === 'lyrics' || rightMode === 'queue'
  const canFullscreen =
    typeof document !== 'undefined' &&
    Boolean(document.documentElement?.requestFullscreen)

  return (
    <div
      className={classes.overlay}
      style={accentStyle}
      role="dialog"
      aria-modal="true"
      aria-label="Now Playing Stage"
      data-testid="now-playing-stage"
      data-right-mode={rightMode}
      data-studio-noir={isStudioNoir ? 'true' : 'false'}
    >
      {/* Ambient Cover-Art Mesh Backdrop (suppressed in Studio Noir Ultra-Quiet Focus Mode) */}
      {!isStudioNoir && (
        <div
          className={classes.backdrop}
          aria-hidden="true"
          data-testid="stage-ambient-backdrop"
        >
          {highResCover && (
            <>
              <div
                className={classes.meshLayerA}
                style={{ backgroundImage: `url("${highResCover}")` }}
              />
              <div
                className={classes.meshLayerB}
                style={{ backgroundImage: `url("${highResCover}")` }}
              />
            </>
          )}
          <div className={classes.scrim} style={scrimGradient} />
        </div>
      )}

      {/* Top Chrome */}
      <header className={classes.chrome}>
        <div className={classes.contextPill}>
          <span>{album || (isRadio ? 'Live Radio' : 'Now Playing')}</span>
        </div>

        <div className={classes.topRight}>
          <div className={classes.modeTabs} role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={rightMode === 'stage'}
              data-testid="stage-tab-artwork"
              className={clsx(
                classes.modeTabBtn,
                rightMode === 'stage' && classes.modeTabBtnActive,
              )}
              onClick={() => setRightMode('stage')}
            >
              Stage
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={rightMode === 'lyrics'}
              disabled={isRadio || !trackId}
              data-testid="stage-tab-lyrics"
              className={clsx(
                classes.modeTabBtn,
                rightMode === 'lyrics' && classes.modeTabBtnActive,
              )}
              onClick={() => {
                setRightMode('lyrics')
                onOpenLyrics?.()
              }}
            >
              {translate('player.lyricsTitleText')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={rightMode === 'queue'}
              data-testid="stage-tab-queue"
              className={clsx(
                classes.modeTabBtn,
                rightMode === 'queue' && classes.modeTabBtnActive,
              )}
              onClick={() => setRightMode('queue')}
            >
              {translate('player.playListsText')} ({queue.length})
            </button>
          </div>

          {canFullscreen && (
            <Tooltip title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}>
              <IconButton
                size="small"
                onClick={handleToggleFullscreen}
                aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
                className={classes.topIconBtn}
              >
                {isFullscreen ? (
                  <RiFullscreenExitLine size={18} />
                ) : (
                  <RiFullscreenLine size={18} />
                )}
              </IconButton>
            </Tooltip>
          )}

          <Tooltip title={translate('player.closeText')}>
            <IconButton
              size="small"
              onClick={handleExit}
              aria-label={translate('player.closeText')}
              data-testid="stage-close-button"
              className={classes.topIconBtn}
            >
              <RiCloseLine size={20} />
            </IconButton>
          </Tooltip>
        </div>
      </header>

      {/* Main Stage Body */}
      <div
        className={clsx(classes.body, !showRightColumn && classes.bodyCentered)}
      >
        <div className={classes.leftStage}>
          <button
            type="button"
            className={clsx(
              classes.artworkFrame,
              !isPlaying && classes.artworkPaused,
            )}
            style={coverGlow}
            onClick={() => {
              if (!isRadio && song.albumId) {
                handleExit()
                onCoverClick?.(currentItem)
              }
            }}
            onContextMenu={handleSongContextMenu}
            aria-label={album || title}
          >
            {highResCover ? (
              <img src={highResCover} alt="" className={classes.artworkImg} />
            ) : (
              <RiMusic2Line size={64} />
            )}
          </button>

          <div className={classes.trackBlock}>
            <div
              className={classes.metaHeader}
              onContextMenu={handleSongContextMenu}
            >
              <div className={classes.titleGroup}>
                <h1 className={classes.title} title={title}>
                  {title}
                </h1>
                <div className={classes.subtitle} title={artist}>
                  {artist}
                  {album ? ` · ${album}` : ''}
                  {song.year ? ` · ${song.year}` : ''}
                </div>
                {!isRadio && (
                  <div className={classes.qualityRow}>
                    <QualityInfo
                      record={{
                        suffix: song.suffix,
                        bitRate: song.bitRate,
                        rgAlbumGain: song.rgAlbumGain,
                        rgAlbumPeak: song.rgAlbumPeak,
                        rgTrackGain: song.rgTrackGain,
                        rgTrackPeak: song.rgTrackPeak,
                      }}
                      className={classes.qualityChip}
                      {...gainInfo}
                      {...transcodeProps}
                    />
                  </div>
                )}
              </div>
              {!isRadio && (
                <LoveButton
                  record={songRecord}
                  resource="song"
                  disabled={songLoading || togglingLove || !trackId || isRadio}
                />
              )}
            </div>

            {(djStatus?.enabled || djStatus?.active) && !isRadio && (
              <div>
                <DjTransitionHud
                  djStatus={djStatus}
                  currentItem={currentItem}
                  currentTime={currentTime}
                  isPlaying={isPlaying}
                />
              </div>
            )}

            {isRadio ? (
              <div className={classes.livePill}>
                <RiRadio2Line size={14} />
                <span>LIVE</span>
              </div>
            ) : (
              <ScrubberBar
                currentTime={currentTime}
                duration={duration}
                buffered={buffered}
                onSeek={onSeek}
                djTransition={djStatus?.active ? djStatus.transition : null}
              />
            )}

            <div className={classes.transportRow}>
              <IconButton
                size="small"
                onClick={() => dispatch(setShuffle(!shuffle))}
                disabled={isRadio}
                aria-label={translate('player.playModeText.shufflePlay')}
                aria-pressed={shuffle}
                className={clsx(
                  classes.iconBtn,
                  shuffle && classes.iconBtnActive,
                )}
              >
                <RiShuffleLine size={20} />
              </IconButton>

              <IconButton
                onClick={onPrev}
                disabled={!canGoPrev}
                aria-label={translate('player.previousTrackText')}
                className={classes.skipBtn}
              >
                <RiSkipBackFill size={26} />
              </IconButton>

              <IconButton
                onClick={onTogglePlay}
                aria-label={translate(
                  isPlaying
                    ? 'player.clickToPauseText'
                    : 'player.clickToPlayText',
                )}
                data-testid="stage-play-pause-button"
                className={classes.playCircle}
              >
                {isLoading ? (
                  <CircularProgress size={22} color="inherit" thickness={5} />
                ) : isPlaying ? (
                  <RiPauseFill size={28} />
                ) : (
                  <RiPlayFill size={28} />
                )}
              </IconButton>

              <IconButton
                onClick={onNext}
                disabled={!canGoNext}
                aria-label={translate('player.nextTrackText')}
                className={classes.skipBtn}
              >
                <RiSkipForwardFill size={26} />
              </IconButton>

              <IconButton
                size="small"
                onClick={() => {
                  const next = REPEAT_MODES.indexOf(repeatMode) + 1
                  dispatch(
                    setPlayMode(REPEAT_MODES[next % REPEAT_MODES.length]),
                  )
                }}
                disabled={isRadio}
                aria-label={translate(`player.playModeText.${repeatMode}`)}
                className={clsx(
                  classes.iconBtn,
                  repeatActive && classes.iconBtnActive,
                )}
              >
                <RepeatIcon size={20} />
              </IconButton>
            </div>

            <div className={classes.utilityRow}>
              <div className={classes.utilityLeft}>
                <Tooltip title={translate('player.endlessPlayText')}>
                  <span>
                    <IconButton
                      size="small"
                      onClick={() => dispatch(setEndlessPlay(!endlessPlay))}
                      disabled={isRadio}
                      aria-label={translate('player.endlessPlayText')}
                      aria-pressed={endlessPlay}
                      className={clsx(
                        classes.iconBtn,
                        endlessPlay && classes.iconBtnActive,
                      )}
                    >
                      <RiInfinityLine size={19} />
                    </IconButton>
                  </span>
                </Tooltip>
                {isDjSupported() && (
                  <Tooltip title={translate('player.djModeText')}>
                    <span>
                      <IconButton
                        size="small"
                        onClick={() => dispatch(setDjMode(!djMode))}
                        disabled={isRadio}
                        aria-label={translate('player.djModeText')}
                        aria-pressed={djMode}
                        className={clsx(
                          classes.iconBtn,
                          djMode && classes.iconBtnActive,
                        )}
                      >
                        <RiDiscLine size={19} />
                      </IconButton>
                    </span>
                  </Tooltip>
                )}
              </div>

              <VolumeControl
                volume={volume}
                muted={muted}
                onVolumeChange={onVolumeChange}
                onToggleMute={onToggleMute}
                label={translate('player.volumeText')}
              />
            </div>

            {isStudioNoir && nextQueueLabel && (
              <div className={classes.nextUpRow} data-testid="stage-next-up">
                <span>Next up</span>
                <span className={classes.nextUpTitle} title={nextQueueLabel}>
                  {nextQueueLabel}
                </span>
              </div>
            )}
          </div>
        </div>

        {showRightColumn && (
          <div
            className={clsx(
              classes.rightStage,
              rightMode === 'queue' && classes.queueSurface,
            )}
          >
            {rightMode === 'lyrics' ? (
              <>
                <LyricsLayerControls
                  showPronunciation={lyricsProps.showPronunciation}
                  showTranslation={lyricsProps.showTranslation}
                  letterWave={lyricsProps.letterWave}
                  pronunciationEnabled={lyricsProps.pronunciationEnabled}
                  translationEnabled={lyricsProps.translationEnabled}
                  letterWaveEnabled={lyricsProps.letterWaveEnabled}
                  onTogglePronunciation={lyricsProps.onTogglePronunciation}
                  onToggleTranslation={lyricsProps.onToggleTranslation}
                  onToggleLetterWave={lyricsProps.onToggleLetterWave}
                  labels={lyricsProps.labels}
                  testId="stage-lyrics-controls"
                />
                <LyricsPanel {...lyricsProps} visible />
              </>
            ) : (
              <QueuePanel
                queue={queue}
                activeIndex={activeIndex}
                isPlaying={isPlaying}
                isRadio={isRadio}
                onPlayTrackAt={onPlayTrackAt}
                onTogglePlay={onTogglePlay}
                onRemoveTrack={onRemoveTrack}
                onReorderQueue={onReorderQueue}
                onSaveQueue={onSaveQueue}
                onClearQueue={() => {
                  handleExit()
                  onClearQueue?.()
                }}
                onNavigate={handleExit}
                djStatus={djStatus}
                labels={{
                  title: translate('player.playListsText'),
                  empty: translate('player.notContentText'),
                  clearQueue: translate('player.removeAudioListsText'),
                  deleteTrack: (name) =>
                    translate('player.clickToDeleteText', { name }),
                }}
              />
            )}
          </div>
        )}
      </div>
      {menuState && (
        <SongContextMenu
          headless
          record={menuState.record}
          anchorPosition={menuState.anchorPosition}
          onClose={closeContextMenu}
          onAction={(key) => {
            if (key === 'showInPlaylist') {
              handleExit()
            }
          }}
        />
      )}
    </div>
  )
}

export default NowPlayingStage
