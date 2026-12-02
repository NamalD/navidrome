import React from 'react'
import { render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import config from '../config'
import { AlbumUnanalysedBadge, SongUnanalysedBadge } from './DjAnalysisBadge'

describe('DjAnalysisBadge', () => {
  const origEnabled = config.enableDJAnalysis

  beforeEach(() => {
    config.enableDJAnalysis = true
  })

  afterEach(() => {
    config.enableDJAnalysis = origEnabled
  })

  it('shows badge for an unanalysed song and hides it for analysed or missing songs', () => {
    const { rerender } = render(
      <SongUnanalysedBadge record={{ id: '1', djAnalysed: false }} />,
    )
    expect(screen.getByTestId('song-unanalysed-badge')).toHaveTextContent(
      'Unanalysed',
    )

    rerender(<SongUnanalysedBadge record={{ id: '1', djAnalysed: true }} />)
    expect(screen.queryByTestId('song-unanalysed-badge')).toBeNull()

    rerender(
      <SongUnanalysedBadge
        record={{ id: '1', djAnalysed: false, missing: true }}
      />,
    )
    expect(screen.queryByTestId('song-unanalysed-badge')).toBeNull()

    config.enableDJAnalysis = false
    rerender(<SongUnanalysedBadge record={{ id: '1', djAnalysed: false }} />)
    expect(screen.queryByTestId('song-unanalysed-badge')).toBeNull()
  })

  it('shows unanalysed and partial progress badges for albums', () => {
    const { rerender } = render(
      <AlbumUnanalysedBadge
        record={{ id: 'a1', songCount: 14, djAnalysedCount: 0 }}
        variant="inline"
      />,
    )
    expect(screen.getByTestId('album-unanalysed-badge')).toHaveTextContent(
      'Not analysed yet',
    )

    rerender(
      <AlbumUnanalysedBadge
        record={{ id: 'a1', songCount: 14, djAnalysedCount: 3 }}
        variant="inline"
      />,
    )
    expect(screen.getByTestId('album-unanalysed-badge')).toHaveTextContent(
      '3/14 analysed',
    )

    rerender(
      <AlbumUnanalysedBadge
        record={{ id: 'a1', songCount: 14, djAnalysedCount: 3 }}
        variant="overlay"
      />,
    )
    expect(screen.getByTestId('album-unanalysed-badge')).toHaveTextContent(
      '3/14',
    )

    rerender(
      <AlbumUnanalysedBadge
        record={{ id: 'a1', songCount: 14, djAnalysedCount: 14 }}
        variant="overlay"
      />,
    )
    expect(screen.queryByTestId('album-unanalysed-badge')).toBeNull()
  })
})
