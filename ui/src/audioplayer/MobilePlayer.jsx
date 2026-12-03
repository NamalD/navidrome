import React, { useCallback, useEffect, useState } from 'react'
import { useDispatch, useSelector } from 'react-redux'
import { useGetOne, useTranslate } from 'react-admin'
import { GlobalHotKeys } from 'react-hotkeys'
import CircularProgress from '@material-ui/core/CircularProgress'
import IconButton from '@material-ui/core/IconButton'
import { alpha, makeStyles, useTheme } from '@material-ui/core/styles'
import clsx from 'clsx'
import {
  RiArrowDownSLine,
  RiCloseLine,
  RiDiscLine,
  RiInfinityLine,
  RiMusic2Line,
  RiPauseFill,
  RiPlayFill,
  RiRadio2Line,
  RiRepeat2Line,
  RiRepeatOneLine,
  RiSaveLine,
  RiShuffleLine,
  RiSkipBackFill,
  RiSkipForwardFill,
} from 'react-icons/ri'
import { LoveButton, useToggleLove } from '../common'
import { SongContextMenu } from '../common/SongContextMenu'
import { usePositionContextMenu } from '../common/SongRowMenuContext'
import {
  openSaveQueueDialog,
  setDjMode,
  setEndlessPlay,
  setPlayMode,
  setShuffle,
} from '../actions'
import { keyMap } from '../hotkeys'
import AudioTitle from './AudioTitle'
import DjTransitionHud from './DjTransitionHud'
import LyricsLayerControls from './LyricsLayerControls'
import LyricsPanel from './LyricsPanel'
import QueuePanel from './QueuePanel'
import ScrubberBar from './ScrubberBar'
import { isDjSupported } from './dj'

const REPEAT_MODES = ['order', 'orderLoop', 'singleLoop']

