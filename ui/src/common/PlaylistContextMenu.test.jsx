import React from 'react'
import { render, fireEvent, screen, waitFor } from '@testing-library/react'
import { TestContext } from 'ra-test'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ThemeProvider, createTheme } from '@material-ui/core/styles'
import { PlaylistContextMenu } from './PlaylistContextMenu'

const mockDispatch = vi.fn()
vi.mock('react-redux', () => ({ useDispatch: () => mockDispatch }))

const { mockConfig, mockGetList, mockRedirect, mockFetchSequence } = vi.hoisted(
  () => ({
    mockConfig: {
      enableSharing: true,
      enableDownloads: true,
    },
    mockGetList: vi.fn(),
    mockRedirect: vi.fn(),
    mockFetchSequence: vi.fn(),
  }),
)

vi.mock('../config', () => ({ default: mockConfig }))
vi.mock('../dataProvider', () => ({ httpClient: vi.fn() }))
vi.mock('../audioplayer/dj', () => ({
  isDjSupported: () => true,
  fetchSequence: (...args) => mockFetchSequence(...args),
}))
vi.mock('./playlistUtils.js', () => ({
  isWritable: (ownerId) => ownerId === 'user-1',
}))

vi.mock('react-admin', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    useNotify: () => vi.fn(),
    useRedirect: () => mockRedirect,
    useDataProvider: () => ({ getList: mockGetList }),
    useTranslate: () => (x) => x,
  }
})

describe('PlaylistContextMenu', () => {
  const playlist = {
    id: 'pl-1',
    name: 'Road Trip',
    ownerId: 'user-1',
    size: 2048,
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mockGetList.mockResolvedValue({
      data: [
        { id: 'pt-1', mediaFileId: 's-1', title: 'Song 1' },
        { id: 'pt-2', mediaFileId: 's-2', title: 'Song 2' },
      ],
    })
    mockFetchSequence.mockResolvedValue({ trackIds: ['s-2', 's-1'] })
  })

  it('plays playlist tracks when Play is clicked in headless mode', async () => {
    const onClose = vi.fn()
    render(
      <TestContext>
        <ThemeProvider theme={createTheme()}>
          <PlaylistContextMenu
            headless
            record={playlist}
            anchorPosition={{ left: 100, top: 200 }}
            onClose={onClose}
          />
        </ThemeProvider>
      </TestContext>,
    )

    fireEvent.click(screen.getByText('resources.album.actions.playAll'))
    expect(onClose).toHaveBeenCalled()

    await waitFor(() =>
      expect(mockGetList).toHaveBeenCalledWith(
        'playlistTrack',
        expect.objectContaining({ filter: { playlist_id: 'pl-1' } }),
      ),
    )
    await waitFor(() =>
      expect(mockDispatch).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'PLAYER_PLAY_TRACKS' }),
      ),
    )
  })

  it('shows Edit for writable playlists and hides it for read-only ones', () => {
    const { rerender } = render(
      <TestContext>
        <ThemeProvider theme={createTheme()}>
          <PlaylistContextMenu
            headless
            record={playlist}
            anchorPosition={{ left: 10, top: 20 }}
          />
        </ThemeProvider>
      </TestContext>,
    )

    fireEvent.click(screen.getByText('ra.action.edit'))
    expect(mockRedirect).toHaveBeenCalledWith('/playlist/pl-1')

    rerender(
      <TestContext>
        <ThemeProvider theme={createTheme()}>
          <PlaylistContextMenu
            headless
            record={{ ...playlist, ownerId: 'other-user' }}
            anchorPosition={{ left: 10, top: 20 }}
          />
        </ThemeProvider>
      </TestContext>,
    )

    expect(screen.queryByText('ra.action.edit')).toBeNull()
  })

  it('runs Smart DJ Mix ordered by fetchSequence', async () => {
    render(
      <TestContext>
        <ThemeProvider theme={createTheme()}>
          <PlaylistContextMenu
            headless
            record={playlist}
            anchorPosition={{ left: 10, top: 20 }}
          />
        </ThemeProvider>
      </TestContext>,
    )

    fireEvent.click(screen.getByText('resources.playlist.actions.djMix'))

    await waitFor(() =>
      expect(mockFetchSequence).toHaveBeenCalledWith({
        trackIds: ['s-1', 's-2'],
      }),
    )
    await waitFor(() =>
      expect(mockDispatch).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'PLAYER_PLAY_TRACKS', id: 'pt-2' }),
      ),
    )
  })
})
