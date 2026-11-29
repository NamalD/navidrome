import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ThemeProvider, createTheme } from '@material-ui/core/styles'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ScrubberBar from './ScrubberBar'

const theme = createTheme({ palette: { type: 'dark' } })

const renderScrubber = (props) =>
  render(
    <ThemeProvider theme={theme}>
      <ScrubberBar {...props} />
    </ThemeProvider>,
  )

describe('<ScrubberBar />', () => {
  afterEach(cleanup)

  it('renders formatted current time and toggles remaining duration on click', () => {
    renderScrubber({ currentTime: 65, duration: 200, onSeek: vi.fn() })

    expect(screen.getByTestId('scrubber-current-time')).toHaveTextContent(
      '01:05',
    )
    const durationBtn = screen.getByTestId('scrubber-duration')
    expect(durationBtn).toHaveTextContent('03:20')

    fireEvent.click(durationBtn)
    expect(durationBtn).toHaveTextContent('-02:15')
  })

  it('seeks with keyboard arrow, shift-arrow, home, and end keys', () => {
    const onSeek = vi.fn()
    renderScrubber({ currentTime: 50, duration: 200, onSeek })

    const slider = screen.getByTestId('player-scrubber')
    fireEvent.keyDown(slider, { key: 'ArrowRight' })
    expect(onSeek).toHaveBeenLastCalledWith(55)

    fireEvent.keyDown(slider, { key: 'ArrowLeft', shiftKey: true })
    expect(onSeek).toHaveBeenLastCalledWith(35)

    fireEvent.keyDown(slider, { key: 'Home' })
    expect(onSeek).toHaveBeenLastCalledWith(0)

    fireEvent.keyDown(slider, { key: 'End' })
    expect(onSeek).toHaveBeenLastCalledWith(200)
  })

  it('commits a seek on pointer down and pointer up', () => {
    const onSeek = vi.fn()
    renderScrubber({ currentTime: 0, duration: 100, onSeek })

    const slider = screen.getByTestId('player-scrubber')
    vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      width: 200,
      top: 0,
      height: 20,
      right: 200,
      bottom: 20,
    })

    fireEvent(
      slider,
      new MouseEvent('pointerdown', { bubbles: true, clientX: 50 }),
    )
    fireEvent(
      slider,
      new MouseEvent('pointermove', { bubbles: true, clientX: 100 }),
    )
    fireEvent(
      slider,
      new MouseEvent('pointerup', { bubbles: true, clientX: 100 }),
    )

    expect(onSeek).toHaveBeenCalledWith(50)
  })

  it('does not seek when disabled', () => {
    const onSeek = vi.fn()
    renderScrubber({ currentTime: 10, duration: 100, disabled: true, onSeek })

    const slider = screen.getByTestId('player-scrubber')
    fireEvent.keyDown(slider, { key: 'ArrowRight' })
    expect(onSeek).not.toHaveBeenCalled()
  })

  it('highlights the DJ mix-out zone when a transition plan is provided', () => {
    renderScrubber({
      currentTime: 185,
      duration: 200,
      onSeek: vi.fn(),
      djTransition: { type: 'blend', outStart: 180, outEnd: 200 },
    })

    const zone = screen.getByTestId('scrubber-dj-zone')
    expect(zone).toHaveStyle({ left: '90%', width: '10%' })
  })
})
