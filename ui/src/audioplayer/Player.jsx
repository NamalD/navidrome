import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useInterval } from '../common'
import { useDispatch, useSelector } from 'react-redux'
import { useMediaQuery } from '@material-ui/core'
import { ThemeProvider } from '@material-ui/core/styles'
import {
  createMuiTheme,
  useAuthState,
  useDataProvider,
  useTranslate,
} from 'react-admin'
import ReactGA from 'react-ga'
import { GlobalHotKeys } from 'react-hotkeys'
import useCurrentTheme from '../themes/useCurrentTheme'
import config from '../config'
import {
  clearQueue,
  currentPlaying,
  openSaveQueueDialog,
  refreshQueue,
  setTranscodingProfile,
  setVolume,
  syncQueue,
} from '../actions'
import { sendNotification } from '../utils'
import subsonic from '../subsonic'
import { keyMap } from '../hotkeys'
import keyHandlers from './keyHandlers'
import { calculateGain } from '../utils/calculateReplayGain'
import { detectBrowserProfile, decisionService } from '../transcode'
import { useEndlessPlay } from './useEndlessPlay'
import { useGaplessPlayback } from './gapless'
import { isDjSupported, useDjPlayback } from './dj'
import usePlayerLyrics from './usePlayerLyrics'
import { useLyricsLayoutActions } from './LyricsLayoutContext'
import { PLAYER_DESKTOP_MEDIA_QUERY } from './playerBreakpoints'
import useAudioController from './useAudioController'
import PlayerBar from './PlayerBar'
import MobilePlayer from './MobilePlayer'
import NowPlayingStage from './NowPlayingStage'
import useCoverPalette from '../common/useCoverPalette'

