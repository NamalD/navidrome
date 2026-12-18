import React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, it, beforeEach, expect, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'

import Downloader from './Downloader'
import { httpClient } from '../dataProvider'

const mockNotify = vi.fn()

vi.mock('react-admin', () => ({
  Title: () => null,
  useNotify: () => mockNotify,
  useTranslate: () => (key, options) =>
    options ? `${key} ${JSON.stringify(options)}` : key,
}))

vi.mock('../dataProvider', () => ({ httpClient: vi.fn() }))

const album = {
  title: 'Getting Killed',
  artist: 'Geese',
  year: 2025,
  artworkUrl: 'https://img.example/1.jpg',
  url: 'https://open.spotify.com/album/1',
}

const runningJob = {
  id: 'j1',
  url: album.url,
  title: 'Getting Killed',
  artist: 'Geese',
  status: 'running',
  tracksTotal: 11,
  tracksDone: 4,
  tracksFailed: 0,
  tracksSkipped: 0,
  currentTrack: 'Islands of Men',
}

const picks = {
  generatedAt: '2026-11-30T08:00:00Z',
  albums: [
    {
      title: '3D Country',
      artist: 'Geese',
      year: 2023,
      infoUrl: 'https://www.last.fm/music/Geese/3D+Country',
      reason: 'Similar to Fontaines D.C.',
      source: 'lastfm',
    },
  ],
}

// Answers the page's requests: the list of jobs, a search, the week's picks, and starting a download
const serve = ({
  jobs = [],
  results = [album],
  started = runningJob,
  suggestions = { albums: [] },
} = {}) =>
  httpClient.mockImplementation((url, options) => {
    if (options?.method === 'POST') {
      return Promise.resolve({ json: started })
    }
    if (url.includes('/downloader/search')) {
      return Promise.resolve({ json: results })
    }
    if (url.includes('/downloader/suggestions')) {
      return Promise.resolve({ json: suggestions })
    }
    return Promise.resolve({ json: jobs })
  })

const renderPage = (path = '/downloader') =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Downloader />
    </MemoryRouter>,
  )

const search = (text) => {
  fireEvent.change(screen.getByRole('textbox'), { target: { value: text } })
  fireEvent.submit(screen.getByRole('textbox').closest('form'))
}

