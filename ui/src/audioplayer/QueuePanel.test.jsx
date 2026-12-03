import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ThemeProvider, createTheme } from '@material-ui/core/styles'
import { afterEach, describe, expect, it, vi } from 'vitest'
import QueuePanel from './QueuePanel'

vi.mock('../common/SongContextMenu', () => ({
  SongContextMenu: ({ record, anchorPosition, onClose }) => (
    <div
      data-testid="queue-song-context-menu"
      data-song-id={record?.id}
      data-left={anchorPosition?.left}
      data-top={anchorPosition?.top}
    >
      <button onClick={onClose}>Close menu</button>
    </div>
  ),
}))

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

  it('shows Smart DJ Order action and multi-track upcoming transition badges', () => {
    const smartOrderQueue = vi.fn()
    const threeTracks = [
      ...sampleQueue,
      {
        uuid: 'u-3',
        trackId: 't-3',
        name: 'Third Track',
        singer: 'Artist C',
        duration: 200,
        cover: '/cover-3.jpg',
        song: { title: 'Third Track', artist: 'Artist C', duration: 200 },
      },
    ]
    const plans = {
      't-1>t-2': { transition: { type: 'filter', bars: 8 } },
      't-2>t-3': { transition: { type: 'reverb' } },
    }

    renderQueue({
      queue: threeTracks,
      activeIndex: 0,
      djStatus: {
        active: true,
        smartOrderQueue,
        planForPair: (a, b) => plans[`${a}>${b}`] || null,
      },
    })

    expect(screen.getByText('DJ · Filter sweep · 8 bars')).toBeInTheDocument()
    expect(screen.getByText('DJ · Reverb wash')).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('queue-smart-dj-order-button'))
    expect(smartOrderQueue).toHaveBeenCalledTimes(1)
  })

  it('offers a Rate button on songs the DJ mixed into, without playing the row', () => {
    const onPlayTrackAt = vi.fn()
    renderQueue({
      queue: sampleQueue,
      activeIndex: 1,
      onPlayTrackAt,
      djStatus: {
        active: true,
        feedbackFor: () => null,
        rateMix: vi.fn(),
        commentMix: vi.fn(),
      },
    })
    // Only the playing song has a song before it; the first song wasn't mixed into.
    const buttons = screen.getAllByTestId('dj-feedback-open')
    expect(buttons).toHaveLength(1)
    fireEvent.click(buttons[0])
    expect(onPlayTrackAt).not.toHaveBeenCalled()
    expect(screen.getByTestId('dj-feedback-popover')).toBeInTheDocument()
  })

  it('shows empty state when queue has no items', () => {
    renderQueue({ queue: [], labels: { empty: 'Queue is empty' } })
    expect(screen.getByText('Queue is empty')).toBeInTheDocument()
  })

  it('opens the song context menu on track right-click and ignores radio items', () => {
    renderQueue({
      queue: [
        ...sampleQueue,
        {
          uuid: 'u-r',
          trackId: 'r-1',
          name: 'Live FM',
          isRadio: true,
        },
      ],
      activeIndex: 0,
    })

    fireEvent.contextMenu(screen.getByTestId('queue-item-1'), {
      clientX: 210,
      clientY: 310,
    })
    const menu = screen.getByTestId('queue-song-context-menu')
    expect(menu).toHaveAttribute('data-song-id', 't-2')
    expect(menu).toHaveAttribute('data-left', '210')
    expect(menu).toHaveAttribute('data-top', '310')

    fireEvent.click(screen.getByText('Close menu'))
    expect(screen.queryByTestId('queue-song-context-menu')).toBeNull()

    fireEvent.contextMenu(screen.getByTestId('queue-item-2'), {
      clientX: 100,
      clientY: 100,
    })
    expect(screen.queryByTestId('queue-song-context-menu')).toBeNull()
  })
})
