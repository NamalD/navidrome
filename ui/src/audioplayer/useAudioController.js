import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

const RESTART_THRESHOLD_SECONDS = 3

const clamp01 = (value) => {
  const num = Number(value)
  if (!Number.isFinite(num)) return 0
  return Math.min(1, Math.max(0, num))
}

const getBufferedFraction = (audio, duration) => {
  if (!audio || !Number.isFinite(duration) || duration <= 0) return 0
  try {
    const { buffered } = audio
    if (!buffered || buffered.length === 0) return 0
    const end = buffered.end(buffered.length - 1)
    return clamp01(end / duration)
  } catch {
    return 0
  }
}

const resolveItemDuration = (item, audio) => {
  const audioDur = audio?.duration
  if (Number.isFinite(audioDur) && audioDur > 0) return audioDur
  const metaDur = item?.duration ?? item?.song?.duration
  if (Number.isFinite(metaDur) && metaDur > 0) return metaDur
  return 0
}

const buildAudioInfo = (item, audio, overrides = {}) => {
  const volume = audio ? Math.sqrt(clamp01(audio.volume)) : 1
  const currentTime =
    audio && Number.isFinite(audio.currentTime) ? audio.currentTime : 0
  const duration = resolveItemDuration(item, audio)
  return {
    ...item,
    currentTime,
    duration,
    volume,
    paused: audio ? audio.paused : true,
    ended: audio ? audio.ended : false,
    ...overrides,
  }
}

