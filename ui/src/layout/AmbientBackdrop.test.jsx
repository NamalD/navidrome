import React from 'react'
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import AmbientBackdrop from './AmbientBackdrop'
import {
  buildAmbientGradient,
  selectActiveCoverUrl,
} from './ambientBackdropUtils'

describe('selectActiveCoverUrl', () => {
  it('returns null when queue is empty or missing', () => {
    expect(selectActiveCoverUrl(null)).toBeNull()
    expect(selectActiveCoverUrl({ queue: [] })).toBeNull()
  })

  it('prefers playIndex, then current.uuid, then savedPlayIndex, then first track', () => {
    const queue = [
      { uuid: 'a', cover: '/cover-a.jpg' },
      { uuid: 'b', cover: '/cover-b.jpg' },
      { uuid: 'c', cover: '/cover-c.jpg' },
    ]

    expect(
      selectActiveCoverUrl({
        queue,
        playIndex: 2,
        current: { uuid: 'a', cover: '/cover-a.jpg' },
        savedPlayIndex: 1,
      }),
    ).toBe('/cover-c.jpg')

    expect(
      selectActiveCoverUrl({
        queue,
        current: { uuid: 'b', cover: '/cover-b.jpg' },
        savedPlayIndex: 0,
      }),
    ).toBe('/cover-b.jpg')

    expect(
      selectActiveCoverUrl({
        queue,
        current: {},
        savedPlayIndex: 1,
      }),
    ).toBe('/cover-b.jpg')

    expect(selectActiveCoverUrl({ queue, current: {} })).toBe('/cover-a.jpg')
  })
})

describe('buildAmbientGradient', () => {
  it('returns null without a usable palette', () => {
    expect(buildAmbientGradient(null, true)).toBeNull()
    expect(buildAmbientGradient({}, true)).toBeNull()
  })

  it('uses backdrop tokens and calibrates lower opacity for light themes', () => {
    const palette = {
      backdropPrimaryRgb: '79, 97, 45',
      backdropSecondaryRgb: '52, 95, 62',
      glowRgb: '141, 188, 19',
      secondaryRgb: '40, 184, 23',
    }
    const darkGrad = buildAmbientGradient(palette, true)
    const lightGrad = buildAmbientGradient(palette, false)

    expect(darkGrad).toContain('rgba(79, 97, 45, 0.26)')
    expect(darkGrad).toContain('rgba(52, 95, 62, 0.17)')
    expect(darkGrad).not.toContain('141, 188, 19')

    expect(lightGrad).toContain('rgba(79, 97, 45, 0.18)')
    expect(lightGrad).toContain('rgba(52, 95, 62, 0.12)')
  })
})

describe('AmbientBackdrop', () => {
  const bratPalette = {
    backdropPrimaryRgb: '79, 97, 45',
    backdropSecondaryRgb: '52, 95, 62',
  }
  const bluePalette = {
    backdropPrimaryRgb: '73, 98, 166',
    backdropSecondaryRgb: '120, 83, 165',
  }

  it('renders inactive with zero-opacity layers when no palette is active', () => {
    render(
      <AmbientBackdrop coverPalette={null} isDark baseBackground="#303030" />,
    )

    const root = screen.getByTestId('ambient-backdrop')
    expect(root.getAttribute('data-ambient-active')).toBe('false')
    expect(root.style.backgroundColor).toBe('rgb(48, 48, 48)')
    expect(screen.getByTestId('ambient-backdrop-layer-0').style.opacity).toBe(
      '0',
    )
    expect(screen.getByTestId('ambient-backdrop-layer-1').style.opacity).toBe(
      '0',
    )
  })

  it('crossfades between alternating layers when the album palette changes and fades out cleanly', () => {
    const { rerender } = render(
      <AmbientBackdrop coverPalette={bratPalette} isDark />,
    )

    const layer0 = screen.getByTestId('ambient-backdrop-layer-0')
    const layer1 = screen.getByTestId('ambient-backdrop-layer-1')
    expect(
      screen
        .getByTestId('ambient-backdrop')
        .getAttribute('data-ambient-active'),
    ).toBe('true')
    expect(layer0.style.opacity).toBe('1')
    expect(layer0.style.backgroundImage).toContain('79, 97, 45')
    expect(layer1.style.opacity).toBe('0')

    // Switch to a second album -> layer 1 fades in while layer 0 fades out
    rerender(<AmbientBackdrop coverPalette={bluePalette} isDark />)
    expect(layer0.style.opacity).toBe('0')
    expect(layer1.style.opacity).toBe('1')
    expect(layer1.style.backgroundImage).toContain('73, 98, 166')

    // Clear palette (monochrome cover or cleared queue) -> both layers fade to 0
    // while retaining the outgoing gradient during transition
    rerender(<AmbientBackdrop coverPalette={null} isDark />)
    expect(
      screen
        .getByTestId('ambient-backdrop')
        .getAttribute('data-ambient-active'),
    ).toBe('false')
    expect(layer0.style.opacity).toBe('0')
    expect(layer1.style.opacity).toBe('0')
    expect(layer1.style.backgroundImage).toContain('73, 98, 166')
  })
})
