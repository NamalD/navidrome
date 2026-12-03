import React, { useRef } from 'react'
import { render, fireEvent, screen, waitFor } from '@testing-library/react'
import { TestContext } from 'ra-test'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { SongContextMenu } from './SongContextMenu'
import { SongRowMenuContext } from './SongRowMenuContext'
import subsonic from '../subsonic'

vi.mock('../dataProvider', () => ({
  httpClient: vi.fn(),
}))

vi.mock('../subsonic', () => ({
  default: { getSimilarSongs2: vi.fn() },
}))

vi.mock('../config', () => ({
  default: {
    enableDownloads: true,
    enableFavourites: true,
    enableSharing: true,
    enableExternalServices: true,
  },
}))

const startDjMix = vi.fn()
vi.mock('../audioplayer/dj', () => ({
  isDjSupported: () => true,
  startDjMix: (...args) => startDjMix(...args),
}))

const mockDispatch = vi.fn()
vi.mock('react-redux', () => ({ useDispatch: () => mockDispatch }))

const getPlaylistsMock = vi.fn()
const mockNotify = vi.fn()

vi.mock('react-admin', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    useNotify: () => mockNotify,
    useRedirect: () => (url) => {
      window.location.hash = `#${url}`
    },
    useDataProvider: () => ({
      getPlaylists: getPlaylistsMock,
      inspect: vi.fn().mockResolvedValue({
        data: { rawTags: {} },
      }),
    }),
  }
})

