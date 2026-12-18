import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ThemeProvider, createTheme } from '@material-ui/core/styles'
import { useGetOne } from 'react-admin'
import { useDispatch, useSelector } from 'react-redux'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useToggleLove } from '../common'
import NowPlayingStage from './NowPlayingStage'

vi.mock('react-admin', () => ({
  useGetOne: vi.fn(),
  useTranslate: () => (key) => key,
}))

vi.mock('react-redux', () => ({
  useDispatch: vi.fn(),
  useSelector: vi.fn(),
}))

vi.mock('../common', () => ({
  LoveButton: ({ disabled }) => (
    <button data-testid="love-button" disabled={disabled}>
      Love
    </button>
  ),
  QualityInfo: () => <span data-testid="quality-info">FLAC</span>,
  useToggleLove: vi.fn(),
}))

vi.mock('./dj', () => ({ isDjSupported: () => true }))

vi.mock('../subsonic', () => ({
  default: {
    getCoverArtUrl: () => '/cover-600.jpg',
  },
}))

vi.mock('../common/SongContextMenu', () => ({
  SongContextMenu: ({ record }) => (
    <div data-testid="stage-context-menu">{record?.id}</div>
  ),
}))

const theme = createTheme({ palette: { type: 'dark' } })

const sampleItem = {
  uuid: 'u-1',
  trackId: 'song-1',
  name: 'Nights',
  singer: 'Frank Ocean',
  cover: '/cover.jpg',
  duration: 307,
  song: {
    id: 'song-1',
    albumId: 'album-1',
    title: 'Nights',
    artist: 'Frank Ocean',
    album: 'Blonde',
    year: 2016,
    suffix: 'flac',
  },
}

describe('<NowPlayingStage />', () => {
  const mockDispatch = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    useDispatch.mockReturnValue(mockDispatch)
    useSelector.mockImplementation((selector) =>
      selector({
        settings: { endlessPlay: false, djMode: false },
        player: { shuffle: false, mode: 'order' },
      }),
    )
    useGetOne.mockReturnValue({ data: { id: 'song-1' }, loading: false })
    useToggleLove.mockReturnValue([vi.fn(), false])
  })

  afterEach(cleanup)

  const renderStage = (props = {}) =>
    render(
      <ThemeProvider theme={theme}>
        <NowPlayingStage
          open
          onClose={vi.fn()}
          currentItem={sampleItem}
          queue={[sampleItem]}
          activeIndex={0}
          isPlaying
          currentTime={45}
          duration={307}
          canGoPrev
          canGoNext
          onTogglePlay={vi.fn()}
          onPrev={vi.fn()}
          onNext={vi.fn()}
          onSeek={vi.fn()}
          onVolumeChange={vi.fn()}
          onToggleMute={vi.fn()}
          lyricsProps={{
            mainLyric: {
              synced: true,
              line: [{ start: 0, end: 5000, value: 'Round your city' }],
            },
            labels: {},
          }}
          {...props}
        />
      </ThemeProvider>,
    )

  it('renders the full-screen stage with karaoke lyrics by default and switches to Queue and Stage views', () => {
    renderStage()

    const stage = screen.getByTestId('now-playing-stage')
    expect(stage).toHaveAttribute('data-right-mode', 'lyrics')
    expect(screen.getByTestId('karaoke-lyrics-panel')).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('stage-tab-queue'))
    expect(stage).toHaveAttribute('data-right-mode', 'queue')
    expect(screen.getByTestId('queue-panel')).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('stage-tab-artwork'))
    expect(stage).toHaveAttribute('data-right-mode', 'stage')
    expect(screen.queryByTestId('queue-panel')).toBeNull()
  })

  it('closes on Escape key and close button click', () => {
    const onClose = vi.fn()
    renderStage({ onClose })

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByTestId('stage-close-button'))
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('renders nothing when closed', () => {
    renderStage({ open: false })
    expect(screen.queryByTestId('now-playing-stage')).toBeNull()
  })

  it('opens the song context menu when right-clicking track info on the stage', () => {
    renderStage()
    fireEvent.contextMenu(screen.getByText('Nights'), {
      clientX: 250,
      clientY: 420,
    })
    expect(screen.getByTestId('stage-context-menu')).toHaveTextContent('song-1')
  })

  it('renders Studio Noir Ultra-Quiet Focus Mode without ambient mesh and shows Next up', () => {
    const noirTheme = createTheme({
      palette: { type: 'dark' },
      studioNoir: true,
    })
    const nextItem = {
      uuid: 'u-2',
      trackId: 'song-2',
      name: 'Solo',
      singer: 'Frank Ocean',
      song: { id: 'song-2', title: 'Solo', artist: 'Frank Ocean' },
    }
    render(
      <ThemeProvider theme={noirTheme}>
        <NowPlayingStage
          open
          onClose={vi.fn()}
          currentItem={sampleItem}
          queue={[sampleItem, nextItem]}
          activeIndex={0}
          isPlaying
          currentTime={45}
          duration={307}
          canGoPrev
          canGoNext
          onTogglePlay={vi.fn()}
          onPrev={vi.fn()}
          onNext={vi.fn()}
          onSeek={vi.fn()}
          onVolumeChange={vi.fn()}
          onToggleMute={vi.fn()}
          lyricsProps={{ labels: {} }}
        />
      </ThemeProvider>,
    )

    expect(screen.getByTestId('now-playing-stage')).toHaveAttribute(
      'data-studio-noir',
      'true',
    )
    expect(screen.queryByTestId('stage-ambient-backdrop')).toBeNull()
    expect(screen.getByTestId('stage-next-up')).toHaveTextContent(
      'Solo — Frank Ocean',
    )
  })
})
