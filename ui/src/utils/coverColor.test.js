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
    expect(darkTokens.backdropPrimaryRgb).toMatch(/^\d+, \d+, \d+$/)
    expect(darkTokens.backdropSecondaryRgb).toMatch(/^\d+, \d+, \d+$/)
    expect(['#111318', '#ffffff']).toContain(darkTokens.accentContrastText)

    expect(lightTokens.accent).toMatch(/^rgb\(/)
    expect(lightTokens.accent).not.toBe(darkTokens.accent)
    expect(lightTokens.backdropPrimaryRgb).not.toBe(
      darkTokens.backdropPrimaryRgb,
    )
  })

  it('tames high-luminance neon covers like brat green (#8ACE00) for calm backdrops', () => {
    const parseRgb = (triplet) => {
      const [r, g, b] = triplet.split(',').map((n) => Number(n.trim()))
      return { r, g, b }
    }
    const relLum = ({ r, g, b }) => {
      const lin = (c) => {
        const s = c / 255
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
      }
      return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
    }

    // Charli xcx - brat (#8ACE00): 100% saturated chartreuse green
    const bratRaw = extractPaletteFromPixels(solidPixels(138, 206, 0))
    const bratDark = resolveThemePalette(bratRaw, true)
    const bratLight = resolveThemePalette(bratRaw, false)

    const darkBg = parseRgb(bratDark.backdropPrimaryRgb)
    const darkHsl = rgbToHsl(darkBg.r, darkBg.g, darkBg.b)
    // Still recognisably green-chartreuse, but desaturated and deep (never neon)
    expect(darkBg.g).toBeGreaterThan(darkBg.r)
    expect(darkBg.g).toBeGreaterThan(darkBg.b)
    expect(darkHsl.s).toBeLessThanOrEqual(0.42)
    expect(relLum(darkBg)).toBeLessThan(0.14)
    expect(
      Math.max(darkBg.r, darkBg.g, darkBg.b) -
        Math.min(darkBg.r, darkBg.g, darkBg.b),
    ).toBeLessThanOrEqual(76)

    const lightBg = parseRgb(bratLight.backdropPrimaryRgb)
    const lightHsl = rgbToHsl(lightBg.r, lightBg.g, lightBg.b)
    expect(lightBg.g).toBeGreaterThan(lightBg.r)
    expect(lightBg.g).toBeGreaterThan(lightBg.b)
    expect(lightHsl.s).toBeLessThanOrEqual(0.36)
    expect(
      Math.max(lightBg.r, lightBg.g, lightBg.b) -
        Math.min(lightBg.r, lightBg.g, lightBg.b),
    ).toBeLessThanOrEqual(56)
  })

  it('keeps backdrop perceptual luminance balanced across vivid hues', () => {
    const parseRgb = (triplet) => {
      const [r, g, b] = triplet.split(',').map((n) => Number(n.trim()))
      return { r, g, b }
    }
    const relLum = ({ r, g, b }) => {
      const lin = (c) => {
        const s = c / 255
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
      }
      return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
    }

    const vividCovers = [
      [138, 206, 0], // brat lime
      [245, 208, 0], // bright yellow
      [255, 0, 204], // neon magenta
      [0, 240, 255], // electric cyan
      [30, 80, 210], // royal blue
      [200, 30, 43], // crimson red
    ]

    for (const [r, g, b] of vividCovers) {
      const raw = extractPaletteFromPixels(solidPixels(r, g, b))
      const darkBg = parseRgb(resolveThemePalette(raw, true).backdropPrimaryRgb)
      const lightBg = parseRgb(
        resolveThemePalette(raw, false).backdropPrimaryRgb,
      )

      expect(relLum(darkBg)).toBeGreaterThan(0.08)
      expect(relLum(darkBg)).toBeLessThan(0.16)
      expect(relLum(lightBg)).toBeGreaterThan(0.42)
      expect(relLum(lightBg)).toBeLessThan(0.56)
    }
  })
})