export const useAudioController = ({
  playerState,
  isMobilePlayer = false,
  onAudioPlay,
  onAudioPause,
  onAudioEnded,
  onAudioProgress,
  onAudioPlayTrackChange,
  onAudioError,
  onVolumeChange,
  onSyncQueue,
}) => {
  const [audioInstance, setAudioInstance] = useState(null)
  const audioRef = useCallback((node) => {
    setAudioInstance(node || null)
  }, [])

  const queue = useMemo(
    () => (Array.isArray(playerState?.queue) ? playerState.queue : []),
    [playerState?.queue],
  )
  const mode = playerState?.mode || 'order'
  const playIndex = playerState?.playIndex
  const savedPlayIndex = playerState?.savedPlayIndex
  const currentUuid = playerState?.current?.uuid
  const clearFlag = playerState?.clear
  const autoPlayFlag = playerState?.autoPlay

  const [activeUuid, setActiveUuid] = useState(null)
  const [isPlaying, setIsPlaying] = useState(false)
  const [isLoading, setIsLoading] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [buffered, setBuffered] = useState(0)
  const [volume, setVolumeState] = useState(() =>
    isMobilePlayer ? 1 : clamp01(playerState?.volume ?? 1),
  )
  const [muted, setMuted] = useState(false)

  const latestRef = useRef({})
  const loadedUuidRef = useRef(null)
  const loadedSrcRef = useRef(null)
  const loadTokenRef = useRef(0)
  const lastIndexRef = useRef(0)
  const activeItemRef = useRef(null)
  const isPlayingRef = useRef(false)
  const appliedCommandRef = useRef({ queue: null, playIndex: undefined })

  const activeIndex = useMemo(() => {
    if (queue.length === 0) return -1
    if (activeUuid) {
      const idx = queue.findIndex((item) => item.uuid === activeUuid)
      if (idx >= 0) return idx
    }
    if (playIndex != null && queue[playIndex]) {
      return playIndex
    }
    if (currentUuid) {
      const idx = queue.findIndex((item) => item.uuid === currentUuid)
      if (idx >= 0) return idx
    }
    if (
      savedPlayIndex != null &&
      savedPlayIndex >= 0 &&
      queue[savedPlayIndex]
    ) {
      return savedPlayIndex
    }
    return Math.min(Math.max(0, lastIndexRef.current), queue.length - 1)
  }, [queue, playIndex, currentUuid, savedPlayIndex, activeUuid])

  const currentItem = activeIndex >= 0 ? queue[activeIndex] : null
  activeItemRef.current = currentItem
  isPlayingRef.current = isPlaying
  if (activeIndex >= 0) {
    lastIndexRef.current = activeIndex
  }

  latestRef.current = {
    queue,
    mode,
    activeIndex,
    currentItem,
    isMobilePlayer,
    onAudioPlay,
    onAudioPause,
    onAudioEnded,
    onAudioProgress,
    onAudioPlayTrackChange,
    onAudioError,
    onVolumeChange,
    onSyncQueue,
  }

  const loadItem = useCallback(
    async (item, { shouldPlay = true, forceReload = false } = {}) => {
      const audio = audioInstance
      if (!audio) return
      if (!item) {
        loadTokenRef.current += 1
        loadedUuidRef.current = null
        loadedSrcRef.current = null
        audio.pause()
        audio.removeAttribute('src')
        audio.load()
        setIsPlaying(false)
        setIsLoading(false)
        setCurrentTime(0)
        setDuration(0)
        setBuffered(0)
        return
      }

      if (
        !forceReload &&
        loadedUuidRef.current === item.uuid &&
        loadedSrcRef.current
      ) {
        if (shouldPlay && audio.paused) {
          audio.play().catch(() => {})
        }
        return
      }

      const token = ++loadTokenRef.current
      const previousUuid = loadedUuidRef.current
      if (previousUuid && previousUuid !== item.uuid) {
        latestRef.current.onAudioPlayTrackChange?.()
      }

      setActiveUuid(item.uuid)
      setCurrentTime(0)
      setDuration(resolveItemDuration(item, null))
      setBuffered(0)
      setIsLoading(true)

      let resolvedSrc
      try {
        resolvedSrc =
          typeof item.musicSrc === 'function'
            ? await item.musicSrc()
            : item.musicSrc
      } catch (err) {
        if (loadTokenRef.current !== token) return
        setIsLoading(false)
        latestRef.current.onAudioError?.(
          err,
          item.uuid,
          latestRef.current.queue,
          buildAudioInfo(item, audio),
        )
        return
      }

      if (loadTokenRef.current !== token) return
      if (!resolvedSrc) {
        setIsLoading(false)
        return
      }

      loadedUuidRef.current = item.uuid
      loadedSrcRef.current = resolvedSrc
      audio.src = resolvedSrc
      audio.load()

      if (shouldPlay) {
        try {
          await audio.play()
        } catch {
          // Autoplay may be blocked by browser policy; user can click play.
          if (loadTokenRef.current === token) {
            setIsLoading(false)
            setIsPlaying(false)
          }
        }
      } else {
        setIsLoading(false)
        setIsPlaying(false)
      }
    },
    [audioInstance],
  )

  const playTrackAt = useCallback(
    (index, { shouldPlay = true } = {}) => {
      const { queue: q } = latestRef.current
      if (index < 0 || index >= q.length) return
      const target = q[index]
      setActiveUuid(target.uuid)
      loadItem(target, { shouldPlay, forceReload: true })
    },
    [loadItem],
  )

  const playNext = useCallback(() => {
    const { queue: q, activeIndex: idx, mode: m } = latestRef.current
    if (q.length === 0) return
    if (m === 'shufflePlay' && q.length > 1) {
      let nextIdx = idx
      while (nextIdx === idx) {
        nextIdx = Math.floor(Math.random() * q.length)
      }
      playTrackAt(nextIdx, { shouldPlay: true })
      return
    }
    if (idx + 1 < q.length) {
      playTrackAt(idx + 1, { shouldPlay: true })
    } else if (m === 'orderLoop') {
      playTrackAt(0, { shouldPlay: true })
    }
  }, [playTrackAt])

  const playPrev = useCallback(() => {
    const audio = audioInstance
    const {
      queue: q,
      activeIndex: idx,
      currentItem: item,
      mode: m,
    } = latestRef.current
    if (q.length === 0) return

    if (
      audio &&
      !item?.isRadio &&
      Number.isFinite(audio.currentTime) &&
      audio.currentTime > RESTART_THRESHOLD_SECONDS
    ) {
      audio.currentTime = 0
      setCurrentTime(0)
      if (audio.paused) {
        audio.play().catch(() => {})
      }
      return
    }

    if (idx > 0) {
      playTrackAt(idx - 1, { shouldPlay: true })
    } else if (m === 'orderLoop' && q.length > 1) {
      playTrackAt(q.length - 1, { shouldPlay: true })
    } else if (audio && !item?.isRadio) {
      audio.currentTime = 0
      setCurrentTime(0)
      if (audio.paused) {
        audio.play().catch(() => {})
      }
    }
  }, [audioInstance, playTrackAt])

  const togglePlay = useCallback(() => {
    const audio = audioInstance
    const item = activeItemRef.current
    if (!audio || !item) return
    if (!loadedSrcRef.current && item.musicSrc) {
      loadItem(item, { shouldPlay: true, forceReload: true })
      return
    }
    if (audio.paused || audio.ended) {
      if (audio.ended && !item.isRadio) {
        audio.currentTime = 0
      }
      audio.play().catch(() => {})
    } else {
      audio.pause()
    }
  }, [audioInstance, loadItem])

  const seek = useCallback(
    (seconds) => {
      const audio = audioInstance
      const item = activeItemRef.current
      if (!audio || !item || item.isRadio) return
      const maxDur = resolveItemDuration(item, audio)
      const clamped =
        maxDur > 0
          ? Math.min(Math.max(0, seconds), maxDur)
          : Math.max(0, seconds)
      audio.currentTime = clamped
      setCurrentTime(clamped)
    },
    [audioInstance],
  )

  const setSliderVolume = useCallback(
    (nextVolume) => {
      const v = clamp01(nextVolume)
      setVolumeState(v)
      if (audioInstance && !isMobilePlayer) {
        if (v > 0 && audioInstance.muted) {
          audioInstance.muted = false
          setMuted(false)
        }
        audioInstance.volume = v * v
      }
      latestRef.current.onVolumeChange?.(v)
    },
    [audioInstance, isMobilePlayer],
  )

  const toggleMute = useCallback(() => {
    if (!audioInstance || isMobilePlayer) return
    const nextMuted = !audioInstance.muted
    audioInstance.muted = nextMuted
    setMuted(nextMuted)
  }, [audioInstance, isMobilePlayer])

  const removeFromQueue = useCallback((uuid) => {
    const {
      queue: q,
      currentItem: item,
      activeIndex: idx,
      onSyncQueue: sync,
    } = latestRef.current
    const removeIdx = q.findIndex((entry) => entry.uuid === uuid)
    if (removeIdx < 0) return
    const nextQueue = q.filter((entry) => entry.uuid !== uuid)
    const removingCurrent = item?.uuid === uuid
    const nextInfo =
      removingCurrent && nextQueue.length > 0
        ? nextQueue[Math.min(removeIdx, nextQueue.length - 1)]
        : item || {}
    if (removingCurrent) {
      if (nextQueue.length === 0) {
        loadedUuidRef.current = null
        setActiveUuid(null)
      } else {
        const fallback = nextQueue[Math.min(idx, nextQueue.length - 1)]
        setActiveUuid(fallback.uuid)
      }
    }
    sync?.(nextInfo, nextQueue)
  }, [])

  const reorderQueue = useCallback((fromIndex, toIndex) => {
    const { queue: q, currentItem: item, onSyncQueue: sync } = latestRef.current
    if (
      fromIndex === toIndex ||
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= q.length ||
      toIndex >= q.length
    ) {
      return
    }
    const nextQueue = [...q]
    const [moved] = nextQueue.splice(fromIndex, 1)
    nextQueue.splice(toIndex, 0, moved)
    sync?.(item || {}, nextQueue)
  }, [])

  // Sync Redux queue / playIndex changes into the <audio> element.
  useEffect(() => {
    if (!audioInstance) return
    if (queue.length === 0) {
      if (loadedUuidRef.current !== null) {
        loadItem(null)
      }
      appliedCommandRef.current = { queue: null, playIndex: undefined }
      setActiveUuid(null)
      return
    }

    const explicitIndex = playIndex
    const isNewExplicitCommand =
      explicitIndex != null &&
      queue[explicitIndex] &&
      (appliedCommandRef.current.queue !== queue ||
        appliedCommandRef.current.playIndex !== explicitIndex)

    if (isNewExplicitCommand) {
      appliedCommandRef.current = { queue, playIndex: explicitIndex }
      const target = queue[explicitIndex]
      const shouldPlay =
        autoPlayFlag !== false &&
        (clearFlag ||
          explicitIndex === 0 ||
          target.uuid !== loadedUuidRef.current)
      const needsLoad =
        target.uuid !== loadedUuidRef.current ||
        !loadedSrcRef.current ||
        (typeof target.musicSrc === 'string' &&
          target.musicSrc &&
          target.musicSrc !== loadedSrcRef.current)
      if (needsLoad && target.musicSrc) {
        loadItem(target, { shouldPlay, forceReload: true })
      } else if (shouldPlay && audioInstance.paused && target.musicSrc) {
        loadItem(target, { shouldPlay: true })
      }
      return
    }

    // No new explicit switch: keep the currently loaded track if it is still in queue.
    if (
      loadedUuidRef.current &&
      loadedSrcRef.current &&
      queue.some((i) => i.uuid === loadedUuidRef.current)
    ) {
      return
    }

    // Initial load or current track was removed from queue.
    const fallback = currentItem || queue[0]
    if (fallback && fallback.musicSrc) {
      const shouldPlay =
        autoPlayFlag !== false &&
        (loadedUuidRef.current === null || isPlayingRef.current)
      loadItem(fallback, { shouldPlay })
    }
  }, [
    audioInstance,
    queue,
    playIndex,
    clearFlag,
    autoPlayFlag,
    currentItem,
    loadItem,
  ])

  // Apply initial & mobile volume to <audio> when mounted.
  useEffect(() => {
    if (!audioInstance) return
    if (isMobilePlayer) {
      audioInstance.volume = 1
      setVolumeState(1)
    } else {
      const initialVol = clamp01(playerState?.volume ?? 1)
      audioInstance.volume = initialVol * initialVol
      setVolumeState(initialVol)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audioInstance, isMobilePlayer])

  // Expose helper methods on the <audio> element so GlobalHotKeys (keyHandlers.jsx) works unchanged.
  useEffect(() => {
    if (!audioInstance) return undefined
    audioInstance.togglePlay = togglePlay
    audioInstance.playNext = playNext
    audioInstance.playPrev = playPrev
    return () => {
      delete audioInstance.togglePlay
      delete audioInstance.playNext
      delete audioInstance.playPrev
    }
  }, [audioInstance, togglePlay, playNext, playPrev])

  // Wire standard HTMLMediaElement events (also emitted by gapless/DJ mediaFacade).
  useEffect(() => {
    if (!audioInstance) return undefined

    const handleLoadStart = () => setIsLoading(true)
    const handleCanPlay = () => setIsLoading(false)
    const handleWaiting = () => setIsLoading(true)

    const handleLoadedMetadata = () => {
      const item = activeItemRef.current
      const dur = resolveItemDuration(item, audioInstance)
      setDuration(dur)
      setBuffered(getBufferedFraction(audioInstance, dur))
    }

    const handleDurationChange = () => {
      const item = activeItemRef.current
      const dur = resolveItemDuration(item, audioInstance)
      setDuration(dur)
      setBuffered(getBufferedFraction(audioInstance, dur))
    }

    const handleProgress = () => {
      const item = activeItemRef.current
      const dur = resolveItemDuration(item, audioInstance)
      setBuffered(getBufferedFraction(audioInstance, dur))
    }

    const handleTimeUpdate = () => {
      const item = activeItemRef.current
      const now = Number.isFinite(audioInstance.currentTime)
        ? audioInstance.currentTime
        : 0
      const dur = resolveItemDuration(item, audioInstance)
      setCurrentTime(now)
      if (dur > 0) setDuration(dur)
      if (item) {
        latestRef.current.onAudioProgress?.(
          buildAudioInfo(item, audioInstance, {
            currentTime: now,
            duration: dur,
          }),
        )
      }
    }

    const handlePlay = () => {
      setIsPlaying(true)
      const item = activeItemRef.current
      if (item) {
        latestRef.current.onAudioPlay?.(
          buildAudioInfo(item, audioInstance, { paused: false, ended: false }),
        )
      }
    }

    const handlePlaying = () => {
      setIsPlaying(true)
      setIsLoading(false)
    }

    const handlePause = () => {
      setIsPlaying(false)
      const item = activeItemRef.current
      if (item && !audioInstance.ended) {
        latestRef.current.onAudioPause?.(
          buildAudioInfo(item, audioInstance, { paused: true }),
        )
      }
    }

    const handleEnded = () => {
      setIsPlaying(false)
      const {
        queue: q,
        activeIndex: idx,
        mode: m,
        onAudioEnded: reportEnded,
      } = latestRef.current
      const item = activeItemRef.current
      if (item) {
        reportEnded?.(
          item.uuid,
          q,
          buildAudioInfo(item, audioInstance, { paused: true, ended: true }),
        )
      }

      if (q.length === 0) return

      if (m === 'singleLoop') {
        audioInstance.currentTime = 0
        audioInstance.play().catch(() => {})
        return
      }

      if (m === 'shufflePlay' && q.length > 1) {
        let nextIdx = idx
        while (nextIdx === idx) {
          nextIdx = Math.floor(Math.random() * q.length)
        }
        playTrackAt(nextIdx, { shouldPlay: true })
        return
      }

      if (idx + 1 < q.length) {
        playTrackAt(idx + 1, { shouldPlay: true })
      } else if (m === 'orderLoop') {
        playTrackAt(0, { shouldPlay: true })
      }
    }

    const handleVolumeChange = () => {
      const sliderVal = Math.sqrt(clamp01(audioInstance.volume))
      setVolumeState(sliderVal)
      setMuted(Boolean(audioInstance.muted))
      latestRef.current.onVolumeChange?.(sliderVal)
    }

    const handleError = (event) => {
      setIsLoading(false)
      setIsPlaying(false)
      const item = activeItemRef.current
      if (item) {
        latestRef.current.onAudioError?.(
          audioInstance.error || event,
          item.uuid,
          latestRef.current.queue,
          buildAudioInfo(item, audioInstance),
        )
      }
    }

    audioInstance.addEventListener('loadstart', handleLoadStart)
    audioInstance.addEventListener('canplay', handleCanPlay)
    audioInstance.addEventListener('waiting', handleWaiting)
    audioInstance.addEventListener('loadedmetadata', handleLoadedMetadata)
    audioInstance.addEventListener('durationchange', handleDurationChange)
    audioInstance.addEventListener('progress', handleProgress)
    audioInstance.addEventListener('timeupdate', handleTimeUpdate)
    audioInstance.addEventListener('play', handlePlay)
    audioInstance.addEventListener('playing', handlePlaying)
    audioInstance.addEventListener('pause', handlePause)
    audioInstance.addEventListener('ended', handleEnded)
    audioInstance.addEventListener('volumechange', handleVolumeChange)
    audioInstance.addEventListener('error', handleError)

    return () => {
      audioInstance.removeEventListener('loadstart', handleLoadStart)
      audioInstance.removeEventListener('canplay', handleCanPlay)
      audioInstance.removeEventListener('waiting', handleWaiting)
      audioInstance.removeEventListener('loadedmetadata', handleLoadedMetadata)
      audioInstance.removeEventListener('durationchange', handleDurationChange)
      audioInstance.removeEventListener('progress', handleProgress)
      audioInstance.removeEventListener('timeupdate', handleTimeUpdate)
      audioInstance.removeEventListener('play', handlePlay)
      audioInstance.removeEventListener('playing', handlePlaying)
      audioInstance.removeEventListener('pause', handlePause)
      audioInstance.removeEventListener('ended', handleEnded)
      audioInstance.removeEventListener('volumechange', handleVolumeChange)
      audioInstance.removeEventListener('error', handleError)
    }
  }, [audioInstance, playTrackAt])

  // Media Session API integration for OS lock-screen / media keys.
  useEffect(() => {
    if (
      typeof navigator === 'undefined' ||
      !('mediaSession' in navigator) ||
      !currentItem ||
      currentItem.isRadio
    ) {
      return undefined
    }

    const ms = navigator.mediaSession
    if (typeof window !== 'undefined' && 'MediaMetadata' in window) {
      try {
        ms.metadata = new window.MediaMetadata({
          title: currentItem.song?.title || currentItem.name || '',
          artist: currentItem.song?.artist || currentItem.singer || '',
          album: currentItem.song?.album || '',
          artwork: currentItem.cover
            ? [{ src: currentItem.cover, sizes: '300x300', type: 'image/jpeg' }]
            : [],
        })
      } catch {
        // Ignore MediaMetadata errors in constrained environments.
      }
    }

    const safeSetHandler = (action, handler) => {
      try {
        ms.setActionHandler(action, handler)
      } catch {
        // Action unsupported by this browser.
      }
    }

    safeSetHandler('play', () => audioInstance?.play().catch(() => {}))
    safeSetHandler('pause', () => audioInstance?.pause())
    safeSetHandler('previoustrack', playPrev)
    safeSetHandler('nexttrack', playNext)
    safeSetHandler('seekto', (details) => {
      if (details?.seekTime != null) seek(details.seekTime)
    })

    return () => {
      safeSetHandler('play', null)
      safeSetHandler('pause', null)
      safeSetHandler('previoustrack', null)
      safeSetHandler('nexttrack', null)
      safeSetHandler('seekto', null)
    }
  }, [audioInstance, currentItem, playNext, playPrev, seek])

  useEffect(() => {
    if (
      typeof navigator === 'undefined' ||
      !('mediaSession' in navigator) ||
      !currentItem ||
      currentItem.isRadio
    ) {
      return
    }
    const ms = navigator.mediaSession
    try {
      ms.playbackState = isPlaying ? 'playing' : 'paused'
      if (
        typeof ms.setPositionState === 'function' &&
        Number.isFinite(duration) &&
        duration > 0
      ) {
        ms.setPositionState({
          duration,
          playbackRate: 1,
          position: Math.min(Math.max(0, currentTime), duration),
        })
      }
    } catch {
      // Ignore position state errors during transitions.
    }
  }, [currentItem, isPlaying, currentTime, duration])

  const canGoPrev =
    queue.length > 0 &&
    (activeIndex > 0 ||
      mode === 'orderLoop' ||
      (!currentItem?.isRadio && currentTime > RESTART_THRESHOLD_SECONDS))
  const canGoNext =
    queue.length > 0 &&
    (activeIndex < queue.length - 1 ||
      mode === 'orderLoop' ||
      (mode === 'shufflePlay' && queue.length > 1))

  return {
    audioRef,
    audioInstance,
    queue,
    currentItem,
    activeIndex,
    isPlaying,
    isLoading,
    currentTime,
    duration,
    buffered,
    volume,
    muted,
    canGoPrev,
    canGoNext,
    togglePlay,
    playTrackAt,
    playNext,
    playPrev,
    seek,
    setSliderVolume,
    toggleMute,
    removeFromQueue,
    reorderQueue,
  }
}

export default useAudioController
