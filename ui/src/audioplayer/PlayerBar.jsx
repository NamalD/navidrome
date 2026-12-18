import React, { useCallback } from 'react'
import { useDispatch, useSelector } from 'react-redux'
import { useGetOne, useTranslate } from 'react-admin'
import { GlobalHotKeys } from 'react-hotkeys'
import CircularProgress from '@material-ui/core/CircularProgress'
import IconButton from '@material-ui/core/IconButton'
import Tooltip from '@material-ui/core/Tooltip'
import { alpha, makeStyles, useTheme } from '@material-ui/core/styles'
import clsx from 'clsx'
import {
  RiCloseLine,
  RiDiscLine,
  RiExpandDiagonalLine,
  RiFileMusicLine,
  RiInfinityLine,
  RiMusic2Line,
  RiPauseFill,
  RiPlayFill,
  RiPlayList2Line,
  RiRadio2Line,
  RiRepeat2Line,
  RiRepeatOneLine,
  RiShuffleLine,
  RiSkipBackFill,
  RiSkipForwardFill,
} from 'react-icons/ri'
import { LoveButton, useToggleLove } from '../common'
import { SongContextMenu } from '../common/SongContextMenu'
import { usePositionContextMenu } from '../common/SongRowMenuContext'
import { setDjMode, setEndlessPlay, setPlayMode, setShuffle } from '../actions'
import { keyMap } from '../hotkeys'
import AudioTitle from './AudioTitle'
import DjTransitionHud from './DjTransitionHud'
import ScrubberBar from './ScrubberBar'
import VolumeControl from './VolumeControl'
import { isDjSupported } from './dj'

const REPEAT_MODES = ['order', 'orderLoop', 'singleLoop']

