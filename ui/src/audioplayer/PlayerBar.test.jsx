import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ThemeProvider, createTheme } from '@material-ui/core/styles'
import { useGetOne } from 'react-admin'
import { useDispatch, useSelector } from 'react-redux'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useToggleLove } from '../common'
import { setDjMode, setEndlessPlay, setPlayMode, setShuffle } from '../actions'
import PlayerBar from './PlayerBar'

vi.mock('react-admin', () => ({
  useGetOne: vi.fn(),
  useTranslate: () => (key) => key,
}))

vi.mock('react-redux', () => ({
  useDispatch: vi.fn(),
  useSelector: vi.fn(),
}))

vi.mock('react-router-dom', () => ({
  // eslint-disable-next-line react/display-name
  Link: React.forwardRef(({ to, children, ...props }, ref) => (
    <a href={to} ref={ref} {...props}>
      {children}
    </a>
  )),
}))

vi.mock('react-dnd', () => ({
  useDrag: vi.fn(() => [null, () => {}]),
}))

vi.mock('../common', () => ({
  LoveButton: ({ className, disabled }) => (
    <button data-testid="love-button" className={className} disabled={disabled}>
      Love
    </button>
  ),
  QualityInfo: () => <span data-testid="quality-info">FLAC</span>,
  useToggleLove: vi.fn(),
}))

vi.mock('../actions', () => ({
  setDjMode: vi.fn((v) => ({ type: 'SET_DJ_MODE', data: v })),
  setEndlessPlay: vi.fn((v) => ({ type: 'SET_ENDLESS_PLAY', data: v })),
  setPlayMode: vi.fn((v) => ({ type: 'PLAYER_SET_MODE', data: { mode: v } })),
  setShuffle: vi.fn((v) => ({
    type: 'PLAYER_SET_SHUFFLE',
    data: { shuffle: v },
  })),
}))

vi.mock('./dj', () => ({ isDjSupported: () => true }))

vi.mock('react-hotkeys', () => ({
  GlobalHotKeys: () => null,
}))

vi.mock('../common/SongContextMenu', () => ({
  SongContextMenu: ({ record }) => (
    <div data-testid="player-bar-context-menu">{record?.id}</div>
  ),
}))

const theme = createTheme({ palette: { type: 'dark' } })

const sampleItem = {
  uuid: 'u-1',
  trackId: 'song-1',
  name: 'Midnight City',
  singer: 'M83',
  cover: '/cover.jpg',
  duration: 243,
  song: {
    id: 'song-1',
    albumId: 'album-1',
    title: 'Midnight City',
    artist: 'M83',
    album: 'Hurry Up',
    year: 2011,
    suffix: 'flac',
  },
}