const Player = () => {
  const theme = useCurrentTheme()
  const translate = useTranslate()
  const dataProvider = useDataProvider()
  const playerState = useSelector((state) => state.player)
  const dispatch = useDispatch()
  const [currentTrackId, setCurrentTrackId] = useState(null)
  const [heartbeatTrackId, setHeartbeatTrackId] = useState(null)
  const [desktopDrawerTab, setDesktopDrawerTab] = useState(null)
  const [stageOpen, setStageOpen] = useState(false)
  const lastPositionMsRef = useRef(0)
  const currentTrackIdRef = useRef(null)
  const stoppedRef = useRef(false)
  const queueToggleRef = useRef(null)
  const stageButtonRef = useRef(null)
  const isDesktop = useMediaQuery(PLAYER_DESKTOP_MEDIA_QUERY)
  const isMobilePlayer =
    /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(
      navigator.userAgent,
    )

  const { authenticated } = useAuthState()

  // Keep a ref to playerState so the mount effect can read the latest value
  // without re-triggering on every queue/position change
  const playerStateRef = useRef(playerState)
  playerStateRef.current = playerState

  currentTrackIdRef.current = currentTrackId

  useInterval(
    () => {
      if (heartbeatTrackId && !stoppedRef.current) {
        subsonic.reportPlayback(
          heartbeatTrackId,
          lastPositionMsRef.current,
          'playing',
        )
      }
    },
    heartbeatTrackId ? config.playbackReportIntervalMs : null,
  )

  // Detect browser codec profile and eagerly resolve transcode URLs for the
  // persisted queue once on mount (e.g. after a browser refresh)
  useEffect(() => {
    const profile = detectBrowserProfile()
    decisionService.setProfile(profile)
    dispatch(setTranscodingProfile(profile))

    const state = playerStateRef.current
    const initialQueue = state.queue
    if (initialQueue.length === 0) {
      return
    }

    const currentIdx = state.savedPlayIndex || 0
    const trackIds = initialQueue
      .slice(currentIdx, currentIdx + 4)
      .filter((item) => !item.isRadio && item.trackId)
      .map((item) => item.trackId)

    if (trackIds.length === 0) {
      dispatch(refreshQueue())
      return
    }

    Promise.allSettled(
      trackIds.map((id) =>
        decisionService.resolveStreamUrl(id).then((url) => [id, url]),
      ),
    ).then((results) => {
      if (playerStateRef.current.queue !== initialQueue) {
        return
      }
      const resolvedUrls = {}
      results.forEach((r) => {
        if (r.status === 'fulfilled') {
          resolvedUrls[r.value[0]] = r.value[1]
        }
      })
      dispatch(refreshQueue(resolvedUrls))
    })
  }, [dispatch])

  // Pre-fetch transcode decisions for next 2-3 songs when queue or position changes
  useEffect(() => {
    if (!playerState.queue.length) return

    const currentIdx = playerState.savedPlayIndex || 0
    const nextSongIds = playerState.queue
      .slice(currentIdx + 1, currentIdx + 4)
      .filter((item) => !item.isRadio)
      .map((item) => item.trackId)

    if (nextSongIds.length > 0) {
      decisionService.prefetchDecisions(nextSongIds)
    }
  }, [playerState.queue, playerState.savedPlayIndex])

  const djMode = useSelector((state) => state.settings.djMode || false)
  const debugMode = useSelector((state) => Boolean(state.settings.debugMode))
  // In DJ mode the mixer chooses each next song, so endless play stands aside.
  useEndlessPlay(playerState, { disabled: djMode })

  const visible = authenticated && playerState.queue.length > 0
  const showNotifications = useSelector(
    (state) => state.settings.notifications || false,
  )
  const gainInfo = useSelector((state) => state.replayGain)
  const gaplessEnabled = useSelector(
    (state) => state.settings.gaplessPlayback !== false,
  )

  const [context, setContext] = useState(null)
  const [gainNode, setGainNode] = useState(null)
  const { setDesktopLyricsProps, setDesktopQueueProps } =
    useLyricsLayoutActions()

  const onSyncQueue = useCallback(
    (audioInfo, audioLists) => dispatch(syncQueue(audioInfo, audioLists)),
    [dispatch],
  )

  const onAudioProgress = useCallback((info) => {
    if (info.ended) {
      document.title = 'Navidrome'
    }
    if (!info.isRadio && info.currentTime != null) {
      lastPositionMsRef.current = Math.floor(info.currentTime * 1000)
    }
  }, [])

  const onVolumeChange = useCallback(
    (volume) => dispatch(setVolume(volume)),
    [dispatch],
  )

  const onAudioPlay = useCallback(
    (info) => {
      if (context && context.state !== 'running') {
        context.resume()
      }

      dispatch(currentPlaying(info))
      if (info.duration) {
        const song = info.song
        document.title = `${song.title} - ${song.artist} - Navidrome`
        if (!info.isRadio) {
          const posMs = Math.floor(info.currentTime * 1000)
          lastPositionMsRef.current = posMs
          const isNewTrack = info.trackId !== currentTrackId
          if (isNewTrack) {
            subsonic
              .reportPlayback(info.trackId, posMs, 'starting')
              .then(() =>
                subsonic.reportPlayback(info.trackId, posMs, 'playing'),
              )
            setCurrentTrackId(info.trackId)
          } else {
            subsonic.reportPlayback(info.trackId, posMs, 'playing')
          }
          setHeartbeatTrackId(info.trackId)
        }
        if (config.gaTrackingId) {
          ReactGA.event({
            category: 'Player',
            action: 'Play song',
            label: `${song.title} - ${song.artist}`,
          })
        }
        if (showNotifications) {
          sendNotification(
            song.title,
            `${song.artist} - ${song.album}`,
            info.cover,
          )
        }
      }
    },
    [context, dispatch, showNotifications, currentTrackId],
  )

  const onAudioPlayTrackChange = useCallback(() => {
    if (currentTrackId) {
      subsonic.reportPlayback(
        currentTrackId,
        lastPositionMsRef.current,
        'stopped',
      )
    }
    setHeartbeatTrackId(null)
    setCurrentTrackId(null)
  }, [currentTrackId])

  const onAudioPause = useCallback(
    (info) => {
      dispatch(currentPlaying(info))
      if (!info.isRadio && currentTrackId) {
        const posMs = Math.floor(info.currentTime * 1000)
        lastPositionMsRef.current = posMs
        subsonic.reportPlayback(currentTrackId, posMs, 'paused')
      }
      setHeartbeatTrackId(null)
    },
    [dispatch, currentTrackId],
  )

  const onAudioEnded = useCallback(
    (currentPlayId, audioLists, info) => {
      if (currentTrackId && !info.isRadio) {
        const posMs = Math.floor((info.duration || 0) * 1000)
        subsonic.reportPlayback(currentTrackId, posMs, 'stopped')
      }
      setHeartbeatTrackId(null)
      setCurrentTrackId(null)
      dispatch(currentPlaying(info))
      if (info.trackId) {
        dataProvider
          .getOne('keepalive', { id: info.trackId })
          // eslint-disable-next-line no-console
          .catch((e) => console.log('Keepalive error:', e))
      }
    },
    [dispatch, dataProvider, currentTrackId],
  )

  const onAudioError = useCallback(
    (error, currentPlayId) => {
      // Invalidate all cached decisions — token may be stale
      decisionService.invalidateAll()

      // Pre-fetch decisions for upcoming songs with fresh tokens
      const currentIdx = playerState.queue.findIndex(
        (item) => item.uuid === currentPlayId,
      )
      if (currentIdx >= 0) {
        const nextSongIds = playerState.queue
          .slice(currentIdx + 1, currentIdx + 4)
          .filter((item) => !item.isRadio)
          .map((item) => item.trackId)
        if (nextSongIds.length > 0) {
          decisionService.prefetchDecisions(nextSongIds)
        }
      }
    },
    [playerState.queue],
  )

  const controller = useAudioController({
    playerState,
    isMobilePlayer,
    onAudioPlay,
    onAudioPause,
    onAudioEnded,
    onAudioProgress,
    onAudioPlayTrackChange,
    onAudioError,
    onVolumeChange,
    onSyncQueue,
  })

  const { audioInstance, currentItem } = controller
  const isDarkTheme = theme.palette?.type !== 'light'
  const coverPalette = useCoverPalette(currentItem?.cover, isDarkTheme)
  const activeTrackId =
    currentItem?.trackId || playerState.current?.trackId || currentTrackId
  const activeUpdatedAt =
    currentItem?.song?.updatedAt ||
    playerState.current?.song?.updatedAt ||
    playerState.current?.updatedAt
  const isRadio = Boolean(
    currentItem?.isRadio || playerState.current?.isRadio || false,
  )

  // While on, songs play through the gapless engine, which applies ReplayGain itself.
  const gapless = useGaplessPlayback({
    audioInstance,
    playerState,
    gainInfo,
    enabled: gaplessEnabled && !(djMode && isDjSupported()),
  })
  // Called after useGaplessPlayback: switching between the two, its effects must run after the other's.
  const djStatus = useDjPlayback({
    audioInstance,
    playerState,
    enabled: djMode,
    explain: debugMode,
  })
  const dj = djStatus.active

  const { toolbarLyricsProps, desktopLyricsProps, openLyrics, closeLyrics } =
    usePlayerLyrics({
      trackId: activeTrackId,
      trackUpdatedAt: activeUpdatedAt,
      isRadio,
      audioInstance,
      isDesktop,
      obscuredByQueue: false,
      translate,
    })

  const handleCloseDrawer = useCallback(() => {
    setDesktopDrawerTab(null)
    closeLyrics()
  }, [closeLyrics])

  const handleSelectDrawerTab = useCallback(
    (tab) => {
      if (tab === 'lyrics') {
        if (isRadio || !activeTrackId) return
        setDesktopDrawerTab('lyrics')
        openLyrics()
      } else if (tab === 'queue') {
        setDesktopDrawerTab('queue')
        closeLyrics()
      } else {
        handleCloseDrawer()
      }
    },
    [activeTrackId, closeLyrics, handleCloseDrawer, isRadio, openLyrics],
  )

  const handleToggleDesktopLyrics = useCallback(() => {
    if (desktopDrawerTab === 'lyrics') {
      handleCloseDrawer()
    } else {
      handleSelectDrawerTab('lyrics')
    }
  }, [desktopDrawerTab, handleCloseDrawer, handleSelectDrawerTab])

  const handleToggleQueueDrawer = useCallback(() => {
    if (desktopDrawerTab === 'queue') {
      handleCloseDrawer()
    } else {
      handleSelectDrawerTab('queue')
    }
  }, [desktopDrawerTab, handleCloseDrawer, handleSelectDrawerTab])

  // If radio starts while the lyrics tab is open, move smoothly to queue.
  useEffect(() => {
    if (isRadio && desktopDrawerTab === 'lyrics') {
      setDesktopDrawerTab('queue')
      closeLyrics()
    }
  }, [closeLyrics, desktopDrawerTab, isRadio])

  const handleClosePlayer = useCallback(() => {
    if (currentTrackId && !playerStateRef.current?.current?.isRadio) {
      subsonic.reportPlayback(
        currentTrackId,
        lastPositionMsRef.current,
        'stopped',
      )
    }
    setHeartbeatTrackId(null)
    setCurrentTrackId(null)
    setStageOpen(false)
    handleCloseDrawer()
    dispatch(clearQueue())
  }, [currentTrackId, dispatch, handleCloseDrawer])

  const handleCloseStage = useCallback(() => {
    setStageOpen(false)
    if (desktopDrawerTab !== 'lyrics') {
      closeLyrics()
    }
    stageButtonRef.current?.focus?.()
  }, [closeLyrics, desktopDrawerTab])

  useEffect(() => {
    if (!visible || !isDesktop) {
      setStageOpen(false)
    }
  }, [isDesktop, visible])

  const handleSaveQueue = useCallback(() => {
    dispatch(openSaveQueueDialog())
  }, [dispatch])

  const handleCoverClick = useCallback((item) => {
    if (item?.song?.albumId) {
      window.location.href = `#/album/${item.song.albumId}/show`
    }
  }, [])

  const desktopQueueProps = useMemo(
    () => ({
      visible: visible && isDesktop && desktopDrawerTab === 'queue',
      activeTab: desktopDrawerTab || 'lyrics',
      onSelectTab: handleSelectDrawerTab,
      onCloseDrawer: handleCloseDrawer,
      lyricsDisabled: isRadio || !activeTrackId,
      returnFocusRef: queueToggleRef,
      queue: controller.queue,
      activeIndex: controller.activeIndex,
      isPlaying: controller.isPlaying,
      isRadio,
      onPlayTrackAt: controller.playTrackAt,
      onTogglePlay: controller.togglePlay,
      onRemoveTrack: controller.removeFromQueue,
      onReorderQueue: controller.reorderQueue,
      onSaveQueue: handleSaveQueue,
      onClearQueue: handleClosePlayer,
      coverPalette,
      djStatus,
      labels: {
        title: translate('player.playListsText'),
        close: translate('player.closeText'),
        empty: translate('player.notContentText'),
        clearQueue: translate('player.removeAudioListsText'),
        deleteTrack: (name) => translate('player.clickToDeleteText', { name }),
      },
    }),
    [
      activeTrackId,
      controller.activeIndex,
      controller.isPlaying,
      controller.playTrackAt,
      controller.queue,
      controller.removeFromQueue,
      controller.reorderQueue,
      controller.togglePlay,
      coverPalette,
      desktopDrawerTab,
      djStatus,
      handleCloseDrawer,
      handleClosePlayer,
      handleSaveQueue,
      handleSelectDrawerTab,
      isDesktop,
      isRadio,
      translate,
      visible,
    ],
  )

  const publishedLyricsProps = useMemo(
    () => ({
      ...desktopLyricsProps,
      visible: desktopDrawerTab === 'lyrics',
    }),
    [desktopDrawerTab, desktopLyricsProps],
  )

  useEffect(() => {
    if (!isDesktop || !visible || stageOpen) {
      setDesktopLyricsProps(null)
      setDesktopQueueProps(null)
      return undefined
    }

    setDesktopLyricsProps(publishedLyricsProps)
    setDesktopQueueProps(desktopQueueProps)
    return () => {
      setDesktopLyricsProps(null)
      setDesktopQueueProps(null)
    }
  }, [
    desktopQueueProps,
    isDesktop,
    publishedLyricsProps,
    setDesktopLyricsProps,
    setDesktopQueueProps,
    stageOpen,
    visible,
  ])

  useEffect(() => {
    if (
      context === null &&
      audioInstance &&
      gapless === false &&
      !dj &&
      config.enableReplayGain &&
      'AudioContext' in window &&
      (gainInfo.gainMode === 'album' || gainInfo.gainMode === 'track')
    ) {
      const ctx = new AudioContext()
      // we need this to support radios in firefox
      audioInstance.crossOrigin = 'anonymous'
      const source = ctx.createMediaElementSource(audioInstance)
      const gain = ctx.createGain()

      source.connect(gain)
      gain.connect(ctx.destination)

      setContext(ctx)
      setGainNode(gain)
    }
  }, [audioInstance, context, gainInfo.gainMode, gapless, dj])

  useEffect(() => {
    if (gainNode) {
      const current = playerState.current || {}
      const song = current.song || {}

      const numericGain = calculateGain(gainInfo, song)
      gainNode.gain.setValueAtTime(numericGain, context.currentTime)
    }
  }, [audioInstance, context, gainNode, playerState, gainInfo])

  useEffect(() => {
    const handleBeforeUnload = (e) => {
      if (playerState.current?.uuid && audioInstance && !audioInstance.paused) {
        e.preventDefault()
        e.returnValue = ''
      }
    }

    const handlePageHide = () => {
      if (currentTrackIdRef.current && !playerState.current?.isRadio) {
        stoppedRef.current = true
        try {
          subsonic.reportPlaybackKeepalive(
            currentTrackIdRef.current,
            lastPositionMsRef.current,
            'stopped',
          )
        } catch {
          // fetch/sendBeacon may throw; ignore
        }
      }
    }

    window.addEventListener('beforeunload', handleBeforeUnload)
    window.addEventListener('pagehide', handlePageHide)
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload)
      window.removeEventListener('pagehide', handlePageHide)
    }
  }, [playerState, audioInstance])

  if (!visible) {
    document.title = 'Navidrome'
  }

  const handlers = useMemo(
    () => keyHandlers(audioInstance, playerState),
    [audioInstance, playerState],
  )

  // Report every seek (including programmatic ones such as restartCurrentOnPrev).
  // Debounce coalesces drag bursts into one report at the final position.
  useEffect(() => {
    if (!audioInstance) return undefined
    let timer = null
    const flush = () => {
      timer = null
      if (
        !currentTrackIdRef.current ||
        playerStateRef.current?.current?.isRadio
      ) {
        return
      }
      const posMs = Math.floor((audioInstance.currentTime || 0) * 1000)
      const state = audioInstance.paused ? 'paused' : 'playing'
      subsonic.reportPlayback(currentTrackIdRef.current, posMs, state)
    }
    const handleSeeked = () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(flush, 250)
    }
    audioInstance.addEventListener('seeked', handleSeeked)
    return () => {
      if (timer) clearTimeout(timer)
      audioInstance.removeEventListener('seeked', handleSeeked)
    }
  }, [audioInstance])

  const desktopToolbarLyricsProps = useMemo(
    () => ({
      ...toolbarLyricsProps,
      lyricsActive: desktopDrawerTab === 'lyrics',
      onToggleLyrics: handleToggleDesktopLyrics,
    }),
    [desktopDrawerTab, handleToggleDesktopLyrics, toolbarLyricsProps],
  )

  const muiTheme = useMemo(() => createMuiTheme(theme), [theme])

  return (
    <ThemeProvider theme={muiTheme}>
      <audio
        ref={controller.audioRef}
        preload="metadata"
        style={{ display: 'none' }}
        data-testid="nd-audio-element"
      />
      {visible &&
        (isDesktop ? (
          <PlayerBar
            currentItem={currentItem}
            queueLength={controller.queue.length}
            isPlaying={controller.isPlaying}
            isLoading={controller.isLoading}
            currentTime={controller.currentTime}
            duration={controller.duration}
            buffered={controller.buffered}
            volume={controller.volume}
            muted={controller.muted}
            canGoPrev={controller.canGoPrev}
            canGoNext={controller.canGoNext}
            gainInfo={gainInfo}
            onTogglePlay={controller.togglePlay}
            onPrev={controller.playPrev}
            onNext={controller.playNext}
            onSeek={controller.seek}
            onVolumeChange={controller.setSliderVolume}
            onToggleMute={controller.toggleMute}
            onCoverClick={handleCoverClick}
            onClosePlayer={handleClosePlayer}
            toolbarLyricsProps={desktopToolbarLyricsProps}
            queueDrawerActive={desktopDrawerTab === 'queue'}
            onToggleQueueDrawer={handleToggleQueueDrawer}
            queueToggleRef={queueToggleRef}
            onOpenStage={() => setStageOpen(true)}
            stageButtonRef={stageButtonRef}
            coverPalette={coverPalette}
            djStatus={djStatus}
          />
        ) : (
          <MobilePlayer
            currentItem={currentItem}
            queue={controller.queue}
            activeIndex={controller.activeIndex}
            isPlaying={controller.isPlaying}
            isLoading={controller.isLoading}
            currentTime={controller.currentTime}
            duration={controller.duration}
            buffered={controller.buffered}
            canGoPrev={controller.canGoPrev}
            canGoNext={controller.canGoNext}
            gainInfo={gainInfo}
            onTogglePlay={controller.togglePlay}
            onPrev={controller.playPrev}
            onNext={controller.playNext}
            onSeek={controller.seek}
            onPlayTrackAt={controller.playTrackAt}
            onRemoveTrack={controller.removeFromQueue}
            onReorderQueue={controller.reorderQueue}
            onCoverClick={handleCoverClick}
            onClosePlayer={handleClosePlayer}
            lyricsProps={desktopLyricsProps}
            onOpenLyrics={openLyrics}
            onCloseLyrics={closeLyrics}
            coverPalette={coverPalette}
            djStatus={djStatus}
          />
        ))}
      {visible && isDesktop && (
        <NowPlayingStage
          open={stageOpen}
          onClose={handleCloseStage}
          currentItem={currentItem}
          queue={controller.queue}
          activeIndex={controller.activeIndex}
          isPlaying={controller.isPlaying}
          isLoading={controller.isLoading}
          currentTime={controller.currentTime}
          duration={controller.duration}
          buffered={controller.buffered}
          volume={controller.volume}
          muted={controller.muted}
          canGoPrev={controller.canGoPrev}
          canGoNext={controller.canGoNext}
          gainInfo={gainInfo}
          coverPalette={coverPalette}
          djStatus={djStatus}
          onTogglePlay={controller.togglePlay}
          onPrev={controller.playPrev}
          onNext={controller.playNext}
          onSeek={controller.seek}
          onVolumeChange={controller.setSliderVolume}
          onToggleMute={controller.toggleMute}
          onPlayTrackAt={controller.playTrackAt}
          onRemoveTrack={controller.removeFromQueue}
          onReorderQueue={controller.reorderQueue}
          onSaveQueue={handleSaveQueue}
          onClearQueue={handleClosePlayer}
          onCoverClick={handleCoverClick}
          lyricsProps={desktopLyricsProps}
          onOpenLyrics={openLyrics}
        />
      )}
      <GlobalHotKeys handlers={handlers} keyMap={keyMap} allowChanges />
    </ThemeProvider>
  )
}

export { Player }
