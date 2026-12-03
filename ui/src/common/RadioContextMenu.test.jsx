import React from 'react'
import { render, fireEvent, screen, waitFor } from '@testing-library/react'
import { TestContext } from 'ra-test'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ThemeProvider, createTheme } from '@material-ui/core/styles'
import { RadioContextMenu } from './RadioContextMenu'

const mockDispatch = vi.fn()
vi.mock('react-redux', () => ({ useDispatch: () => mockDispatch }))

const { mockPermissions, mockRedirect, mockSongFromRadio } = vi.hoisted(() => ({
  mockPermissions: { value: 'admin' },
  mockRedirect: vi.fn(),
  mockSongFromRadio: vi.fn(),
}))

vi.mock('../radio/helper', () => ({
  songFromRadio: (...args) => mockSongFromRadio(...args),
}))

vi.mock('react-admin', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    usePermissions: () => ({ permissions: mockPermissions.value }),
    useRedirect: () => mockRedirect,
    useTranslate: () => (x) => x,
  }
})

describe('RadioContextMenu', () => {
  const radio = { id: 'rad-1', name: 'Jazz FM', streamUrl: 'http://stream' }

  beforeEach(() => {
    vi.clearAllMocks()
    mockPermissions.value = 'admin'
    mockSongFromRadio.mockResolvedValue({
      id: 'rad-1',
      name: 'Jazz FM',
      isRadio: true,
    })
  })

  it('plays the radio station when Play Now is clicked', async () => {
    render(
      <TestContext>
        <ThemeProvider theme={createTheme()}>
          <RadioContextMenu
            headless
            record={radio}
            anchorPosition={{ left: 80, top: 90 }}
          />
        </ThemeProvider>
      </TestContext>,
    )

    fireEvent.click(screen.getByText('resources.radio.actions.playNow'))
    await waitFor(() =>
      expect(mockDispatch).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'PLAYER_SET_TRACK' }),
      ),
    )
  })

  it('shows Edit only for admins', () => {
    const { rerender } = render(
      <TestContext>
        <ThemeProvider theme={createTheme()}>
          <RadioContextMenu
            headless
            record={radio}
            anchorPosition={{ left: 80, top: 90 }}
          />
        </ThemeProvider>
      </TestContext>,
    )

    fireEvent.click(screen.getByText('ra.action.edit'))
    expect(mockRedirect).toHaveBeenCalledWith('/radio/rad-1')

    mockPermissions.value = 'regular'
    rerender(
      <TestContext>
        <ThemeProvider theme={createTheme()}>
          <RadioContextMenu
            headless
            record={radio}
            anchorPosition={{ left: 80, top: 90 }}
          />
        </ThemeProvider>
      </TestContext>,
    )
    expect(screen.queryByText('ra.action.edit')).toBeNull()
  })
})