describe('<Downloader />', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    // jsdom has no scrolling; Find scrolls up to the results
    window.scrollTo = vi.fn()
  })

  it('finds albums and downloads the one that is picked', async () => {
    serve()
    renderPage()

    search('getting killed')
    expect(await screen.findByText('Getting Killed')).toBeInTheDocument()
    expect(screen.getByText('Geese · 2025')).toBeInTheDocument()
    expect(httpClient).toHaveBeenCalledWith(
      '/api/downloader/search?q=getting%20killed',
    )

    fireEvent.click(screen.getByRole('button', { name: 'ra.action.download' }))
    await waitFor(() =>
      expect(httpClient).toHaveBeenCalledWith('/api/downloader/job', {
        method: 'POST',
        body: JSON.stringify(album),
      }),
    )
    // The album is now in the list of downloads and can't be asked for twice
    expect(
      await screen.findByRole('button', { name: 'downloader.downloading' }),
    ).toBeDisabled()
    expect(screen.getByText('Getting Killed · Geese')).toBeInTheDocument()
    expect(mockNotify).toHaveBeenCalledWith('downloader.queuedToast', 'info', {
      name: 'Getting Killed',
    })
  })

  it('downloads a pasted link without searching', async () => {
    serve()
    renderPage()

    search(' https://open.spotify.com/album/1 ')
    await waitFor(() =>
      expect(httpClient).toHaveBeenCalledWith('/api/downloader/job', {
        method: 'POST',
        body: JSON.stringify({ url: 'https://open.spotify.com/album/1' }),
      }),
    )
    expect(httpClient).not.toHaveBeenCalledWith(
      expect.stringContaining('/downloader/search'),
    )
  })

  it('shows how far each download is', async () => {
    serve({
      jobs: [
        runningJob,
        { ...runningJob, id: 'j2', status: 'queued', title: 'Queued album' },
        {
          ...runningJob,
          id: 'j3',
          status: 'failed',
          title: 'Broken album',
          error: 'no source',
        },
      ],
    })
    renderPage()

    expect(
      await screen.findByText(
        'downloader.status.running {"done":4,"total":11,"track":"Islands of Men"}',
      ),
    ).toBeInTheDocument()
    expect(screen.getByText('downloader.status.queued')).toBeInTheDocument()
    expect(
      screen.getByText('downloader.status.failed {"error":"no source"}'),
    ).toBeInTheDocument()
    // Only downloads that are still going have a progress bar
    expect(screen.getAllByRole('progressbar')).toHaveLength(2)
  })

  it('searches straight away when opened with ?q=', async () => {
    serve()
    renderPage('/downloader?q=getting%20killed')

    expect(await screen.findByText('Getting Killed')).toBeInTheDocument()
    expect(httpClient).toHaveBeenCalledWith(
      '/api/downloader/search?q=getting%20killed',
    )
    expect(screen.getByRole('textbox')).toHaveValue('getting killed')
  })

  it("shows the week's picks and finds one in the catalog", async () => {
    serve({ suggestions: picks })
    renderPage()

    expect(
      await screen.findByText('downloader.suggestions'),
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '3D Country' })).toHaveAttribute(
      'href',
      'https://www.last.fm/music/Geese/3D+Country',
    )
    expect(screen.getByText('Similar to Fontaines D.C.')).toBeInTheDocument()

    // Picks can be collapsed and expanded again
    const hideBtn = screen.getByRole('button', { name: 'downloader.hidePicks' })
    expect(hideBtn).toHaveAttribute('aria-expanded', 'true')
    fireEvent.click(hideBtn)
    await waitFor(() =>
      expect(screen.queryByRole('link', { name: '3D Country' })).toBeNull(),
    )
    const showBtn = screen.getByRole('button', { name: 'downloader.showPicks' })
    expect(showBtn).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(showBtn)
    expect(
      await screen.findByRole('link', { name: '3D Country' }),
    ).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'downloader.find' }))
    await waitFor(() =>
      expect(httpClient).toHaveBeenCalledWith(
        '/api/downloader/search?q=Geese%203D%20Country',
      ),
    )
    expect(screen.getByRole('textbox')).toHaveValue('Geese 3D Country')
  })

  it('has no picks section before the first list', async () => {
    serve()
    renderPage()
    await waitFor(() =>
      expect(httpClient).toHaveBeenCalledWith('/api/downloader/suggestions'),
    )
    expect(screen.queryByText('downloader.suggestions')).not.toBeInTheDocument()
  })

  it('says so when nothing is found', async () => {
    serve({ results: [] })
    renderPage()

    search('zzzz')
    expect(await screen.findByText('downloader.noResults')).toBeInTheDocument()
  })

  it('shows Last.fm listens beside search results that have a count', async () => {
    serve({
      results: [
        { ...album, lastfmListens: 4419891 },
        {
          title: 'Local Demo',
          artist: 'Geese',
          url: 'https://open.spotify.com/album/2',
        },
      ],
    })
    renderPage()

    search('geese')
    const listens = await screen.findAllByTestId('lastfm-listens')
    expect(listens).toHaveLength(1)
    expect(listens[0]).toHaveTextContent(
      'downloader.listensCompact {"count":"4.4M"}',
    )
  })

  it('warns when the download service fails', async () => {
    httpClient.mockImplementation((url) =>
      url.includes('/downloader/search')
        ? Promise.reject(new Error('Bad Gateway'))
        : Promise.resolve({ json: [] }),
    )
    renderPage()

    search('geese')
    await waitFor(() =>
      expect(mockNotify).toHaveBeenCalledWith('downloader.error', 'warning'),
    )
  })

  it('refreshes picks when a download finishes', async () => {
    vi.useFakeTimers()
    try {
      let jobCalls = 0
      let suggestionCalls = 0
      httpClient.mockImplementation((url) => {
        if (url.includes('/downloader/suggestions')) {
          suggestionCalls += 1
          return Promise.resolve({
            json:
              suggestionCalls === 1
                ? picks
                : {
                    generatedAt: picks.generatedAt,
                    albums: [
                      {
                        title: 'Next Best Pick',
                        artist: 'Fontaines D.C.',
                        source: 'lastfm',
                      },
                    ],
                  },
          })
        }
        jobCalls += 1
        return Promise.resolve({
          json: [
            jobCalls === 1
              ? runningJob
              : { ...runningJob, status: 'completed', tracksDone: 11 },
          ],
        })
      })

      renderPage()
      await vi.advanceTimersByTimeAsync(0)
      expect(screen.getByText('3D Country')).toBeInTheDocument()

      // Next job poll sees the download completed and refreshes suggestions
      await vi.advanceTimersByTimeAsync(3000)
      expect(screen.getByText('Next Best Pick')).toBeInTheDocument()
      expect(screen.queryByText('3D Country')).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('splits picks into a 3-up Featured Row and a Quiet Shelf and toggles the docked queue seam', async () => {
    const manyPicks = {
      generatedAt: '2026-12-18T08:00:00Z',
      albums: [
        {
          title: 'KiCk i',
          artist: 'Arca',
          year: 2020,
          reason: 'Seed: Jamie xx',
        },
        { title: 'Vessel', artist: 'LORN', year: 2012, reason: 'Seed: Burial' },
        {
          title: 'MAGDALENE',
          artist: 'FKA twigs',
          year: 2019,
          reason: 'Seed: Massive Attack',
        },
        {
          title: 'Cosmogramma',
          artist: 'Flying Lotus',
          year: 2010,
          reason: 'Seed: Skrillex',
        },
        {
          title: 'Tago Mago',
          artist: 'CAN',
          year: 1971,
          reason: 'Seed: Skepta',
        },
      ],
    }
    serve({ suggestions: manyPicks, jobs: [runningJob] })
    renderPage()

    const featured = await screen.findByTestId('picks-featured-row')
    const shelf = screen.getByTestId('picks-quiet-shelf')
    expect(featured).toHaveTextContent('KiCk i')
    expect(featured).toHaveTextContent('MAGDALENE')
    expect(shelf).toHaveTextContent('Cosmogramma')
    expect(shelf).toHaveTextContent('Tago Mago')
    expect(screen.getByTestId('picks-shelf-divider')).toBeInTheDocument()

    // Docked queue seam collapses and expands cleanly
    const bar = screen.getByTestId('download-queue-bar')
    expect(bar).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByTestId('download-queue-drawer')).toBeInTheDocument()
    fireEvent.click(bar)
    await waitFor(() =>
      expect(screen.queryByTestId('download-queue-drawer')).toBeNull(),
    )
    expect(bar).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(bar)
    expect(
      await screen.findByTestId('download-queue-drawer'),
    ).toBeInTheDocument()
  })
})
