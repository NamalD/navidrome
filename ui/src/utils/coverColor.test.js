import { describe, expect, it } from 'vitest'
import {
  extractPaletteFromPixels,
  hslToRgb,
  resolveThemePalette,
  rgbToHsl,
} from './coverColor'

const solidPixels = (r, g, b, a = 255, count = 16) => {
  const arr = new Uint8ClampedArray(count * 4)
  for (let i = 0; i < count; i++) {
    arr[i * 4] = r
    arr[i * 4 + 1] = g
    arr[i * 4 + 2] = b
    arr[i * 4 + 3] = a
  }
  return arr
}

describe('coverColor', () => {
  it('round-trips RGB through HSL', () => {
    const hsl = rgbToHsl(52, 152, 219)
    const rgb = hslToRgb(hsl.h, hsl.s, hsl.l)
    expect(Math.abs(rgb.r - 52)).toBeLessThanOrEqual(2)
    expect(Math.abs(rgb.g - 152)).toBeLessThanOrEqual(2)
    expect(Math.abs(rgb.b - 219)).toBeLessThanOrEqual(2)
  })

  it('returns null for monochrome/grayscale covers so the active theme stays clean', () => {
    expect(extractPaletteFromPixels(solidPixels(120, 120, 120))).toBeNull()
    expect(extractPaletteFromPixels(solidPixels(12, 12, 12))).toBeNull()
    expect(extractPaletteFromPixels(solidPixels(245, 245, 245))).toBeNull()
  })

  it('extracts primary and secondary swatches from colorful artwork', () => {
    const teal = solidPixels(20, 180, 165, 255, 20)
    const amber = solidPixels(235, 130, 35, 255, 10)
    const combined = new Uint8ClampedArray(teal.length + amber.length)
    combined.set(teal, 0)
    combined.set(amber, teal.length)

    const palette = extractPaletteFromPixels(combined)
    expect(palette).not.toBeNull()
    // Dominant swatch is teal-ish (green/blue higher than red)
    expect(palette.primary.g).toBeGreaterThan(palette.primary.r)
    // Secondary swatch is warm amber (red higher than blue)
    expect(palette.secondary.r).toBeGreaterThan(palette.secondary.b)
  })

  it('adapts extracted swatches for readable contrast in dark and light themes', () => {
    const raw = extractPaletteFromPixels(solidPixels(30, 80, 210))
    const darkTokens = resolveThemePalette(raw, true)
    const lightTokens = resolveThemePalette(raw, false)

    expect(darkTokens.accent).toMatch(/^rgb\(/)
    expect(darkTokens.accentRgb).toMatch(/^\d+, \d+, \d+$/)
    expect(['#111318', '#ffffff']).toContain(darkTokens.accentContrastText)

    expect(lightTokens.accent).toMatch(/^rgb\(/)
    expect(lightTokens.accent).not.toBe(darkTokens.accent)
  })
})
