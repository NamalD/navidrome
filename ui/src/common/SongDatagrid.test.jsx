import React, { useContext, useEffect } from 'react'
import { render, fireEvent, screen } from '@testing-library/react'
import { TestContext } from 'ra-test'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createTheme, ThemeProvider } from '@material-ui/core/styles'
import { DiscSubtitleRow, SongDatagridRow } from './SongDatagrid'
import { SongRowMenuContext } from './SongRowMenuContext'

vi.mock('../subsonic', () => ({
  default: { getDiscCoverArtUrl: () => 'http://localhost/cover.jpg' },
}))

vi.mock('react-redux', () => ({ useDispatch: () => vi.fn() }))

const mockAlbumMenuOpen = vi.fn()
vi.mock('../common', async () => {
  const ReactMod = await import('react')
  const { RowMenuContext } = await import('./SongRowMenuContext')
  return {
    AlbumContextMenu: () => {
      const ref = ReactMod.useContext(RowMenuContext)
      ReactMod.useEffect(() => {
        if (!ref) return undefined
        ref.current = mockAlbumMenuOpen
        return () => {
          ref.current = null
        }
      }, [ref])
      return null
    },
  }
})

vi.mock('react-dnd', () => ({ useDrag: () => [{}, vi.fn()] }))

const record = {
  id: 'song-1',
  albumId: 'album-1',
  album: 'The Album',
  discNumber: 2,
  discSubtitle: 'Bonus Disc',
  updatedAt: '2024-01-01',
}

const renderRow = (onClick) =>
  render(
    <ThemeProvider theme={createTheme()}>
      <table>
        <tbody>
          <DiscSubtitleRow record={record} onClick={onClick} colSpan={3} />
        </tbody>
      </table>
    </ThemeProvider>,
  )

const openLightbox = () => {
  fireEvent.click(document.querySelector('img'))
  expect(document.querySelector('.ril__closeButton')).toBeTruthy()
}

describe('DiscSubtitleRow', () => {
  beforeEach(() => vi.clearAllMocks())

  it('plays the disc when the row is clicked', () => {
    const onClick = vi.fn()
    renderRow(onClick)
    fireEvent.click(screen.getByText('Bonus Disc'))
    expect(onClick).toHaveBeenCalledWith(2)
  })

  it('does not play the disc when opening the lightbox', () => {
    const onClick = vi.fn()
    renderRow(onClick)
    openLightbox()
    expect(onClick).not.toHaveBeenCalled()
  })

  it('does not play the disc when closing the lightbox', () => {
    const onClick = vi.fn()
    renderRow(onClick)
    openLightbox()
    fireEvent.click(document.querySelector('.ril__closeButton'))
    expect(onClick).not.toHaveBeenCalled()
  })

  it('does not play the disc when clicking the lightbox backdrop', () => {
    const onClick = vi.fn()
    renderRow(onClick)
    openLightbox()
    fireEvent.click(document.querySelector('.ril__inner'))
    expect(onClick).not.toHaveBeenCalled()
  })

  it('opens the disc context menu on right-click and allows Shift+right-click', () => {
    const onClick = vi.fn()
    renderRow(onClick)

    const label = screen.getByText('Bonus Disc')
    const event = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: 110,
      clientY: 210,
    })
    label.dispatchEvent(event)

    expect(event.defaultPrevented).toBe(true)
    expect(mockAlbumMenuOpen).toHaveBeenCalledWith(110, 210)

    mockAlbumMenuOpen.mockClear()
    const shiftEvent = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: 110,
      clientY: 210,
      shiftKey: true,
    })
    label.dispatchEvent(shiftEvent)

    expect(shiftEvent.defaultPrevented).toBe(false)
    expect(mockAlbumMenuOpen).not.toHaveBeenCalled()
  })
})

describe('SongDatagridRow right-click menu', () => {
  const FakeMenu = ({ onOpen }) => {
    const openMenuRef = useContext(SongRowMenuContext)
    useEffect(() => {
      if (!openMenuRef) return undefined
      openMenuRef.current = onOpen
      return () => {
        openMenuRef.current = null
      }
    }, [openMenuRef, onOpen])
    return <span>Menu</span>
  }

  const TitleCell = ({ record: r }) => <span>{r?.title}</span>

  const renderSongRow = (songRecord, onOpen) =>
    render(
      <TestContext>
        <ThemeProvider theme={createTheme()}>
          <table>
            <tbody>
              <SongDatagridRow
                id={songRecord.id}
                record={songRecord}
                resource="song"
                firstTracksOfDiscs={new Set()}
              >
                <TitleCell source="title" />
                <FakeMenu source="menu" onOpen={onOpen} />
              </SongDatagridRow>
            </tbody>
          </table>
        </ThemeProvider>
      </TestContext>,
    )

  it('opens the song menu at pointer position and prevents default browser menu', () => {
    const onOpen = vi.fn()
    renderSongRow({ id: 's1', title: 'Track 1' }, onOpen)

    const cell = screen.getByText('Track 1')
    const event = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: 150,
      clientY: 220,
    })
    cell.dispatchEvent(event)

    expect(event.defaultPrevented).toBe(true)
    expect(onOpen).toHaveBeenCalledWith(150, 220)
  })

  it('allows the native browser menu on Shift+right-click', () => {
    const onOpen = vi.fn()
    renderSongRow({ id: 's1', title: 'Track 1' }, onOpen)

    const cell = screen.getByText('Track 1')
    const event = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: 150,
      clientY: 220,
      shiftKey: true,
    })
    cell.dispatchEvent(event)

    expect(event.defaultPrevented).toBe(false)
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('does not open the song menu when right-clicking a missing track', () => {
    const onOpen = vi.fn()
    renderSongRow({ id: 's1', title: 'Missing Track', missing: true }, onOpen)

    const cell = screen.getByText('Missing Track')
    const event = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: 150,
      clientY: 220,
    })
    cell.dispatchEvent(event)

    expect(event.defaultPrevented).toBe(false)
    expect(onOpen).not.toHaveBeenCalled()
  })
})
