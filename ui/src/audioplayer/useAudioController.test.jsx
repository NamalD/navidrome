import React from 'react'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import useAudioController from './useAudioController'

const makeTrack = (id, overrides = {}) => ({
  uuid: `uuid-${id}`,
  trackId: `track-${id}`,
  name: `Song ${id}`,
  singer: `Artist ${id}`,
  duration: 200,
  musicSrc: `/stream/${id}`,
  song: {
    id: `track-${id}`,
    title: `Song ${id}`,
    artist: `Artist ${id}`,
    album: `Album ${id}`,
    duration: 200,
  },
  ...overrides,
})

const Harness = ({ options, onState }) => {
  const controller = useAudioController(options)
  onState(controller)
  return <audio ref={controller.audioRef} data-testid="test-audio" />
}

describe('useAudioController', () => {
  beforeEach(() => {
    vi.spyOn(window.HTMLMediaElement.prototype, 'play').mockImplementation(
      function () {
        Object.defineProperty(this, 'paused', {
          configurable: true,
          value: false,
        })
        this.dispatchEvent(new Event('play'))
        this.dispatchEvent(new Event('playing'))
        return Promise.resolve()
      },
    )
    vi.spyOn(window.HTMLMediaElement.prototype, 'pause').mockImplementation(
      function () {
        Object.defineProperty(this, 'paused', {
          configurable: true,
          value: true,
        })
        this.dispatchEvent(new Event('pause'))
      },
    )
    vi.spyOn(window.HTMLMediaElement.prototype, 'load').mockImplementation(
      () => {},
    )
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('loads an async musicSrc, plays, and attaches hotkey helpers to the audio element', async () => {
    const resolveSrc = vi.fn().mockResolvedValue('/stream/resolved-1')
    const onAudioPlay = vi.fn()
    let latest

    render(
      <Harness
        options={{
          playerState: {
            queue: [makeTrack(1, { musicSrc: resolveSrc }), makeTrack(2)],
            playIndex: 0,
            clear: true,
            volume: 1,
            mode: 'order',
          },
          onAudioPlay,
        }}
        onState={(c) => {
          latest = c
        }}
      />,
    )

    await waitFor(() => {
      expect(resolveSrc).toHaveBeenCalledTimes(1)
      expect(latest.isPlaying).toBe(true)
    })

    expect(latest.audioInstance.src).toContain('/stream/resolved-1')
    expect(typeof latest.audioInstance.togglePlay).toBe('function')
    expect(typeof latest.audioInstance.playNext).toBe('function')
    expect(typeof latest.audioInstance.playPrev).toBe('function')
    expect(onAudioPlay).toHaveBeenCalledTimes(1)
  })

  it('restarts current track on playPrev when past 3 seconds, else goes to previous track', async () => {
    let latest

    render(
      <Harness
        options={{
          playerState: {
            queue: [makeTrack(1), makeTrack(2)],
            playIndex: 1,
            clear: true,
            volume: 1,
            mode: 'order',
          },
        }}
        onState={(c) => {
          latest = c
        }}
      />,
    )

    await waitFor(() => expect(latest.currentItem?.trackId).toBe('track-2'))

    latest.audioInstance.currentTime = 12
    act(() => {
      latest.playPrev()
    })
    expect(latest.audioInstance.currentTime).toBe(0)
    expect(latest.currentItem?.trackId).toBe('track-2')

    act(() => {
      latest.playPrev()
    })
    await waitFor(() => expect(latest.currentItem?.trackId).toBe('track-1'))
  })

  it('advances on ended in order mode and loops back in orderLoop mode', async () => {
    let latest
    const queue = [makeTrack(1), makeTrack(2)]

    const { rerender } = render(
      <Harness
        options={{
          playerState: {
            queue,
            playIndex: 0,
            clear: true,
            volume: 1,
            mode: 'orderLoop',
          },
        }}
        onState={(c) => {
          latest = c
        }}
      />,
    )

    await waitFor(() => expect(latest.currentItem?.trackId).toBe('track-1'))

    act(() => {
      latest.audioInstance.dispatchEvent(new Event('ended'))
    })
    await waitFor(() => expect(latest.currentItem?.trackId).toBe('track-2'))

    rerender(
      <Harness
        options={{
          playerState: {
            queue,
            current: queue[1],
            volume: 1,
            mode: 'orderLoop',
          },
        }}
        onState={(c) => {
          latest = c
        }}
      />,
    )

    act(() => {
      latest.audioInstance.dispatchEvent(new Event('ended'))
    })
    await waitFor(() => expect(latest.currentItem?.trackId).toBe('track-1'))
  })

  it('reorders and removes queue entries via onSyncQueue', async () => {
    const onSyncQueue = vi.fn()
    let latest
    const queue = [makeTrack(1), makeTrack(2), makeTrack(3)]

    render(
      <Harness
        options={{
          playerState: {
            queue,
            playIndex: 0,
            clear: true,
            volume: 1,
            mode: 'order',
          },
          onSyncQueue,
        }}
        onState={(c) => {
          latest = c
        }}
      />,
    )

    await waitFor(() => expect(latest.currentItem?.trackId).toBe('track-1'))

    act(() => {
      latest.reorderQueue(2, 1)
    })
    expect(onSyncQueue).toHaveBeenLastCalledWith(
      expect.objectContaining({ uuid: 'uuid-1' }),
      [queue[0], queue[2], queue[1]],
    )

    act(() => {
      latest.removeFromQueue('uuid-2')
    })
    expect(onSyncQueue).toHaveBeenLastCalledWith(
      expect.objectContaining({ uuid: 'uuid-1' }),
      [queue[0], queue[2]],
    )
  })

  it('reloads a persisted track after refreshQueue restores musicSrc and plays when toggled', async () => {
    let latest
    const persisted = makeTrack(1, { musicSrc: undefined })

    const { rerender } = render(
      <Harness
        options={{
          playerState: {
            queue: [persisted],
            savedPlayIndex: 0,
            volume: 1,
            mode: 'order',
          },
        }}
        onState={(c) => {
          latest = c
        }}
      />,
    )

    expect(latest.audioInstance.getAttribute('src')).toBeNull()

    const refreshed = { ...persisted, musicSrc: '/stream/refreshed-1' }
    rerender(
      <Harness
        options={{
          playerState: {
            queue: [refreshed],
            playIndex: 0,
            savedPlayIndex: 0,
            clear: true,
            autoPlay: false,
            volume: 1,
            mode: 'order',
          },
        }}
        onState={(c) => {
          latest = c
        }}
      />,
    )

    await waitFor(() =>
      expect(latest.audioInstance.src).toContain('/stream/refreshed-1'),
    )
    expect(latest.isPlaying).toBe(false)

    act(() => {
      latest.togglePlay()
    })
    await waitFor(() => expect(latest.isPlaying).toBe(true))
  })

  it('starts playing immediately when a new track is played after refreshQueue', async () => {
    let latest
    const refreshed = makeTrack(1, { musicSrc: '/stream/refreshed-1' })

    const { rerender } = render(
      <Harness
        options={{
          playerState: {
            queue: [refreshed],
            playIndex: 0,
            savedPlayIndex: 0,
            clear: true,
            autoPlay: false,
            volume: 1,
            mode: 'order',
          },
        }}
        onState={(c) => {
          latest = c
        }}
      />,
    )

    await waitFor(() =>
      expect(latest.audioInstance.src).toContain('/stream/refreshed-1'),
    )
    expect(latest.isPlaying).toBe(false)

    const clicked = makeTrack(2, { musicSrc: '/stream/song-2' })
    rerender(
      <Harness
        options={{
          playerState: {
            queue: [clicked],
            playIndex: 0,
            savedPlayIndex: 0,
            clear: true,
            autoPlay: true,
            volume: 1,
            mode: 'order',
          },
        }}
        onState={(c) => {
          latest = c
        }}
      />,
    )

    await waitFor(() => {
      expect(latest.audioInstance.src).toContain('/stream/song-2')
      expect(latest.isPlaying).toBe(true)
    })
  })
})
