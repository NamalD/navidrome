import React, { useState } from 'react'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { ThemeProvider, createTheme } from '@material-ui/core/styles'
import { afterEach, describe, expect, it, vi } from 'vitest'
import DjFeedback from './DjFeedback'
import DjTransitionHud from './DjTransitionHud'
import { feedbackKey, pairToRate, tagsFor } from './dj/feedback'

const theme = createTheme({ palette: { type: 'dark' } })

// Stands in for useDjPlayback's feedbackFor / rateMix / commentMix, keeping ratings in state.
const Harness = ({ pair, variant, rateSpy, commentSpy, failRate = false }) => {
  const [store, setStore] = useState({})
  const feedbackFor = (from, to, target) =>
    store[feedbackKey(from, to, target)] || null
  const rateMix = async (args) => {
    rateSpy?.(args)
    if (failRate) return { error: true }
    const key = feedbackKey(args.fromId, args.toId, args.target)
    const entry = {
      ...store[key],
      id: `fb-${key}`,
      rating: args.rating,
      comment: store[key]?.comment || '',
      tags: [],
    }
    setStore((s) => ({ ...s, [key]: entry }))
    return entry
  }
  const commentMix = async (args) => {
    commentSpy?.(args)
    const key = feedbackKey(args.fromId, args.toId, args.target)
    const entry = { ...store[key], comment: args.comment, tags: args.tags }
    setStore((s) => ({ ...s, [key]: entry }))
    return entry
  }
  return (
    <DjFeedback
      pair={pair}
      variant={variant}
      feedbackFor={feedbackFor}
      rateMix={rateMix}
      commentMix={commentMix}
      fromTitle="Song A"
      toTitle="Song B"
    />
  )
}

const renderIn = (ui) =>
  render(<ThemeProvider theme={theme}>{ui}</ThemeProvider>)

const pair = { fromId: 'a', toId: 'b', during: 'mix' }

describe('pairToRate', () => {
  const a = { uuid: '1', trackId: 'a' }
  const b = { uuid: '2', trackId: 'b' }
  const c = { uuid: '3', trackId: 'c' }

  it('rates the mix under way, else the mix that brought the playing song in', () => {
    expect(
      pairToRate({ current: b, nextItem: c, prevItem: a, isMixing: true }),
    ).toEqual({ fromId: 'b', toId: 'c', during: 'mix' })
    expect(
      pairToRate({ current: b, nextItem: c, prevItem: a, isMixing: false }),
    ).toEqual({ fromId: 'a', toId: 'b', during: 'after' })
  })

  it('has nothing to rate for the first song, radio, or a mix with no next song', () => {
    expect(pairToRate({ current: a, nextItem: b, isMixing: false })).toBe(null)
    expect(pairToRate({ current: { ...b, isRadio: true }, prevItem: a })).toBe(
      null,
    )
    expect(pairToRate({ current: a, isMixing: true })).toBe(null)
  })

  it('offers tags for the thumb direction', () => {
    expect(tagsFor('transition', -1)).toContain('clashed')
    expect(tagsFor('song', 1)).toContain('great pick')
  })
})