describe('SongContextMenu', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    window.location.hash = ''
    getPlaylistsMock.mockResolvedValue({
      data: [{ id: 'pl1', name: 'Pl 1' }],
    })
    subsonic.getSimilarSongs2.mockResolvedValue({
      json: {
        'subsonic-response': {
          status: 'ok',
          similarSongs2: { song: [{ id: 's1' }] },
        },
      },
    })
  })

  it('navigates to playlist when selected', async () => {
    render(
      <TestContext>
        <SongContextMenu record={{ id: 'song1', size: 1 }} resource="song" />
      </TestContext>,
    )
    fireEvent.click(screen.getAllByRole('button')[1])
    await waitFor(() =>
      screen.getByText(/resources\.song\.actions\.showInPlaylist/),
    )
    fireEvent.click(
      screen.getByText(/resources\.song\.actions\.showInPlaylist/),
    )
    await waitFor(() => screen.getByText('Pl 1'))
    fireEvent.click(screen.getByText('Pl 1'))
    expect(window.location.hash).toBe('#/playlist/pl1/show')
  })

  it('stops event propagation when playlist submenu is closed', async () => {
    const mockOnClick = vi.fn()
    render(
      <TestContext>
        <div onClick={mockOnClick}>
          <SongContextMenu record={{ id: 'song1', size: 1 }} resource="song" />
        </div>
      </TestContext>,
    )

    // Open main menu
    fireEvent.click(screen.getAllByRole('button')[1])
    await waitFor(() =>
      screen.getByText(/resources\.song\.actions\.showInPlaylist/),
    )

    // Open playlist submenu
    fireEvent.click(
      screen.getByText(/resources\.song\.actions\.showInPlaylist/),
    )
    await waitFor(() => screen.getByText('Pl 1'))

    // Click outside the playlist submenu (should close it without triggering parent click)
    fireEvent.click(document.body)

    expect(mockOnClick).not.toHaveBeenCalled()
  })

  it('does nothing when "Show in Playlist" is disabled', async () => {
    getPlaylistsMock.mockResolvedValue({ data: [] })
    const mockOnClick = vi.fn()
    render(
      <TestContext>
        <div onClick={mockOnClick}>
          <SongContextMenu record={{ id: 'song1', size: 1 }} resource="song" />
        </div>
      </TestContext>,
    )

    fireEvent.click(screen.getAllByRole('button')[1])
    await waitFor(() =>
      screen.getByText(/resources\.song\.actions\.showInPlaylist/),
    )

    fireEvent.click(
      screen.getByText(/resources\.song\.actions\.showInPlaylist/),
    )
    expect(mockOnClick).not.toHaveBeenCalled()
  })

  it('starts a DJ mix from the song', async () => {
    const record = { id: 'song1', size: 1 }
    render(
      <TestContext>
        <SongContextMenu record={record} resource="song" />
      </TestContext>,
    )
    fireEvent.click(screen.getAllByRole('button')[1])
    await waitFor(() => screen.getByText(/resources\.song\.actions\.djMix/))
    fireEvent.click(screen.getByText(/resources\.song\.actions\.djMix/))
    expect(startDjMix).toHaveBeenCalledWith(mockDispatch, record)
  })

  describe('Instant Mix action', () => {
    it('calls getSimilarSongs2 with song id and shows loading notification', async () => {
      render(
        <TestContext>
          <SongContextMenu record={{ id: 'song1', size: 1 }} resource="song" />
        </TestContext>,
      )

      fireEvent.click(screen.getAllByRole('button')[1])
      await waitFor(() =>
        screen.getByText(/resources\.song\.actions\.instantMix/),
      )
      fireEvent.click(screen.getByText(/resources\.song\.actions\.instantMix/))

      // Verify loading notification is shown
      expect(mockNotify).toHaveBeenCalledWith('message.startingInstantMix', {
        type: 'info',
      })

      await waitFor(() =>
        expect(subsonic.getSimilarSongs2).toHaveBeenCalledWith('song1', 100),
      )
      expect(mockDispatch).toHaveBeenCalled()
    })

    it('plays seed song first followed by similar songs', async () => {
      const seedRecord = { id: 'song1', title: 'Seed Song', size: 1 }
      render(
        <TestContext>
          <SongContextMenu record={seedRecord} resource="song" />
        </TestContext>,
      )

      fireEvent.click(screen.getAllByRole('button')[1])
      await waitFor(() =>
        screen.getByText(/resources\.song\.actions\.instantMix/),
      )
      fireEvent.click(screen.getByText(/resources\.song\.actions\.instantMix/))

      await waitFor(() => expect(mockDispatch).toHaveBeenCalled())

      // Verify dispatch was called with playTracks action
      const dispatchCall = mockDispatch.mock.calls.find(
        (call) => call[0]?.type === 'PLAYER_PLAY_TRACKS',
      )
      expect(dispatchCall).toBeDefined()

      // Verify seed song is first (id property contains the first song to play)
      const { id, data } = dispatchCall[0]
      expect(id).toBe('song1')
      // Verify seed song data is included
      expect(data['song1']).toBeDefined()
    })

    it('uses mediaFileId when available (playlist context)', async () => {
      render(
        <TestContext>
          <SongContextMenu
            record={{
              id: 'playlistTrackId',
              mediaFileId: 'actualSongId',
              size: 1,
            }}
            resource="song"
          />
        </TestContext>,
      )

      fireEvent.click(screen.getAllByRole('button')[1])
      await waitFor(() =>
        screen.getByText(/resources\.song\.actions\.instantMix/),
      )
      fireEvent.click(screen.getByText(/resources\.song\.actions\.instantMix/))

      await waitFor(() =>
        expect(subsonic.getSimilarSongs2).toHaveBeenCalledWith(
          'actualSongId',
          100,
        ),
      )

      await waitFor(() => expect(mockDispatch).toHaveBeenCalled())

      // Verify the mediaFileId is used as the seed song id
      const dispatchCall = mockDispatch.mock.calls.find(
        (call) => call[0]?.type === 'PLAYER_PLAY_TRACKS',
      )
      expect(dispatchCall).toBeDefined()
      const { id, data } = dispatchCall[0]
      expect(id).toBe('actualSongId')
      // Verify seed song data is included
      expect(data['actualSongId']).toBeDefined()
    })
  })

  describe('row right-click integration', () => {
    const RowHarness = ({ record }) => {
      const openMenuRef = useRef(null)
      return (
        <SongRowMenuContext.Provider value={openMenuRef}>
          <div
            data-testid="song-row"
            onContextMenu={(e) => {
              if (e.shiftKey || record.missing || !openMenuRef.current) return
              e.preventDefault()
              openMenuRef.current(e.clientX, e.clientY)
            }}
          >
            <span>{record.title}</span>
            <SongContextMenu record={record} resource="song" />
          </div>
        </SongRowMenuContext.Provider>
      )
    }

    it('opens the song menu at cursor coordinates on right-click and runs actions', async () => {
      render(
        <TestContext>
          <RowHarness record={{ id: 'song1', title: 'Track 1', size: 1 }} />
        </TestContext>,
      )

      const row = screen.getByTestId('song-row')
      fireEvent.contextMenu(row, { clientX: 120, clientY: 240 })

      const playNow = await screen.findByText('resources.song.actions.playNow')
      expect(playNow).toBeInTheDocument()
      expect(getPlaylistsMock).toHaveBeenCalledWith('song1')

      fireEvent.click(playNow)
      expect(mockDispatch).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'PLAYER_SET_TRACK' }),
      )
    })

    it('does not open the menu on right-click for missing tracks', () => {
      render(
        <TestContext>
          <RowHarness
            record={{ id: 'song1', title: 'Missing', size: 1, missing: true }}
          />
        </TestContext>,
      )

      fireEvent.contextMenu(screen.getByTestId('song-row'), {
        clientX: 100,
        clientY: 100,
      })
      expect(screen.queryByText('resources.song.actions.playNow')).toBeNull()
    })

    it('supports headless controlled mode at anchorPosition', async () => {
      const onClose = vi.fn()
      const onAction = vi.fn()
      render(
        <TestContext>
          <SongContextMenu
            headless
            record={{ id: 'song2', title: 'Track 2', size: 2048 }}
            anchorPosition={{ left: 90, top: 180 }}
            onClose={onClose}
            onAction={onAction}
          />
        </TestContext>,
      )

      const playNext = await screen.findByText(
        'resources.song.actions.playNext',
      )
      expect(playNext).toBeInTheDocument()
      expect(getPlaylistsMock).toHaveBeenCalledWith('song2')

      fireEvent.click(playNext)
      expect(onClose).toHaveBeenCalled()
      expect(onAction).toHaveBeenCalledWith('playNext')
    })
  })
})
