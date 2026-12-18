import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { ThemeProvider, createTheme } from '@material-ui/core/styles'
import { afterEach, describe, expect, it } from 'vitest'
import DjTransitionHud from './DjTransitionHud'
import { formatTransitionSummary, getDjMixProgress } from './djTransitionUtils'

const theme = createTheme({ palette: { type: 'dark' } })

const renderHud = (props) =>
  render(
    <ThemeProvider theme={theme}>
      <DjTransitionHud {...props} />
    </ThemeProvider>,
  )

describe('<DjTransitionHud />', () => {
  afterEach(cleanup)

  it('formats blend, echo, and fade transition summaries', () => {
    expect(
      formatTransitionSummary({ type: 'blend', bars: 8, semitones: 1 }),
    ).toBe('Blend · 8 bars · +1 st')
    expect(formatTransitionSummary({ type: 'echo', semitones: 0 })).toBe(
      'Echo out',
    )
    expect(formatTransitionSummary({ type: 'fade', semitones: -1 })).toBe(
      'Crossfade · -1 st',
    )
    expect(
      formatTransitionSummary({
        type: 'filter',
        bars: 16,
        loopOut: { start: 180, end: 188, repeats: 1 },
      }),
    ).toBe('Filter sweep · 16 bars · Loop')
    expect(formatTransitionSummary({ type: 'reverb' })).toBe('Reverb wash')
    expect(formatTransitionSummary({ type: 'cut' })).toBe('Drop cut')
    expect(formatTransitionSummary({ type: 'stem_blend', bars: 8 })).toBe(
      'Stem blend · 8 bars',
    )
    expect(formatTransitionSummary({ type: 'duck', bars: 8 })).toBe(
      'Sidechain duck · 8 bars',
    )
  })

  it('computes countdown before mix and progress during active mix', () => {
    const tr = { type: 'blend', outStart: 100, outEnd: 120 }
    expect(getDjMixProgress(tr, 92)).toEqual({
      isMixing: false,
      progress: 0,
      startsIn: 8,
    })
    expect(getDjMixProgress(tr, 110)).toEqual({
      isMixing: true,
      progress: 0.5,
      startsIn: 0,
    })
  })

  it('renders armed state with countdown, transition summary, and BPM', () => {
    renderHud({
      djStatus: {
        active: true,
        currentBpm: 124,
        nextItem: {
          uuid: 'n-1',
          name: 'Incoming Song',
          cover: '/next.jpg',
          song: { title: 'Incoming Song' },
        },
        transition: { type: 'blend', bars: 16, outStart: 180, outEnd: 210 },
      },
      currentTime: 168,
      isPlaying: true,
    })

    const hud = screen.getByTestId('dj-transition-hud')
    expect(hud).toHaveAttribute('data-mixing', 'false')
    expect(screen.getByText('Next: Incoming Song')).toBeInTheDocument()
    expect(screen.getByTestId('dj-mix-countdown')).toHaveTextContent('in 12s')
    expect(screen.getByTestId('dj-transition-summary')).toHaveTextContent(
      'Blend · 16 bars',
    )
    expect(screen.getByTestId('dj-current-bpm')).toHaveTextContent('124 BPM')
  })

  it('morphs into live mixing state with crossfade progress inside transition window', () => {
    renderHud({
      djStatus: {
        active: true,
        currentBpm: 124,
        nextItem: {
          uuid: 'n-1',
          name: 'Incoming Song',
          cover: '/next.jpg',
          song: { title: 'Incoming Song' },
        },
        transition: {
          type: 'blend',
          bars: 8,
          outStart: 180,
          outEnd: 200,
          bassSwapAt: 0.5,
        },
      },
      currentItem: { cover: '/current.jpg' },
      currentTime: 190,
      isPlaying: true,
    })

    const hud = screen.getByTestId('dj-transition-hud')
    expect(hud).toHaveAttribute('data-mixing', 'true')
    expect(screen.getByText('into Incoming Song')).toBeInTheDocument()
    expect(screen.getByTestId('dj-crossfade-progress')).toBeInTheDocument()
  })

  it('renders nothing when DJ mode is inactive', () => {
    renderHud({ djStatus: { active: false } })
    expect(screen.queryByTestId('dj-transition-hud')).toBeNull()
  })

  it('warns clearly when a song is not analysed yet', () => {
    renderHud({
      djStatus: {
        enabled: true,
        active: true,
        status: 'unanalysed',
        nextItem: { name: 'Next Track', song: { title: 'Next Track' } },
      },
      isPlaying: true,
    })

    const hud = screen.getByTestId('dj-transition-hud')
    expect(hud).toHaveAttribute('data-status', 'unanalysed')
    expect(
      screen.getByText('Not analysed yet — playing straight into Next Track'),
    ).toBeInTheDocument()
  })

  it('shows immediate feedback while planning or when unsupported', () => {
    const { rerender } = renderHud({
      djStatus: {
        enabled: true,
        active: true,
        status: 'planning',
        nextItem: { name: 'Next Track', song: { title: 'Next Track' } },
      },
    })
    expect(
      screen.getByText('Planning mix into Next Track…'),
    ).toBeInTheDocument()

    rerender(
      <ThemeProvider theme={theme}>
        <DjTransitionHud
          djStatus={{ enabled: true, active: false, status: 'unsupported' }}
        />
      </ThemeProvider>,
    )
    expect(
      screen.getByText('Not supported in this browser'),
    ).toBeInTheDocument()
  })

  it('uses a dynamic wrapping flex pill so controls never clip', () => {
    renderHud({
      djStatus: {
        active: true,
        currentBpm: 84,
        prevItem: { trackId: 'p-1', song: { title: 'Prev Song' } },
        nextItem: {
          trackId: 'n-1',
          name: 'Incoming Song',
          song: { title: 'Incoming Song' },
        },
        transition: { type: 'fade', outStart: 180, outEnd: 200 },
        rateMix: () => {},
        feedbackFor: () => null,
        moodForTrack: () => ({
          mood: { sad: 0.8, relaxed: 0.7 },
          autoMood: { sad: 0.8, relaxed: 0.7 },
          isOverride: false,
        }),
        updateTrackMood: () => {},
        walk: { preset: 'arc', length: 12 },
        walkStep: 0,
        canWalk: true,
        chooseWalk: () => {},
      },
      currentItem: { trackId: 'c-1', song: { title: 'Current Song' } },
      currentTime: 60,
      isPlaying: true,
    })

    const hud = screen.getByTestId('dj-transition-hud')
    const styles = window.getComputedStyle(hud)
    expect(styles.display).toBe('inline-flex')
    expect(styles.flexWrap).toBe('wrap')
    expect(styles.width).toBe('fit-content')
    expect(styles.maxWidth).toBe('min(100%, 1400px)')
    expect(screen.getByText('Next: Incoming Song')).toBeInTheDocument()
    expect(screen.getByTestId('dj-walk-trigger')).toHaveTextContent(
      'Warm-up → peak → cool-down · 0/12',
    )
  })

  it('renders an integrated full-width top seam in Studio Noir mode', () => {
    const noirTheme = createTheme({
      palette: { type: 'dark' },
      studioNoir: true,
    })
    render(
      <ThemeProvider theme={noirTheme}>
        <DjTransitionHud
          djStatus={{
            active: true,
            currentBpm: 125,
            nextItem: {
              uuid: 'n-2',
              name: 'Hold Tight',
              song: { title: 'Hold Tight' },
            },
            transition: { type: 'blend', bars: 8, outStart: 120, outEnd: 136 },
          }}
          currentTime={128}
          isPlaying
        />
      </ThemeProvider>,
    )

    const hud = screen.getByTestId('dj-transition-hud')
    expect(hud).toHaveAttribute('data-layout', 'seam')
    expect(hud).toHaveAttribute('data-mixing', 'true')
    const styles = window.getComputedStyle(hud)
    expect(styles.width).toBe('100%')
    expect(['0', '0px']).toContain(styles.borderRadius)
  })
})
