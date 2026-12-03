import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ThemeProvider, createTheme } from '@material-ui/core/styles'
import { afterEach, describe, expect, it } from 'vitest'
import DjExplanation from './DjExplanation'
import { describePick } from './dj/explain'
import QueuePanel from './QueuePanel'

const theme = createTheme({ palette: { type: 'dark' } })
const renderIn = (ui) =>
  render(<ThemeProvider theme={theme}>{ui}</ThemeProvider>)

const setPlan = {
  songId: 'b',
  transition: { type: 'blend', bars: 16 },
  explain: {
    how: 'set',
    step: 2,
    rank: 3,
    candidates: 412,
    pickedFrom: 3,
    setRank: 1,
    total: 0.71,
    factors: [
      {
        name: 'sound',
        label:
          'Sound (style and texture): closer to the set so far than 92% of the other songs it could pick',
        score: 0.92,
        weight: 0.38,
        points: 0.35,
        details: ['Styles in both: IDM, Glitch'],
      },
      {
        name: 'lyrics',
        label: 'Lyrics not compared: Song B has no lyric mood',
        points: 0,
      },
      {
        name: 'tempo',
        label: 'Tempo 124 → 126 BPM',
        score: 0.95,
        weight: 0.25,
        points: 0.24,
      },
      {
        name: 'spacing',
        label: 'Same artist or album played recently',
        points: -0.1,
      },
    ],
    runnersUp: [{ songId: 'c', label: 'Artist C - Song C', total: 0.74 }],
  },
}

describe('describePick', () => {
  it('explains a set pick, a single pick and a queued song in words', () => {
    const set = describePick(setPlan.explain).join(' ')
    expect(set).toContain('Ranked 3rd of 412 songs')
    expect(set).toContain('song 2 of the run')
    expect(set).toContain('the 1st best of the 3 best runs')
    expect(
      describePick({ how: 'next', rank: 1, candidates: 9, pickedFrom: 5 }).join(
        ' ',
      ),
    ).toContain('at random among the 5 best-scoring songs')
    expect(describePick({ how: 'queued' })[0]).toContain('You queued this song')
    expect(describePick({ how: 'set', walk: 'build' })).toEqual(
      expect.arrayContaining(['The set is following the "build" mood walk.']),
    )
  })
})

describe('<DjExplanation />', () => {
  afterEach(cleanup)

  it('shows the score parts, penalties, runners-up and planned mix', () => {
    renderIn(
      <DjExplanation plan={setPlan} fromTitle="Song A" toTitle="Song B" />,
    )
    fireEvent.click(screen.getByTestId('dj-explain-open'))
    const pop = screen.getByTestId('dj-explain-popover')
    expect(pop).toHaveTextContent('Song A → Song B')
    expect(screen.getByTestId('dj-explain-factor-tempo')).toHaveTextContent(
      'Tempo 124 → 126 BPM',
    )
    expect(screen.getByTestId('dj-explain-factor-spacing')).toHaveTextContent(
      '−0.10',
    )
    expect(screen.getByTestId('dj-explain-details-sound')).toHaveTextContent(
      'Styles in both: IDM, Glitch',
    )
    expect(screen.getByTestId('dj-explain-factor-lyrics')).toHaveTextContent(
      /Lyrics not compared: Song B has no lyric mood\s*–$/,
    )
    expect(pop).toHaveTextContent('0.71 of 1')
    expect(pop).toHaveTextContent('Artist C - Song C (0.74)')
    expect(pop).toHaveTextContent('Blend · 16 bars')
  })

  it('says why there is no explanation for a song planned before Debug mode was on', () => {
    renderIn(
      <DjExplanation plan={{ songId: 'b', transition: { type: 'fade' } }} />,
    )
    fireEvent.click(screen.getByTestId('dj-explain-open'))
    expect(screen.getByTestId('dj-explain-popover')).toHaveTextContent(
      'planned while Debug mode was off',
    )
  })
})

describe('<QueuePanel /> in Debug mode', () => {
  afterEach(cleanup)
  const queue = [
    { uuid: 'u-1', trackId: 'a', name: 'Song A', song: { title: 'Song A' } },
    { uuid: 'u-2', trackId: 'b', name: 'Song B', song: { title: 'Song B' } },
    { uuid: 'u-3', trackId: 'x', name: 'Song X', song: { title: 'Song X' } },
  ]
  const planForPair = (from, to) =>
    from === 'a' && to === 'b' ? setPlan : null

  it('shows Why? only on songs with a plan, and only in Debug mode', () => {
    const { rerender } = renderIn(
      <QueuePanel
        queue={queue}
        activeIndex={0}
        djStatus={{ active: true, debugMode: true, planForPair }}
      />,
    )
    expect(screen.getAllByTestId('dj-explain-open')).toHaveLength(1)
    rerender(
      <ThemeProvider theme={theme}>
        <QueuePanel
          queue={queue}
          activeIndex={0}
          djStatus={{ active: true, debugMode: false, planForPair }}
        />
      </ThemeProvider>,
    )
    expect(screen.queryByTestId('dj-explain-open')).toBeNull()
  })
})