const useStyles = makeStyles(
  (theme) => {
    const isDark = theme.palette.type === 'dark'
    const isStudioNoir = Boolean(theme.studioNoir)
    return {
      dock: {
        position: 'fixed',
        left: isStudioNoir ? 0 : 16,
        right: isStudioNoir ? 0 : 16,
        bottom: isStudioNoir ? 0 : 12,
        zIndex: theme.zIndex.appBar + 10,
        display: 'flex',
        flexDirection: 'column',
        alignItems: isStudioNoir ? 'stretch' : 'center',
        gap: isStudioNoir ? 0 : 8,
        pointerEvents: 'none',
      },
      djSpin: {
        animation: '$djBtnSpin 6s linear infinite',
        '@media (prefers-reduced-motion: reduce)': {
          animation: 'none',
        },
      },
      '@keyframes djBtnSpin': {
        from: { transform: 'rotate(0deg)' },
        to: { transform: 'rotate(360deg)' },
      },
      bar: {
        pointerEvents: 'auto',
        width: '100%',
        maxWidth: isStudioNoir ? 'none' : 1400,
        height: isStudioNoir ? 76 : 78,
        padding: isStudioNoir ? '0 20px' : '0 18px',
        borderRadius: isStudioNoir ? 0 : 18,
        display: 'grid',
        gridTemplateColumns:
          'minmax(220px, 1fr) minmax(300px, 1.45fr) minmax(240px, 1fr)',
        alignItems: 'center',
        gap: 16,
        backgroundColor: isStudioNoir
          ? '#19191b'
          : alpha(theme.palette.background.paper, isDark ? 0.84 : 0.88),
        backdropFilter: isStudioNoir ? 'none' : 'blur(24px) saturate(165%)',
        WebkitBackdropFilter: isStudioNoir
          ? 'none'
          : 'blur(24px) saturate(165%)',
        border: isStudioNoir
          ? 'none'
          : `1px solid ${alpha(
              isDark ? '#ffffff' : '#000000',
              isDark ? 0.1 : 0.08,
            )}`,
        borderTop: isStudioNoir
          ? '1px solid rgba(240, 240, 244, 0.085)'
          : undefined,
        boxShadow: isStudioNoir
          ? 'none'
          : isDark
            ? '0 14px 40px rgba(0, 0, 0, 0.48), 0 2px 10px rgba(0, 0, 0, 0.28)'
            : '0 12px 34px rgba(0, 0, 0, 0.14), 0 2px 8px rgba(0, 0, 0, 0.06)',
        color: theme.palette.text.primary,
        transition:
          'border-color 450ms ease, box-shadow 450ms ease, background-color 450ms ease',
        animation: isStudioNoir
          ? 'none'
          : '$barEnter 220ms cubic-bezier(0.22, 1, 0.36, 1) both',
        '@media (prefers-reduced-motion: reduce)': {
          animation: 'none',
          transition: 'none',
        },
      },
      '@keyframes barEnter': {
        from: {
          opacity: 0,
          transform: 'translateY(16px) scale(0.985)',
        },
        to: {
          opacity: 1,
          transform: 'translateY(0) scale(1)',
        },
      },
      left: {
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        minWidth: 0,
      },
      coverButton: {
        position: 'relative',
        width: isStudioNoir ? 48 : 52,
        height: isStudioNoir ? 48 : 52,
        borderRadius: isStudioNoir ? 4 : 10,
        overflow: 'hidden',
        padding: 0,
        border: isStudioNoir ? '1px solid rgba(240, 240, 244, 0.085)' : 0,
        flexShrink: 0,
        cursor: 'pointer',
        backgroundColor: isStudioNoir
          ? '#131315'
          : alpha(theme.palette.text.primary, 0.08),
        boxShadow: isStudioNoir
          ? 'none'
          : isDark
            ? '0 6px 16px rgba(0, 0, 0, 0.45)'
            : '0 4px 12px rgba(0, 0, 0, 0.16)',
        transition: 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1)',
        '&:hover': {
          transform: isStudioNoir ? 'none' : 'scale(1.04)',
        },
        '&:focus-visible': {
          outline: `2px solid ${theme.palette.primary.main}`,
          outlineOffset: 2,
        },
      },
      coverStatic: {
        cursor: 'default',
        '&:hover': {
          transform: 'none',
        },
      },
      coverImg: {
        width: '100%',
        height: '100%',
        objectFit: 'cover',
        display: 'block',
      },
      coverFallback: {
        width: '100%',
        height: '100%',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        color: theme.palette.text.secondary,
      },
      trackMeta: {
        flex: 1,
        minWidth: 0,
        overflow: 'hidden',
      },
      loveWrap: {
        flexShrink: 0,
      },
      center: {
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 4,
        minWidth: 0,
      },
      transport: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
      },
      playButton: {
        width: isStudioNoir ? 36 : 38,
        height: isStudioNoir ? 36 : 38,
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
          : `0 4px 14px ${alpha(theme.palette.primary.main, isDark ? 0.42 : 0.32)}`,
        transition:
          'transform 140ms cubic-bezier(0.22, 1, 0.36, 1), background-color 300ms ease, box-shadow 300ms ease',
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
      skipButton: {
        width: 34,
        height: 34,
        padding: 0,
        color: theme.palette.text.primary,
        '&:hover': {
          backgroundColor: alpha(theme.palette.text.primary, 0.08),
        },
        '&:disabled': {
          opacity: 0.35,
        },
      },
      iconButton: {
        position: 'relative',
        width: 34,
        height: 34,
        padding: 0,
        color: theme.palette.text.secondary,
        transition: 'color 140ms ease, background-color 140ms ease',
        '&:hover': {
          color: theme.palette.text.primary,
          backgroundColor: alpha(theme.palette.text.primary, 0.08),
        },
        '&:disabled': {
          opacity: 0.35,
        },
      },
      iconButtonActive: {
        color: `var(--nd-player-accent, ${theme.palette.primary.main})`,
        '&:hover': {
          color: `var(--nd-player-accent, ${theme.palette.primary.main})`,
        },
        '&::after': {
          content: '""',
          position: 'absolute',
          bottom: 2,
          left: '50%',
          transform: 'translateX(-50%)',
          width: 4,
          height: 4,
          borderRadius: '50%',
          backgroundColor: 'currentColor',
        },
      },
      livePill: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        fontSize: '0.72rem',
        fontWeight: 700,
        letterSpacing: '0.08em',
        textTransform: 'uppercase',
        color: theme.palette.primary.main,
        padding: '2px 10px',
        borderRadius: 999,
        backgroundColor: alpha(theme.palette.primary.main, 0.12),
      },
      right: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'flex-end',
        gap: 4,
        minWidth: 0,
      },
      divider: {
        width: 1,
        height: 22,
        backgroundColor: alpha(theme.palette.divider, isDark ? 0.18 : 0.14),
        margin: '0 4px',
        flexShrink: 0,
      },
      queueBadge: {
        position: 'absolute',
        top: 2,
        right: 1,
        minWidth: 15,
        height: 15,
        padding: '0 3px',
        borderRadius: 999,
        fontSize: '0.6rem',
        fontWeight: 700,
        lineHeight: '15px',
        textAlign: 'center',
        fontVariantNumeric: 'tabular-nums',
        backgroundColor: alpha(theme.palette.text.primary, isDark ? 0.2 : 0.14),
        color: theme.palette.text.primary,
        pointerEvents: 'none',
      },
      queueBadgeActive: {
        backgroundColor: theme.palette.primary.main,
        color: theme.palette.primary.contrastText,
      },
    }
  },
  { name: 'NDPlayerBar' },
)

