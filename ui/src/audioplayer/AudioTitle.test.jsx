import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, it, expect, beforeEach, vi } from 'vitest'
import AudioTitle from './AudioTitle'

vi.mock('@material-ui/core', async () => {
  const actual = await import('@material-ui/core')
  return {
    ...actual,
    useMediaQuery: vi.fn(),
  }
})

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

describe('<AudioTitle />', () => {
  const baseSong = {
    id: 'song-1',
    albumId: 'album-1',
    playlistId: 'playlist-1',
    title: 'Test Song',
    artist: 'Artist',
    artistId: 'artist-1',
    album: 'Album',
    year: '2020',
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(cleanup)

  it('links the song title to playlist when playlistId is provided', () => {
    const audioInfo = { trackId: 'track-1', song: baseSong }
    render(<AudioTitle audioInfo={audioInfo} gainInfo={{}} isMobile={false} />)
    const titleLink = screen.getByRole('link', { name: 'Test Song' })
    expect(titleLink.getAttribute('href')).toBe('/playlist/playlist-1/show')
  })

  it('falls back to album link for the song title when no playlistId', () => {
    const audioInfo = {
      trackId: 'track-1',
      song: { ...baseSong, playlistId: undefined },
    }
    render(<AudioTitle audioInfo={audioInfo} gainInfo={{}} isMobile={false} />)
    const titleLink = screen.getByRole('link', { name: 'Test Song' })
    expect(titleLink.getAttribute('href')).toBe('/album/album-1/show')
  })

  it('links the artist name to the artist page using artistId', () => {
    const audioInfo = { trackId: 'song-1', song: baseSong }
    render(<AudioTitle audioInfo={audioInfo} gainInfo={{}} isMobile={false} />)
    const artistLink = screen.getByRole('link', { name: 'Artist' })
    expect(artistLink.getAttribute('href')).toBe('/artist/artist-1/show')
  })

  it('links each artist individually when participants.artist is available', () => {
    const audioInfo = {
      trackId: 'song-1',
      song: {
        ...baseSong,
        artist: 'Daft Punk feat. Pharrell Williams',
        participants: {
          artist: [
            { id: 'artist-dp', name: 'Daft Punk' },
            { id: 'artist-pw', name: 'Pharrell Williams' },
          ],
        },
      },
    }
    render(<AudioTitle audioInfo={audioInfo} gainInfo={{}} isMobile={false} />)
    expect(
      screen.getByRole('link', { name: 'Daft Punk' }).getAttribute('href'),
    ).toBe('/artist/artist-dp/show')
    expect(
      screen
        .getByRole('link', { name: 'Pharrell Williams' })
        .getAttribute('href'),
    ).toBe('/artist/artist-pw/show')
    expect(screen.getByText(/feat\./)).toBeInTheDocument()
  })

  it('links artists from OpenSubsonic artists array when participants is absent', () => {
    const audioInfo = {
      trackId: 'song-1',
      song: {
        ...baseSong,
        artistId: undefined,
        artist: 'Artist A & Artist B',
        artists: [
          { id: 'a1', name: 'Artist A' },
          { id: 'a2', name: 'Artist B' },
        ],
      },
    }
    render(<AudioTitle audioInfo={audioInfo} gainInfo={{}} isMobile={false} />)
    expect(
      screen.getByRole('link', { name: 'Artist A' }).getAttribute('href'),
    ).toBe('/artist/a1/show')
    expect(
      screen.getByRole('link', { name: 'Artist B' }).getAttribute('href'),
    ).toBe('/artist/a2/show')
  })

  it('uses matching songRecord to provide artist links when song lacks artist metadata', () => {
    const audioInfo = {
      trackId: 'song-1',
      song: { ...baseSong, artistId: undefined },
    }
    const songRecord = {
      id: 'song-1',
      artistId: 'artist-from-record',
      participants: {
        artist: [{ id: 'artist-from-record', name: 'Artist' }],
      },
    }
    render(
      <AudioTitle
        audioInfo={audioInfo}
        songRecord={songRecord}
        gainInfo={{}}
        isMobile={false}
      />,
    )
    expect(
      screen.getByRole('link', { name: 'Artist' }).getAttribute('href'),
    ).toBe('/artist/artist-from-record/show')
  })

  it('ignores stale songRecord from a different track', () => {
    const audioInfo = {
      trackId: 'song-2',
      song: { ...baseSong, id: 'song-2', artistId: undefined },
    }
    const staleRecord = {
      id: 'song-1',
      artistId: 'wrong-artist',
    }
    render(
      <AudioTitle
        audioInfo={audioInfo}
        songRecord={staleRecord}
        gainInfo={{}}
        isMobile={false}
      />,
    )
    expect(screen.queryByRole('link', { name: 'Artist' })).toBeNull()
    expect(screen.getByText('Artist')).toBeInTheDocument()
  })

  it('links the album name to the album page', () => {
    const audioInfo = { trackId: 'song-1', song: baseSong }
    render(<AudioTitle audioInfo={audioInfo} gainInfo={{}} isMobile={false} />)
    expect(
      screen.getByRole('link', { name: 'Album' }).getAttribute('href'),
    ).toBe('/album/album-1/show')
  })

  it('renders plain text artist for radio streams', () => {
    const audioInfo = {
      trackId: 'radio-1',
      isRadio: true,
      song: {
        id: 'radio-1',
        title: 'Cool FM',
        artist: 'Live Stream',
        artistId: 'should-not-link',
      },
    }
    render(<AudioTitle audioInfo={audioInfo} gainInfo={{}} isMobile={false} />)
    expect(
      screen.getByRole('link', { name: 'Cool FM' }).getAttribute('href'),
    ).toBe('/radio/radio-1/show')
    expect(screen.queryByRole('link', { name: 'Live Stream' })).toBeNull()
    expect(screen.getByText('Live Stream')).toBeInTheDocument()
  })

  it('links the artist name on mobile layout as well', () => {
    const audioInfo = { trackId: 'song-1', song: baseSong }
    render(<AudioTitle audioInfo={audioInfo} gainInfo={{}} isMobile />)
    expect(
      screen.getByRole('link', { name: 'Artist' }).getAttribute('href'),
    ).toBe('/artist/artist-1/show')
  })
})