describe('<DjFeedback />', () => {
  afterEach(cleanup)

  it('saves a thumb in one click, then a comment and tags on the same rating', async () => {
    const rateSpy = vi.fn()
    const commentSpy = vi.fn()
    renderIn(<Harness pair={pair} rateSpy={rateSpy} commentSpy={commentSpy} />)

    fireEvent.click(screen.getByLabelText('Transition: thumbs down'))
    expect(rateSpy).toHaveBeenCalledWith({
      fromId: 'a',
      toId: 'b',
      target: 'transition',
      rating: -1,
      during: 'mix',
    })

    const box = await screen.findByTestId('dj-feedback-comment')
    expect(screen.getByTestId('dj-feedback-popover')).toHaveTextContent(
      'What made the transition bad?',
    )
    fireEvent.click(screen.getByRole('button', { name: 'clashed' }))
    fireEvent.change(box, { target: { value: 'bass fought for 8 bars' } })
    fireEvent.click(screen.getByTestId('dj-feedback-save'))

    await waitFor(() =>
      expect(commentSpy).toHaveBeenCalledWith({
        fromId: 'a',
        toId: 'b',
        target: 'transition',
        comment: 'bass fought for 8 bars',
        tags: ['clashed'],
      }),
    )
    await waitFor(() =>
      expect(screen.queryByTestId('dj-feedback-popover')).toBeNull(),
    )
    expect(
      screen.getAllByLabelText('Transition: thumbs down')[0],
    ).toHaveAttribute('aria-pressed', 'true')
  })

  it('rates the song choice separately from the transition', async () => {
    const rateSpy = vi.fn()
    renderIn(<Harness pair={pair} rateSpy={rateSpy} />)
    fireEvent.click(screen.getByLabelText('Song choice: thumbs up'))
    await screen.findByTestId('dj-feedback-comment')
    expect(rateSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ target: 'song', rating: 1 }),
    )
    expect(screen.getByTestId('dj-feedback-popover')).toHaveTextContent(
      'What made the song choice good?',
    )
  })

  it('opens both thumbs from the compact button', async () => {
    const rateSpy = vi.fn()
    renderIn(<Harness pair={pair} variant="compact" rateSpy={rateSpy} />)
    expect(screen.queryByLabelText('Song choice: thumbs up')).toBeNull()
    fireEvent.click(screen.getByTestId('dj-feedback-open'))
    const popover = await screen.findByTestId('dj-feedback-popover')
    expect(popover).toHaveTextContent('Song A → Song B')
    fireEvent.click(screen.getByLabelText('Song choice: thumbs up'))
    expect(rateSpy).toHaveBeenCalledWith(
      expect.objectContaining({ target: 'song', rating: 1 }),
    )
    await waitFor(() =>
      expect(screen.getByTestId('dj-feedback-open')).toHaveTextContent(
        'Rated 1/2',
      ),
    )
  })

  it('downloads all ratings with the login token', async () => {
    localStorage.setItem('token', 'tok')
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      blob: async () => new Blob(['{}\n']),
    })
    vi.stubGlobal('fetch', fetchMock)
    URL.createObjectURL = vi.fn(() => 'blob:x')
    URL.revokeObjectURL = vi.fn()
    try {
      renderIn(<Harness pair={pair} variant="compact" />)
      fireEvent.click(screen.getByTestId('dj-feedback-open'))
      fireEvent.click(await screen.findByTestId('dj-feedback-download'))
      await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalled())
      const [url, opts] = fetchMock.mock.calls[0]
      expect(url).toMatch(/\/api\/dj\/feedback$/)
      expect(opts.headers.get('X-ND-Authorization')).toBe('Bearer tok')
    } finally {
      vi.unstubAllGlobals()
      localStorage.removeItem('token')
    }
  })

  it('says so when a thumb could not be saved', async () => {
    renderIn(<Harness pair={pair} failRate />)
    fireEvent.click(screen.getByLabelText('Transition: thumbs up'))
    expect(
      await screen.findByText("Couldn't save. Try again."),
    ).toBeInTheDocument()
  })

  it('shows thumbs in the DJ overlay during a mix and a Rate button after it', () => {
    const base = {
      enabled: true,
      active: true,
      status: 'ready',
      feedbackFor: () => null,
      rateMix: vi.fn(),
      commentMix: vi.fn(),
      prevItem: { uuid: '0', trackId: 'z' },
      nextItem: { uuid: '2', trackId: 'b', song: { title: 'Next' } },
      transition: { type: 'blend', outStart: 100, outEnd: 120, bars: 8 },
    }
    const current = { uuid: '1', trackId: 'a', song: { title: 'Now' } }
    const { rerender } = renderIn(
      <DjTransitionHud
        djStatus={base}
        currentItem={current}
        currentTime={110}
      />,
    )
    expect(screen.getByTestId('dj-feedback')).toBeInTheDocument()

    rerender(
      <ThemeProvider theme={theme}>
        <DjTransitionHud
          djStatus={base}
          currentItem={current}
          currentTime={20}
        />
      </ThemeProvider>,
    )
    expect(screen.queryByTestId('dj-feedback')).toBeNull()
    expect(screen.getByTestId('dj-feedback-open')).toBeInTheDocument()
  })
})