const PlayerBar = ({
  currentItem,
  queueLength = 0,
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
  onTogglePlay,
  onPrev,
  onNext,
  onSeek,
  onVolumeChange,
  onToggleMute,
  onCoverClick,
  onClosePlayer,
  toolbarLyricsProps = {},
  queueDrawerActive = false,
  onToggleQueueDrawer,
  queueToggleRef,
  onOpenStage,
  stageButtonRef,
  coverPalette = null,
  djStatus = null,
}) => {
  const classes = useStyles()
  const dispatch = useDispatch()
  const translate = useTranslate()
  const theme = useTheme()
  const isDark = theme.palette.type === 'dark'
  const isStudioNoir = Boolean(theme.studioNoir)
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

  const handleToggleShuffle = useCallback(
    () => dispatch(setShuffle(!shuffle)),
    [dispatch, shuffle],
  )

  const handleCycleRepeat = useCallback(() => {
    const next = REPEAT_MODES.indexOf(repeatMode) + 1
    dispatch(setPlayMode(REPEAT_MODES[next % REPEAT_MODES.length]))
  }, [dispatch, repeatMode])

  const handleToggleEndlessPlay = useCallback(
    () => dispatch(setEndlessPlay(!endlessPlay)),
    [dispatch, endlessPlay],
  )

  const handleToggleDjMode = useCallback(
    () => dispatch(setDjMode(!djMode)),
    [dispatch, djMode],
  )

  const RepeatIcon =
    repeatMode === 'singleLoop' ? RiRepeatOneLine : RiRepeat2Line
  const repeatActive = repeatMode !== 'order'

  const {
    onToggleLyrics,
    lyricsActive = false,
    lyricsDisabled = false,
    lyricsLoading = false,
    lyricsLabel = translate('player.toggleLyricText'),
    lyricsLoadingLabel = translate('player.lyricsLoadingText'),
    lyricsToggleRef,
  } = toolbarLyricsProps
  const lyricsUnavailable = lyricsDisabled || (lyricsLoading && !lyricsActive)
  const currentLyricsLabel = lyricsLoading ? lyricsLoadingLabel : lyricsLabel

  const hasAlbumLink = Boolean(!isRadio && currentItem?.song?.albumId)
  const activeSongRecord = !isRadio
    ? songRecord ||
      (currentItem?.song
        ? { id: currentItem.trackId, ...currentItem.song }
        : null)
    : null

  const ambientBarStyle =
    coverPalette && !isStudioNoir
      ? {
          '--nd-player-accent': coverPalette.accent,
          '--nd-player-accent-rgb': coverPalette.accentRgb,
          '--nd-player-accent-contrast': coverPalette.accentContrastText,
          backgroundImage: [
            `radial-gradient(56% 180% at 50% 45%, rgba(${coverPalette.accentRgb}, ${isDark ? 0.34 : 0.22}), rgba(${coverPalette.glowRgb}, ${isDark ? 0.16 : 0.1}) 52%, transparent 82%)`,
            `radial-gradient(42% 170% at 6% 50%, rgba(${coverPalette.glowRgb}, ${isDark ? 0.44 : 0.26}), transparent 76%)`,
            `radial-gradient(34% 160% at 94% 50%, rgba(${coverPalette.secondaryRgb}, ${isDark ? 0.26 : 0.14}), transparent 78%)`,
            `linear-gradient(90deg, rgba(${coverPalette.glowRgb}, ${isDark ? 0.26 : 0.14}) 0%, rgba(${coverPalette.glowRgb}, ${isDark ? 0.22 : 0.12}) 50%, rgba(${coverPalette.secondaryRgb}, ${isDark ? 0.16 : 0.08}) 100%)`,
          ].join(', '),
          borderColor: `rgba(${coverPalette.accentRgb}, ${isDark ? 0.42 : 0.32})`,
          boxShadow: isDark
            ? `0 14px 42px rgba(0, 0, 0, 0.5), 0 6px 28px rgba(${coverPalette.glowRgb}, 0.28), inset 0 1px 0 rgba(${coverPalette.accentRgb}, 0.26)`
            : `0 12px 34px rgba(0, 0, 0, 0.14), 0 4px 20px rgba(${coverPalette.glowRgb}, 0.2), inset 0 1px 0 rgba(${coverPalette.accentRgb}, 0.22)`,
        }
      : undefined

  const ambientCoverStyle =
    coverPalette && !isStudioNoir
      ? {
          boxShadow: `0 8px 22px rgba(${coverPalette.glowRgb}, ${isDark ? 0.48 : 0.3})`,
        }
      : undefined

  const ambientPlayBtnStyle =
    coverPalette && !isStudioNoir
      ? {
          boxShadow: `0 4px 16px rgba(${coverPalette.accentRgb}, ${isDark ? 0.45 : 0.34})`,
        }
      : undefined

  return (
    <div
      className={classes.dock}
      style={
        coverPalette && !isStudioNoir
          ? { '--nd-player-accent': coverPalette.accent }
          : undefined
      }
      data-testid="floating-player-dock"
      data-studio-noir={isStudioNoir ? 'true' : 'false'}
    >
      <GlobalHotKeys keyMap={keyMap} handlers={loveHotkeys} allowChanges />
      {(djStatus?.enabled || djStatus?.active) && !isRadio && (
        <DjTransitionHud
          djStatus={djStatus}
          currentItem={currentItem}
          currentTime={currentTime}
          isPlaying={isPlaying}
          integrated={isStudioNoir}
        />
      )}
      <section
        className={classes.bar}
        style={ambientBarStyle}
        aria-label="Audio player"
        data-testid="floating-player-bar"
      >
        {/* Left: Cover + Track metadata + Love */}
        <div
          className={classes.left}
          onContextMenu={(e) => {
            if (activeSongRecord) {
              openContextMenu(e, activeSongRecord)
            }
          }}
        >
          <button
            type="button"
            className={clsx(
              classes.coverButton,
              !hasAlbumLink && classes.coverStatic,
            )}
            style={ambientCoverStyle}
            onClick={() => hasAlbumLink && onCoverClick?.(currentItem)}
            aria-label={
              currentItem?.song?.album || currentItem?.name || 'Cover art'
            }
            data-testid="player-cover-button"
          >
            {currentItem?.cover ? (
              <img
                src={currentItem.cover}
                alt=""
                className={classes.coverImg}
              />
            ) : (
              <span className={classes.coverFallback}>
                <RiMusic2Line size={22} />
              </span>
            )}
          </button>

          <div className={classes.trackMeta}>
            {currentItem && (
              <AudioTitle
                audioInfo={currentItem}
                songRecord={songRecord}
                gainInfo={gainInfo}
                isMobile={false}
              />
            )}
          </div>

          {!isRadio && (
            <div className={classes.loveWrap}>
              <LoveButton
                record={songRecord}
                resource="song"
                disabled={songLoading || togglingLove || !trackId || isRadio}
                className={classes.iconButton}
              />
            </div>
          )}
        </div>

        {/* Center: Transport controls + Scrubber */}
        <div className={classes.center}>
          <div className={classes.transport}>
            <Tooltip title={translate('player.playModeText.shufflePlay')}>
              <span>
                <IconButton
                  size="small"
                  onClick={handleToggleShuffle}
                  disabled={isRadio}
                  aria-label={translate('player.playModeText.shufflePlay')}
                  aria-pressed={shuffle}
                  data-testid="shuffle-button"
                  className={clsx(
                    classes.iconButton,
                    shuffle && classes.iconButtonActive,
                  )}
                >
                  <RiShuffleLine size={17} />
                </IconButton>
              </span>
            </Tooltip>

            <Tooltip title={translate('player.previousTrackText')}>
              <span>
                <IconButton
                  size="small"
                  onClick={onPrev}
                  disabled={!canGoPrev}
                  aria-label={translate('player.previousTrackText')}
                  data-testid="prev-button"
                  className={classes.skipButton}
                >
                  <RiSkipBackFill size={20} />
                </IconButton>
              </span>
            </Tooltip>

            <Tooltip
              title={translate(
                isPlaying
                  ? 'player.clickToPauseText'
                  : 'player.clickToPlayText',
              )}
            >
              <IconButton
                size="small"
                onClick={onTogglePlay}
                aria-label={translate(
                  isPlaying
                    ? 'player.clickToPauseText'
                    : 'player.clickToPlayText',
                )}
                data-testid="play-pause-button"
                className={classes.playButton}
                style={ambientPlayBtnStyle}
              >
                {isLoading ? (
                  <CircularProgress size={18} color="inherit" thickness={5} />
                ) : isPlaying ? (
                  <RiPauseFill size={24} />
                ) : (
                  <RiPlayFill size={24} />
                )}
              </IconButton>
            </Tooltip>

            <Tooltip title={translate('player.nextTrackText')}>
              <span>
                <IconButton
                  size="small"
                  onClick={onNext}
                  disabled={!canGoNext}
                  aria-label={translate('player.nextTrackText')}
                  data-testid="next-button"
                  className={classes.skipButton}
                >
                  <RiSkipForwardFill size={20} />
                </IconButton>
              </span>
            </Tooltip>

            <Tooltip title={translate(`player.playModeText.${repeatMode}`)}>
              <span>
                <IconButton
                  size="small"
                  onClick={handleCycleRepeat}
                  disabled={isRadio}
                  aria-label={translate(`player.playModeText.${repeatMode}`)}
                  data-testid="repeat-button"
                  data-mode={repeatMode}
                  className={clsx(
                    classes.iconButton,
                    repeatActive && classes.iconButtonActive,
                  )}
                >
                  <RepeatIcon size={17} />
                </IconButton>
              </span>
            </Tooltip>
          </div>

          {isRadio ? (
            <div className={classes.livePill} data-testid="radio-live-pill">
              <RiRadio2Line size={13} />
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
        </div>

        {/* Right: Modes + Lyrics + Queue + Volume + Close */}
        <div className={classes.right}>
          <Tooltip title={translate('player.endlessPlayText')}>
            <span>
              <IconButton
                size="small"
                onClick={handleToggleEndlessPlay}
                disabled={isRadio}
                aria-label={translate('player.endlessPlayText')}
                aria-pressed={endlessPlay}
                data-testid="endless-play-button"
                className={clsx(
                  classes.iconButton,
                  endlessPlay && classes.iconButtonActive,
                )}
              >
                <RiInfinityLine size={18} />
              </IconButton>
            </span>
          </Tooltip>

          {isDjSupported() && (
            <Tooltip title={translate('player.djModeText')}>
              <span>
                <IconButton
                  size="small"
                  onClick={handleToggleDjMode}
                  disabled={isRadio}
                  aria-label={translate('player.djModeText')}
                  aria-pressed={djMode}
                  data-testid="dj-mode-button"
                  className={clsx(
                    classes.iconButton,
                    djMode && classes.iconButtonActive,
                  )}
                >
                  <RiDiscLine
                    size={18}
                    className={clsx(
                      djMode && isPlaying && !isRadio && classes.djSpin,
                    )}
                  />
                </IconButton>
              </span>
            </Tooltip>
          )}

          <Tooltip title={currentLyricsLabel}>
            <span>
              <IconButton
                ref={lyricsToggleRef}
                size="small"
                onClick={onToggleLyrics}
                disabled={!onToggleLyrics || lyricsUnavailable}
                aria-label={currentLyricsLabel}
                aria-busy={lyricsLoading}
                aria-pressed={lyricsActive}
                data-testid="toggle-lyrics-button"
                className={clsx(
                  classes.iconButton,
                  lyricsActive && classes.iconButtonActive,
                )}
              >
                <RiFileMusicLine size={18} />
              </IconButton>
            </span>
          </Tooltip>

          <Tooltip title={translate('player.playListsText')}>
            <IconButton
              ref={queueToggleRef}
              size="small"
              onClick={onToggleQueueDrawer}
              aria-label={translate('player.playListsText')}
              aria-pressed={queueDrawerActive}
              data-testid="toggle-queue-button"
              className={clsx(
                classes.iconButton,
                queueDrawerActive && classes.iconButtonActive,
              )}
            >
              <RiPlayList2Line size={18} />
              {queueLength > 0 && (
                <span
                  className={clsx(
                    classes.queueBadge,
                    queueDrawerActive && classes.queueBadgeActive,
                  )}
                >
                  {queueLength > 99 ? '99+' : queueLength}
                </span>
              )}
            </IconButton>
          </Tooltip>

          <span className={classes.divider} aria-hidden="true" />

          <VolumeControl
            volume={volume}
            muted={muted}
            onVolumeChange={onVolumeChange}
            onToggleMute={onToggleMute}
            label={translate('player.volumeText')}
          />

          {onOpenStage && (
            <Tooltip title="Now Playing Stage">
              <IconButton
                ref={stageButtonRef}
                size="small"
                onClick={onOpenStage}
                aria-label="Open Now Playing Stage"
                data-testid="open-stage-button"
                className={classes.iconButton}
              >
                <RiExpandDiagonalLine size={17} />
              </IconButton>
            </Tooltip>
          )}

          <Tooltip title={translate('player.destroyText')}>
            <IconButton
              size="small"
              onClick={onClosePlayer}
              aria-label={translate('player.destroyText')}
              data-testid="close-player-button"
              className={classes.iconButton}
            >
              <RiCloseLine size={18} />
            </IconButton>
          </Tooltip>
        </div>
      </section>
      {menuState && (
        <SongContextMenu
          headless
          record={menuState.record}
          anchorPosition={menuState.anchorPosition}
          onClose={closeContextMenu}
        />
      )}
    </div>
  )
}

export default PlayerBar
