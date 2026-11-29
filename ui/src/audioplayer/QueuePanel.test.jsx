import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ThemeProvider, createTheme } from '@material-ui/core/styles'
import { afterEach, describe, expect, it, vi } from 'vitest'
import QueuePanel from './QueuePanel'

const theme = createTheme({ palette: { type: 'dark' } })

const sampleQueue = [
  {
    uuid: 'u-1',
    trackId: 't-1',
    name: 'First Track',
    singer: 'Artist A',
    duration: 180,
    cover: '/cover-1.jpg',
    song: { title: 'First Track', artist: 'Artist A', duration: 180 },
  },
  {
    uuid: 'u-2',
    trackId: 't-2',
    name: 'Second Track',
    singer: 'Artist B',
    duration: 215,
    cover: '/cover-2.jpg',
    song: { title: 'Second Track', artist: 'Artist B', duration: 215 },
  },
]

const renderQueue = (props) =>
  render(
    <ThemeProvider theme={theme}>
      <QueuePanel {...props} />
    </ThemeProvider>,
  )

describe('<QueuePanel />', () => {
  afterEach(cleanup)

  it('renders tracks, marks the active item, and plays or toggles on click', () => {
    const onPlayTrackAt = vi.fn()
    const onTogglePlay = vi.fn()

    renderQueue({
      queue: sampleQueue,
      activeIndex: 0,
      isPlaying: true,
      onPlayTrackAt,
      onTogglePlay,
    })

    expect(screen.getByTestId('queue-count')).toHaveTextContent('2 tracks')
    expect(screen.getByTestId('queue-item-0')).toHaveAttribute(
      'data-active',
      'true',
    )
    expect(screen.getByTestId('equalizer-bars')).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('queue-item-0'))
    expect(onTogglePlay).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByTestId('queue-item-1'))
    expect(onPlayTrackAt).toHaveBeenCalledWith(1)
  })

  it('removes a track without triggering row playback', () => {
    const onPlayTrackAt = vi.fn()
    const onRemoveTrack = vi.fn()

    renderQueue({
      queue: sampleQueue,
      activeIndex: 0,
      onPlayTrackAt,
      onRemoveTrack,
    })

    fireEvent.click(screen.getByTestId('queue-remove-1'))
    expect(onRemoveTrack).toHaveBeenCalledWith('u-2')
    expect(onPlayTrackAt).not.toHaveBeenCalled()
  })

  it('triggers save and clear queue actions', () => {
    const onSaveQueue = vi.fn()
    const onClearQueue = vi.fn()

    renderQueue({
      queue: sampleQueue,
      activeIndex: 0,
      onSaveQueue,
      onClearQueue,
    })

    fireEvent.click(screen.getByTestId('queue-save-button'))
    expect(onSaveQueue).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByTestId('queue-clear-button'))
    expect(onClearQueue).toHaveBeenCalledTimes(1)
  })

  it('shows empty state when queue has no items', () => {
    renderQueue({ queue: [], labels: { empty: 'Queue is empty' } })
    expect(screen.getByText('Queue is empty')).toBeInTheDocument()
  })
})
