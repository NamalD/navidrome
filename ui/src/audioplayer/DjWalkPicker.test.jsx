import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ThemeProvider, createTheme } from '@material-ui/core/styles'
import { afterEach, describe, expect, it, vi } from 'vitest'
import DjWalkPicker from './DjWalkPicker'
import DjTransitionHud from './DjTransitionHud'

const theme = createTheme({ palette: { type: 'dark' } })
const wrap = (ui) => render(<ThemeProvider theme={theme}>{ui}</ThemeProvider>)

describe('<DjWalkPicker />', () => {
  afterEach(cleanup)

  it('shows the default wave and starts a mood walk over the chosen length', () => {
    const onChoose = vi.fn()
    wrap(<DjWalkPicker walk={null} onChoose={onChoose} />)

    const trigger = screen.getByTestId('dj-walk-trigger')
    expect(trigger).toHaveTextContent('Default wave')
    fireEvent.click(trigger)
    fireEvent.click(screen.getByTestId('dj-walk-length-16'))
    fireEvent.click(screen.getByTestId('dj-walk-preset-upbeat'))
    expect(onChoose).toHaveBeenCalledWith('upbeat', 16)
  })

  it('shows walk progress, returns to the default wave, and ignores re-picking the same walk', () => {
    const onChoose = vi.fn()
    const walk = { preset: 'arc', length: 8, origin: 's1', start: 0 }
    wrap(<DjWalkPicker walk={walk} walkStep={3} onChoose={onChoose} />)

    const trigger = screen.getByTestId('dj-walk-trigger')
    expect(trigger).toHaveTextContent('Warm-up → peak → cool-down · 3/8')
    fireEvent.click(trigger)
    expect(screen.getByTestId('dj-walk-length-8')).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    fireEvent.click(screen.getByTestId('dj-walk-preset-arc'))
    expect(onChoose).not.toHaveBeenCalled()

    fireEvent.click(trigger)
    fireEvent.click(screen.getByTestId('dj-walk-preset-wave'))
    expect(onChoose).toHaveBeenCalledWith('', 8)
  })

  it('turns lyrical mode on, shows it without progress, and ignores re-picking it', () => {
    const onChoose = vi.fn()
    const { unmount } = wrap(<DjWalkPicker walk={null} onChoose={onChoose} />)
    fireEvent.click(screen.getByTestId('dj-walk-trigger'))
    fireEvent.click(screen.getByTestId('dj-walk-preset-lyrical'))
    expect(onChoose).toHaveBeenCalledWith('lyrical', 12)
    unmount()

    onChoose.mockClear()
    const lyrical = { preset: 'lyrical', length: 12, origin: 's1', start: 0 }
    wrap(<DjWalkPicker walk={lyrical} walkStep={0} onChoose={onChoose} />)
    const trigger = screen.getByTestId('dj-walk-trigger')
    expect(trigger).toHaveTextContent(/^Lyrical$/)
    fireEvent.click(trigger)
    fireEvent.click(screen.getByTestId('dj-walk-length-8'))
    fireEvent.click(screen.getByTestId('dj-walk-preset-lyrical'))
    expect(onChoose).not.toHaveBeenCalled()
  })

  it('is disabled while the playing song is not analysed', () => {
    wrap(<DjWalkPicker walk={null} onChoose={vi.fn()} disabled />)
    expect(screen.getByTestId('dj-walk-trigger')).toBeDisabled()
  })

  it('appears in the DJ panel when the player offers walks', () => {
    wrap(
      <DjTransitionHud
        djStatus={{
          active: true,
          status: 'ready',
          walk: null,
          walkStep: 0,
          canWalk: true,
          chooseWalk: vi.fn(),
        }}
      />,
    )
    expect(screen.getByTestId('dj-walk-trigger')).toBeEnabled()
  })
})