describe('<PlayerBar />', () => {
  const mockDispatch = vi.fn()
  const mockToggleLove = vi.fn()
  let state

  beforeEach(() => {
    vi.clearAllMocks()
    state = {
      settings: { endlessPlay: false, djMode: false },
      player: { shuffle: false, mode: 'order' },
    }
    useDispatch.mockReturnValue(mockDispatch)
    useSelector.mockImplementation((selector) => selector(state))
    useGetOne.mockReturnValue({ data: { id: 'song-1' }, loading: false })
    useToggleLove.mockReturnValue([mockToggleLove, false])
  })

  afterEach(cleanup)

  const renderBar = (props = {}) =>
    render(
      <ThemeProvider theme={theme}>
        <PlayerBar
          currentItem={sampleItem}
          queueLength={5}
          isPlaying={false}
          currentTime={30}
          duration={243}
          canGoPrev
          canGoNext
          onTogglePlay={vi.fn()}
          onPrev={vi.fn()}
          onNext={vi.fn()}
          onSeek={vi.fn()}
          onVolumeChange={vi.fn()}
          onToggleMute={vi.fn()}
          onCoverClick={vi.fn()}
          onClosePlayer={vi.fn()}
          onToggleQueueDrawer={vi.fn()}
          toolbarLyricsProps={{ onToggleLyrics: vi.fn() }}
          {...props}
        />
      </ThemeProvider>,
    )

  it('renders the floating bar and wires transport and drawer controls', () => {
    const onTogglePlay = vi.fn()
    const onPrev = vi.fn()
    const onNext = vi.fn()
    const onToggleQueueDrawer = vi.fn()
    const onToggleLyrics = vi.fn()
    const onOpenStage = vi.fn()
    const onClosePlayer = vi.fn()

    renderBar({
      onTogglePlay,
      onPrev,
      onNext,
      onToggleQueueDrawer,
      onOpenStage,
      onClosePlayer,
      toolbarLyricsProps: { onToggleLyrics },
    })

    expect(screen.getByTestId('floating-player-bar')).toBeInTheDocument()
    expect(screen.getByTestId('player-scrubber')).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('play-pause-button'))
    expect(onTogglePlay).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByTestId('prev-button'))
    expect(onPrev).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByTestId('next-button'))
    expect(onNext).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByTestId('toggle-queue-button'))
    expect(onToggleQueueDrawer).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByTestId('toggle-lyrics-button'))
    expect(onToggleLyrics).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByTestId('open-stage-button'))
    expect(onOpenStage).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByTestId('close-player-button'))
    expect(onClosePlayer).toHaveBeenCalledTimes(1)
  })

  it('dispatches shuffle, repeat, endless play, and DJ mode toggles', () => {
    renderBar()

    fireEvent.click(screen.getByTestId('shuffle-button'))
    expect(setShuffle).toHaveBeenCalledWith(true)

    fireEvent.click(screen.getByTestId('repeat-button'))
    expect(setPlayMode).toHaveBeenCalledWith('orderLoop')

    fireEvent.click(screen.getByTestId('endless-play-button'))
    expect(setEndlessPlay).toHaveBeenCalledWith(true)

    fireEvent.click(screen.getByTestId('dj-mode-button'))
    expect(setDjMode).toHaveBeenCalledWith(true)
  })

  it('shows LIVE indicator instead of scrubber for radio streams', () => {
    renderBar({
      currentItem: {
        ...sampleItem,
        isRadio: true,
      },
    })

    expect(screen.getByTestId('radio-live-pill')).toBeInTheDocument()
    expect(screen.queryByTestId('player-scrubber')).not.toBeInTheDocument()
    expect(screen.getByTestId('shuffle-button')).toBeDisabled()
    expect(screen.getByTestId('repeat-button')).toBeDisabled()
  })

  it('applies ambient cover-art color tokens when coverPalette is provided', () => {
    renderBar({
      coverPalette: {
        accent: 'rgb(80, 200, 190)',
        accentRgb: '80, 200, 190',
        accentContrastText: '#111318',
        glowRgb: '40, 140, 130',
        secondaryRgb: '210, 130, 50',
      },
    })

    const bar = screen.getByTestId('floating-player-bar')
    expect(bar.style.getPropertyValue('--nd-player-accent')).toBe(
      'rgb(80, 200, 190)',
    )
    expect(bar.style.backgroundImage).toContain('rgba(40, 140, 130')
    expect(bar.style.backgroundImage).toContain('rgba(80, 200, 190')
    expect(bar.style.boxShadow).toContain('rgba(40, 140, 130')
  })

  it('uses flat Studio Noir docked bar with integrated DJ seam and suppresses ambient gradients', () => {
    const noirTheme = createTheme({
      palette: { type: 'dark' },
      studioNoir: true,
    })
    render(
      <ThemeProvider theme={noirTheme}>
        <PlayerBar
          currentItem={sampleItem}
          queueLength={5}
          isPlaying
          currentTime={30}
          duration={243}
          canGoPrev
          canGoNext
          onTogglePlay={vi.fn()}
          onPrev={vi.fn()}
          onNext={vi.fn()}
          onSeek={vi.fn()}
          onVolumeChange={vi.fn()}
          onToggleMute={vi.fn()}
          onCoverClick={vi.fn()}
          onClosePlayer={vi.fn()}
          onToggleQueueDrawer={vi.fn()}
          toolbarLyricsProps={{ onToggleLyrics: vi.fn() }}
          coverPalette={{
            accent: 'rgb(80, 200, 190)',
            accentRgb: '80, 200, 190',
            accentContrastText: '#111318',
            glowRgb: '40, 140, 130',
            secondaryRgb: '210, 130, 50',
          }}
          djStatus={{
            active: true,
            currentBpm: 124,
            nextItem: { name: 'Next Track', song: { title: 'Next Track' } },
          }}
        />
      </ThemeProvider>,
    )

    expect(screen.getByTestId('floating-player-dock')).toHaveAttribute(
      'data-studio-noir',
      'true',
    )
    const bar = screen.getByTestId('floating-player-bar')
    expect(bar.style.backgroundImage).toBe('')
    expect(bar.style.boxShadow).toBe('')
    expect(screen.getByTestId('dj-transition-hud')).toHaveAttribute(
      'data-layout',
      'seam',
    )
  })

  it('renders play and pause icons without horizontal margin offset inside the circle', () => {
    const { rerender } = renderBar({ isPlaying: false })
    const playSvg = screen.getByTestId('play-pause-button').querySelector('svg')
    expect(playSvg).toBeInTheDocument()
    expect(playSvg.style.marginLeft).toBe('')

    rerender(
      <ThemeProvider theme={theme}>
        <PlayerBar
          currentItem={sampleItem}
          queueLength={5}
          isPlaying
          currentTime={30}
          duration={243}
          canGoPrev
          canGoNext
          onTogglePlay={vi.fn()}
          onPrev={vi.fn()}
          onNext={vi.fn()}
          onSeek={vi.fn()}
          onVolumeChange={vi.fn()}
          onToggleMute={vi.fn()}
          onCoverClick={vi.fn()}
          onClosePlayer={vi.fn()}
          onToggleQueueDrawer={vi.fn()}
          toolbarLyricsProps={{ onToggleLyrics: vi.fn() }}
        />
      </ThemeProvider>,
    )
    const pauseSvg = screen
      .getByTestId('play-pause-button')
      .querySelector('svg')
    expect(pauseSvg).toBeInTheDocument()
    expect(pauseSvg.style.marginLeft).toBe('')
  })

  it('opens the song context menu when right-clicking the current track area', () => {
    renderBar()
    fireEvent.contextMenu(screen.getByTestId('player-cover-button'), {
      clientX: 40,
      clientY: 700,
    })
    expect(screen.getByTestId('player-bar-context-menu')).toHaveTextContent(
      'song-1',
    )
  })

  it('links the artist name in the player bar to the artist page', () => {
    useGetOne.mockReturnValue({
      data: {
        id: 'song-1',
        artistId: 'artist-m83',
        participants: {
          artist: [{ id: 'artist-m83', name: 'M83' }],
        },
      },
      loading: false,
    })
    renderBar()
    const artistLink = screen.getByRole('link', { name: 'M83' })
    expect(artistLink).toHaveAttribute('href', '/artist/artist-m83/show')
  })
})