const useStyles = makeStyles(
  (theme) => {
    const isDark = theme.palette.type === 'dark'
    return {
      miniDock: {
        position: 'fixed',
        left: 10,
        right: 10,
        bottom: 10,
        zIndex: theme.zIndex.appBar + 10,
      },
      miniBar: {
        position: 'relative',
        height: 64,
        borderRadius: 16,
        overflow: 'hidden',
        padding: '0 10px 2px 10px',
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        backgroundColor: alpha(
          theme.palette.background.paper,
          isDark ? 0.88 : 0.92,
        ),
        backdropFilter: 'blur(22px) saturate(160%)',
        WebkitBackdropFilter: 'blur(22px) saturate(160%)',
        border: `1px solid ${alpha(
          isDark ? '#ffffff' : '#000000',
          isDark ? 0.1 : 0.08,
        )}`,
        boxShadow: isDark
          ? '0 12px 32px rgba(0, 0, 0, 0.5)'
          : '0 10px 28px rgba(0, 0, 0, 0.16)',
        color: theme.palette.text.primary,
      },
      miniExpandTrigger: {
        flex: 1,
        minWidth: 0,
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        background: 'none',
        border: 0,
        padding: 0,
        margin: 0,
        textAlign: 'left',
        color: 'inherit',
        cursor: 'pointer',
      },
      miniCover: {
        width: 44,
        height: 44,
        borderRadius: 9,
        overflow: 'hidden',
        flexShrink: 0,
        backgroundColor: alpha(theme.palette.text.primary, 0.08),
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      },
      miniCoverImg: {
        width: '100%',
        height: '100%',
        objectFit: 'cover',
        display: 'block',
      },
      miniMeta: {
        flex: 1,
        minWidth: 0,
        display: 'flex',
        flexDirection: 'column',
        gap: 1,
      },
      miniTitle: {
        fontSize: '0.88rem',
        fontWeight: 600,
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        color: theme.palette.text.primary,
      },
      miniArtist: {
        fontSize: '0.75rem',
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        color: theme.palette.text.secondary,
      },
      miniActions: {
        display: 'flex',
        alignItems: 'center',
        gap: 2,
        flexShrink: 0,
      },
      miniPlayBtn: {
        width: 36,
        height: 36,
        padding: 0,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        lineHeight: 0,
        borderRadius: '50%',
        backgroundColor: `var(--nd-player-accent, ${theme.palette.primary.main})`,
        color: `var(--nd-player-accent-contrast, ${theme.palette.primary.contrastText})`,
        '&.MuiIconButton-sizeSmall': {
          padding: 0,
        },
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
          backgroundColor: `var(--nd-player-accent, ${theme.palette.primary.dark})`,
          filter: 'brightness(1.08)',
        },
      },
      miniProgressTrack: {
        position: 'absolute',
        left: 0,
        right: 0,
        bottom: 0,
        height: 2.5,
        backgroundColor: alpha(theme.palette.text.primary, 0.1),
      },
      miniProgressFill: {
        height: '100%',
        backgroundColor: `var(--nd-player-accent, ${theme.palette.primary.main})`,
        transition: 'width 200ms linear',
      },
      sheet: {
        position: 'fixed',
        inset: 0,
        zIndex: theme.zIndex.drawer + 10,
        display: 'flex',
        flexDirection: 'column',
        backgroundColor: theme.palette.background.default,
        color: theme.palette.text.primary,
        padding: '12px 20px 22px',
        paddingBottom: 'max(22px, env(safe-area-inset-bottom))',
        animation: '$sheetUp 240ms cubic-bezier(0.22, 1, 0.36, 1) both',
        '@media (prefers-reduced-motion: reduce)': {
          animation: 'none',
        },
      },
      '@keyframes sheetUp': {
        from: {
          opacity: 0,
          transform: 'translateY(24px)',
        },
        to: {
          opacity: 1,
          transform: 'translateY(0)',
        },
      },
      sheetHeader: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
        marginBottom: 12,
        flexShrink: 0,
      },
      tabs: {
        display: 'inline-flex',
        alignItems: 'center',
        padding: 3,
        borderRadius: 999,
        backgroundColor: alpha(
          theme.palette.text.primary,
          isDark ? 0.08 : 0.07,
        ),
        gap: 2,
      },
      tabBtn: {
        border: 0,
        background: 'transparent',
        color: theme.palette.text.secondary,
        fontSize: '0.75rem',
        fontWeight: 600,
        padding: '5px 12px',
        borderRadius: 999,
        cursor: 'pointer',
        transition: 'background-color 140ms ease, color 140ms ease',
        '&:disabled': {
          opacity: 0.4,
          cursor: 'default',
        },
      },
      tabBtnActive: {
        backgroundColor: theme.palette.background.paper,
        color: theme.palette.text.primary,
        boxShadow: isDark
          ? '0 2px 6px rgba(0, 0, 0, 0.35)'
          : '0 2px 6px rgba(0, 0, 0, 0.1)',
      },
      stage: {
        flex: 1,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        position: 'relative',
        overflow: 'hidden',
        marginBottom: 12,
      },
      artworkWrap: {
        width: '100%',
        maxWidth: 340,
        aspectRatio: '1 / 1',
        borderRadius: 18,
        overflow: 'hidden',
        backgroundColor: alpha(theme.palette.text.primary, 0.08),
        boxShadow: isDark
          ? '0 22px 54px rgba(0, 0, 0, 0.55)'
          : '0 18px 44px rgba(0, 0, 0, 0.18)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        border: 0,
        padding: 0,
        cursor: 'pointer',
      },
      artworkImg: {
        width: '100%',
        height: '100%',
        objectFit: 'cover',
        display: 'block',
      },
      stageFill: {
        width: '100%',
        height: '100%',
        minHeight: 0,
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
      },
      sheetControls: {
        flexShrink: 0,
        display: 'flex',
        flexDirection: 'column',
        gap: 14,
      },
      sheetMetaRow: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 10,
      },
      sheetMeta: {
        flex: 1,
        minWidth: 0,
      },
      transportRow: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '0 4px',
      },
      playCircle: {
        width: 56,
        height: 56,
        padding: 0,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        lineHeight: 0,
        borderRadius: '50%',
        backgroundColor: `var(--nd-player-accent, ${theme.palette.primary.main})`,
        color: `var(--nd-player-accent-contrast, ${theme.palette.primary.contrastText})`,
        boxShadow: `0 8px 24px ${alpha(theme.palette.primary.main, 0.4)}`,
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
          backgroundColor: `var(--nd-player-accent, ${theme.palette.primary.dark})`,
          filter: 'brightness(1.08)',
        },
      },
      secondaryRow: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-around',
      },
      iconBtn: {
        color: theme.palette.text.secondary,
        position: 'relative',
      },
      iconBtnActive: {
        color: `var(--nd-player-accent, ${theme.palette.primary.main})`,
        '&::after': {
          content: '""',
          position: 'absolute',
          bottom: 4,
          left: '50%',
          transform: 'translateX(-50%)',
          width: 4,
          height: 4,
          borderRadius: '50%',
          backgroundColor: 'currentColor',
        },
      },
      livePill: {
        alignSelf: 'center',
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        fontSize: '0.75rem',
        fontWeight: 700,
        letterSpacing: '0.08em',
        color: theme.palette.primary.main,
        padding: '4px 12px',
        borderRadius: 999,
        backgroundColor: alpha(theme.palette.primary.main, 0.14),
      },
    }
  },
  { name: 'NDMobilePlayer' },
)

const MobilePlayer = ({
  currentItem,
  queue = [],
  activeIndex = -1,
  isPlaying = false,
  isLoading = false,
  currentTime = 0,
  duration = 0,
  buffered = 0,
  canGoPrev = false,
  canGoNext = false,
  gainInfo = {},
  onTogglePlay,
  onPrev,
  onNext,
  onSeek,
  onPlayTrackAt,
  onRemoveTrack,
  onReorderQueue,
  onCoverClick,
  onClosePlayer,
  lyricsProps = {},
  onOpenLyrics,
  onCloseLyrics,
  coverPalette = null,
  djStatus = null,
}) => {
  const classes = useStyles()
  const dispatch = useDispatch()
  const translate = useTranslate()
  const isDark = useTheme().palette.type === 'dark'

  const [expanded, setExpanded] = useState(false)
  const [sheetTab, setSheetTab] = useState('artwork')
  const { menuState, openContextMenu, closeContextMenu } =
    usePositionContextMenu()

  const endlessPlay = useSelector(
    (state) => state.settings.endlessPlay || false,
  )
  const djMode = useSelector((state) => state.settings.djMode || false)
  const shuffle = useSelector((state) => state.player.shuffle || false)
  const playMode = useSelector((state) => state.player.mode)
  const repeatMode = REPEAT_MODES.includes(playMode) ? playMode : 'order'

  const trackId = currentItem?.trackId
  const isRadio = Boolean(currentItem?.isRadio)
  const { data: songRecord, loading: songLoading } = useGetOne(
    'song',
    trackId,
    {
      enabled: !!trackId && !isRadio,
    },
  )
  const [toggleLove, togglingLove] = useToggleLove('song', songRecord)

  const loveHotkeys = {
    TOGGLE_LOVE: useCallback(() => toggleLove(), [toggleLove]),
  }

  useEffect(() => {
    if (isRadio && sheetTab === 'lyrics') {
      setSheetTab('artwork')
    }
  }, [isRadio, sheetTab])

  const handleSelectTab = useCallback(
    (tab) => {
      setSheetTab(tab)
      if (tab === 'lyrics') {
        onOpenLyrics?.()
      } else {
        onCloseLyrics?.()
      }
    },
    [onCloseLyrics, onOpenLyrics],
  )

  const handleCollapse = useCallback(() => {
    setExpanded(false)
    onCloseLyrics?.()
  }, [onCloseLyrics])

  const handleSaveQueue = useCallback(() => {
    dispatch(openSaveQueueDialog())
  }, [dispatch])

  const progressPct =
    !isRadio && duration > 0
      ? Math.min(100, Math.max(0, (currentTime / duration) * 100))
      : 0

  const RepeatIcon =
    repeatMode === 'singleLoop' ? RiRepeatOneLine : RiRepeat2Line
  const repeatActive = repeatMode !== 'order'

  const title = currentItem?.song?.title || currentItem?.name || ''
  const artist = currentItem?.song?.artist || currentItem?.singer || ''
  const activeSongRecord = !isRadio
    ? songRecord ||
      (currentItem?.song || trackId
        ? { id: trackId, ...currentItem?.song }
        : null)
    : null
  const handleSongContextMenu = (e) => {
    if (activeSongRecord) {
      openContextMenu(e, activeSongRecord)
    }
  }

  const miniAmbientStyle = coverPalette
    ? {
        '--nd-player-accent': coverPalette.accent,
        '--nd-player-accent-contrast': coverPalette.accentContrastText,
        backgroundImage: [
          `radial-gradient(65% 170% at 50% 50%, rgba(${coverPalette.accentRgb}, ${isDark ? 0.28 : 0.18}), transparent 78%)`,
          `radial-gradient(50% 160% at 10% 50%, rgba(${coverPalette.glowRgb}, ${isDark ? 0.38 : 0.22}), transparent 74%)`,
          `linear-gradient(90deg, rgba(${coverPalette.glowRgb}, ${isDark ? 0.22 : 0.12}) 0%, rgba(${coverPalette.secondaryRgb}, ${isDark ? 0.14 : 0.08}) 100%)`,
        ].join(', '),
        borderColor: `rgba(${coverPalette.accentRgb}, ${isDark ? 0.38 : 0.28})`,
      }
    : undefined

  const sheetAmbientStyle = coverPalette
    ? {
        '--nd-player-accent': coverPalette.accent,
        '--nd-player-accent-contrast': coverPalette.accentContrastText,
        backgroundImage: `radial-gradient(125% 58% at 50% 8%, rgba(${coverPalette.glowRgb}, ${isDark ? 0.34 : 0.2}), rgba(${coverPalette.secondaryRgb}, ${isDark ? 0.14 : 0.08}) 48%, transparent 80%)`,
      }
    : undefined

  return (
    <>
      <GlobalHotKeys keyMap={keyMap} handlers={loveHotkeys} allowChanges />

      {!expanded && (
        <div className={classes.miniDock} data-testid="mobile-mini-player">
          <div className={classes.miniBar} style={miniAmbientStyle}>
            <button
              type="button"
              className={classes.miniExpandTrigger}
              onClick={() => setExpanded(true)}
              onContextMenu={handleSongContextMenu}
              aria-label="Expand player"
              data-testid="mobile-expand-player"
            >
              <div className={classes.miniCover}>
                {currentItem?.cover ? (
                  <img
                    src={currentItem.cover}
                    alt=""
                    className={classes.miniCoverImg}
                  />
                ) : (
                  <RiMusic2Line size={20} />
                )}
              </div>
              <div className={classes.miniMeta}>
                <span className={classes.miniTitle}>{title}</span>
                {artist && <span className={classes.miniArtist}>{artist}</span>}
              </div>
            </button>

            <div className={classes.miniActions}>
              {!isRadio && (
                <LoveButton
                  record={songRecord}
                  resource="song"
                  disabled={songLoading || togglingLove || !trackId || isRadio}
                  className={classes.iconBtn}
                />
              )}
              <IconButton
                size="small"
                onClick={onTogglePlay}
                aria-label={translate(
                  isPlaying
                    ? 'player.clickToPauseText'
                    : 'player.clickToPlayText',
                )}
                data-testid="mobile-play-pause-button"
                className={classes.miniPlayBtn}
              >
                {isLoading ? (
                  <CircularProgress size={16} color="inherit" thickness={5} />
                ) : isPlaying ? (
                  <RiPauseFill size={20} />
                ) : (
                  <RiPlayFill size={20} />
                )}
              </IconButton>
              <IconButton
                size="small"
                onClick={onNext}
                disabled={!canGoNext}
                aria-label={translate('player.nextTrackText')}
                className={classes.iconBtn}
              >
                <RiSkipForwardFill size={20} />
              </IconButton>
            </div>

            {!isRadio && (
              <div className={classes.miniProgressTrack} aria-hidden="true">
                <div
                  className={classes.miniProgressFill}
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            )}
          </div>
        </div>
      )}

      {expanded && (
        <section
          className={classes.sheet}
          style={sheetAmbientStyle}
          aria-label="Now Playing"
          data-testid="mobile-player-sheet"
        >
          <div className={classes.sheetHeader}>
            <IconButton
              size="small"
              onClick={handleCollapse}
              aria-label={translate('player.closeText')}
              data-testid="mobile-collapse-player"
              className={classes.iconBtn}
            >
              <RiArrowDownSLine size={24} />
            </IconButton>

            <div className={classes.tabs} role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={sheetTab === 'artwork'}
                className={clsx(
                  classes.tabBtn,
                  sheetTab === 'artwork' && classes.tabBtnActive,
                )}
                onClick={() => handleSelectTab('artwork')}
              >
                Now Playing
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={sheetTab === 'lyrics'}
                disabled={isRadio || !trackId}
                className={clsx(
                  classes.tabBtn,
                  sheetTab === 'lyrics' && classes.tabBtnActive,
                )}
                onClick={() => handleSelectTab('lyrics')}
                data-testid="mobile-tab-lyrics"
              >
                {translate('player.lyricsTitleText')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={sheetTab === 'queue'}
                className={clsx(
                  classes.tabBtn,
                  sheetTab === 'queue' && classes.tabBtnActive,
                )}
                onClick={() => handleSelectTab('queue')}
                data-testid="mobile-tab-queue"
              >
                {translate('player.playListsText')}
              </button>
            </div>

            <IconButton
              size="small"
              onClick={() => {
                setExpanded(false)
                onClosePlayer?.()
              }}
              aria-label={translate('player.destroyText')}
              className={classes.iconBtn}
            >
              <RiCloseLine size={22} />
            </IconButton>
          </div>

          <div className={classes.stage}>
            {sheetTab === 'artwork' && (
              <button
                type="button"
                className={classes.artworkWrap}
                onClick={() => {
                  if (!isRadio && currentItem?.song?.albumId) {
                    setExpanded(false)
                    onCoverClick?.(currentItem)
                  }
                }}
                onContextMenu={handleSongContextMenu}
              >
                {currentItem?.cover ? (
                  <img
                    src={currentItem.cover}
                    alt=""
                    className={classes.artworkImg}
                  />
                ) : (
                  <RiMusic2Line size={56} />
                )}
              </button>
            )}

            {sheetTab === 'lyrics' && (
              <div className={classes.stageFill}>
                <LyricsPanel {...lyricsProps} visible inline />
                <LyricsLayerControls
                  placement="mobile"
                  showTranslation={lyricsProps.showTranslation}
                  showPronunciation={lyricsProps.showPronunciation}
                  letterWave={lyricsProps.letterWave}
                  translationEnabled={lyricsProps.translationEnabled}
                  pronunciationEnabled={lyricsProps.pronunciationEnabled}
                  letterWaveEnabled={lyricsProps.letterWaveEnabled}
                  onToggleTranslation={lyricsProps.onToggleTranslation}
                  onTogglePronunciation={lyricsProps.onTogglePronunciation}
                  onToggleLetterWave={lyricsProps.onToggleLetterWave}
                  labels={lyricsProps.labels}
                  testId="lyrics-mobile-layer-controls"
                />
              </div>
            )}

            {sheetTab === 'queue' && (
              <div className={classes.stageFill}>
                <QueuePanel
                  queue={queue}
                  activeIndex={activeIndex}
                  isPlaying={isPlaying}
                  isRadio={isRadio}
                  onPlayTrackAt={onPlayTrackAt}
                  onTogglePlay={onTogglePlay}
                  onRemoveTrack={onRemoveTrack}
                  onReorderQueue={onReorderQueue}
                  onSaveQueue={handleSaveQueue}
                  djStatus={djStatus}
                  onClearQueue={() => {
                    setExpanded(false)
                    onClosePlayer?.()
                  }}
                  onNavigate={handleCollapse}
                  labels={{
                    title: translate('player.playListsText'),
                    empty: translate('player.notContentText'),
                    clearQueue: translate('player.removeAudioListsText'),
                    deleteTrack: (name) =>
                      translate('player.clickToDeleteText', { name }),
                  }}
                />
              </div>
            )}
          </div>

          <div className={classes.sheetControls}>
            {(djStatus?.enabled || djStatus?.active) && !isRadio && (
              <div style={{ display: 'flex', justifyContent: 'center' }}>
                <DjTransitionHud
                  djStatus={djStatus}
                  currentItem={currentItem}
                  currentTime={currentTime}
                  isPlaying={isPlaying}
                />
              </div>
            )}
            <div
              className={classes.sheetMetaRow}
              onContextMenu={handleSongContextMenu}
            >
              <div
                className={classes.sheetMeta}
                onClick={(e) => {
                  if (e.target.closest('a')) {
                    setExpanded(false)
                  }
                }}
              >
                {currentItem && (
                  <AudioTitle
                    audioInfo={currentItem}
                    songRecord={songRecord}
                    gainInfo={gainInfo}
                    isMobile
                  />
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
                color="inherit"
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
                color="inherit"
              >
                <RiSkipForwardFill size={26} />
              </IconButton>

              <IconButton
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

            <div className={classes.secondaryRow}>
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
                <RiInfinityLine size={20} />
              </IconButton>

              {isDjSupported() && (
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
                  <RiDiscLine size={20} />
                </IconButton>
              )}

              <IconButton
                size="small"
                onClick={handleSaveQueue}
                disabled={isRadio}
                aria-label="Save queue"
                className={classes.iconBtn}
              >
                <RiSaveLine size={20} />
              </IconButton>
            </div>
          </div>
        </section>
      )}
      {menuState && (
        <SongContextMenu
          headless
          record={menuState.record}
          anchorPosition={menuState.anchorPosition}
          onClose={closeContextMenu}
          onAction={(key) => {
            if (key === 'showInPlaylist') {
              handleCollapse()
            }
          }}
        />
      )}
    </>
  )
}

export default MobilePlayer
