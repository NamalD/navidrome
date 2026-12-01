const MAX_CACHE_ENTRIES = 100
const SAMPLE_SIZE = 24
const paletteCache = new Map()
const inFlightExtractions = new Map()

const clamp = (value, min, max) => Math.min(max, Math.max(min, value))

export const rgbToHsl = (r, g, b) => {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const l = (max + min) / 2
  const d = max - min

  if (d === 0) return { h: 0, s: 0, l }

  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6
  else if (max === gn) h = ((bn - rn) / d + 2) / 6
  else h = ((rn - gn) / d + 4) / 6

  return { h: h * 360, s, l }
}

export const hslToRgb = (h, s, l) => {
  const hn = (((h % 360) + 360) % 360) / 360
  if (s === 0) {
    const v = Math.round(l * 255)
    return { r: v, g: v, b: v }
  }

  const hue2rgb = (p, q, t) => {
    let tt = t
    if (tt < 0) tt += 1
    if (tt > 1) tt -= 1
    if (tt < 1 / 6) return p + (q - p) * 6 * tt
    if (tt < 1 / 2) return q
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6
    return p
  }

  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  return {
    r: Math.round(hue2rgb(p, q, hn + 1 / 3) * 255),
    g: Math.round(hue2rgb(p, q, hn) * 255),
    b: Math.round(hue2rgb(p, q, hn - 1 / 3) * 255),
  }
}

const relativeLuminance = ({ r, g, b }) => {
  const toLinear = (c) => {
    const srgb = c / 255
    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b)
}

const hueDistance = (a, b) => {
  const diff = Math.abs(a - b) % 360
  return diff > 180 ? 360 - diff : diff
}

/**
 * Extracts a primary and secondary vibrant swatch from raw RGBA image pixels.
 * Returns null if the image is essentially monochrome/empty so the active theme
 * keeps its own palette.
 */
export const extractPaletteFromPixels = (data) => {
  if (!data || data.length < 4) return null

  const bucketCount = 12
  const buckets = Array.from({ length: bucketCount }, () => ({
    weight: 0,
    r: 0,
    g: 0,
    b: 0,
  }))

  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3]
    if (a < 160) continue

    const r = data[i]
    const g = data[i + 1]
    const b = data[i + 2]
    const { h, s, l } = rgbToHsl(r, g, b)

    // Skip very dark, very bright, or near-gray pixels so accent stays rich.
    if (s < 0.14 || l < 0.08 || l > 0.92) continue

    // Favor well-saturated, mid-tone pixels.
    const lightnessWeight = 1 - Math.abs(l - 0.5) * 1.15
    const weight = (s * s + 0.1) * Math.max(0.15, lightnessWeight)
    const idx = Math.floor((h % 360) / (360 / bucketCount)) % bucketCount
    const bucket = buckets[idx]
    bucket.weight += weight
    bucket.r += r * weight
    bucket.g += g * weight
    bucket.b += b * weight
  }

  const ranked = buckets
    .filter((b) => b.weight > 0)
    .map((b) => {
      const avg = {
        r: Math.round(b.r / b.weight),
        g: Math.round(b.g / b.weight),
        b: Math.round(b.b / b.weight),
      }
      const hsl = rgbToHsl(avg.r, avg.g, avg.b)
      return { weight: b.weight, rgb: avg, hsl }
    })
    .sort((a, b) => b.weight - a.weight)

  if (ranked.length === 0) return null

  const primary = ranked[0]
  // Pick a distinct secondary swatch when one has meaningful weight.
  const secondaryCandidate = ranked.find(
    (entry) =>
      entry !== primary &&
      entry.weight >= primary.weight * 0.18 &&
      hueDistance(entry.hsl.h, primary.hsl.h) >= 35,
  )

  const secondaryRgb = secondaryCandidate
    ? secondaryCandidate.rgb
    : hslToRgb(
        primary.hsl.h + 32,
        clamp(primary.hsl.s * 0.85, 0.25, 0.85),
        clamp(primary.hsl.l, 0.3, 0.65),
      )

  return {
    primary: primary.rgb,
    secondary: secondaryRgb,
  }
}

/**
 * Normalizes a swatch into a calm, perceptually balanced RGB color suitable
 * for large full-viewport ambient backdrops. High-luminance neon hues (such as
 * chartreuse / lime green around 80 deg) receive extra chroma damping and
 * Rec.709 luminance normalization so they read as atmospheric rather than loud.
 */
const tameBackdropColor = (hsl, isDark) => {
  const limeProximity = Math.max(0, 1 - hueDistance(hsl.h, 82) / 52)
  const compressedSat = hsl.s / (1 + hsl.s * 0.75)
  const maxSat = (isDark ? 0.5 : 0.44) - limeProximity * 0.14
  const minSat = isDark ? 0.2 : 0.18
  let s = clamp(compressedSat, minSat, maxSat)

  const targetLum = isDark
    ? 0.13 - limeProximity * 0.028
    : 0.48 + limeProximity * 0.03

  const solveLightness = (sat) => {
    let lo = isDark ? 0.14 : 0.42
    let hi = isDark ? 0.54 : 0.82
    for (let i = 0; i < 12; i++) {
      const mid = (lo + hi) / 2
      if (relativeLuminance(hslToRgb(hsl.h, sat, mid)) < targetLum) lo = mid
      else hi = mid
    }
    return (lo + hi) / 2
  }

  let rgb = hslToRgb(hsl.h, s, solveLightness(s))
  const maxSpread =
    (isDark ? 96 : 64) - Math.round(limeProximity * (isDark ? 24 : 14))
  const spread = Math.max(rgb.r, rgb.g, rgb.b) - Math.min(rgb.r, rgb.g, rgb.b)
  if (spread > maxSpread) {
    s = clamp(s * (maxSpread / spread), minSat * 0.75, maxSat)
    rgb = hslToRgb(hsl.h, s, solveLightness(s))
  }

  return rgb
}

/**
 * Adapts a raw extracted swatch pair into theme-safe, high-contrast CSS tokens.
 */
export const resolveThemePalette = (rawPalette, isDark = true) => {
  if (!rawPalette?.primary) return null

  const secondarySource = rawPalette.secondary || rawPalette.primary
  const pHsl = rgbToHsl(
    rawPalette.primary.r,
    rawPalette.primary.g,
    rawPalette.primary.b,
  )
  const sHsl = rgbToHsl(secondarySource.r, secondarySource.g, secondarySource.b)

  const accentRgbObj = hslToRgb(
    pHsl.h,
    clamp(pHsl.s, isDark ? 0.45 : 0.5, isDark ? 0.84 : 0.82),
    clamp(pHsl.l, isDark ? 0.58 : 0.34, isDark ? 0.72 : 0.46),
  )

  const glowRgbObj = hslToRgb(
    pHsl.h,
    clamp(pHsl.s, 0.42, 0.82),
    clamp(pHsl.l, isDark ? 0.38 : 0.52, isDark ? 0.54 : 0.66),
  )

  const secondaryRgbObj = hslToRgb(
    sHsl.h,
    clamp(sHsl.s, 0.38, 0.78),
    clamp(sHsl.l, isDark ? 0.36 : 0.5, isDark ? 0.54 : 0.66),
  )

  const backdropPrimaryObj = tameBackdropColor(pHsl, isDark)
  const backdropSecondaryObj = tameBackdropColor(sHsl, isDark)

  const accent = `rgb(${accentRgbObj.r}, ${accentRgbObj.g}, ${accentRgbObj.b})`
  const accentRgb = `${accentRgbObj.r}, ${accentRgbObj.g}, ${accentRgbObj.b}`
  const glowRgb = `${glowRgbObj.r}, ${glowRgbObj.g}, ${glowRgbObj.b}`
  const secondaryRgb = `${secondaryRgbObj.r}, ${secondaryRgbObj.g}, ${secondaryRgbObj.b}`
  const backdropPrimaryRgb = `${backdropPrimaryObj.r}, ${backdropPrimaryObj.g}, ${backdropPrimaryObj.b}`
  const backdropSecondaryRgb = `${backdropSecondaryObj.r}, ${backdropSecondaryObj.g}, ${backdropSecondaryObj.b}`
  const lum = relativeLuminance(accentRgbObj)
  const accentContrastText = lum > 0.36 ? '#111318' : '#ffffff'

  return {
    accent,
    accentRgb,
    accentContrastText,
    glowRgb,
    secondaryRgb,
    backdropPrimaryRgb,
    backdropSecondaryRgb,
  }
}

const cacheSet = (key, value) => {
  if (paletteCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = paletteCache.keys().next().value
    paletteCache.delete(oldest)
  }
  paletteCache.set(key, value)
}

export const getCachedCoverPalette = (url) =>
  url && paletteCache.has(url) ? paletteCache.get(url) : undefined

export const extractCoverPalette = (imageUrl) => {
  if (
    !imageUrl ||
    typeof window === 'undefined' ||
    typeof document === 'undefined'
  ) {
    return Promise.resolve(null)
  }
  if (paletteCache.has(imageUrl)) {
    return Promise.resolve(paletteCache.get(imageUrl))
  }
  if (inFlightExtractions.has(imageUrl)) {
    return inFlightExtractions.get(imageUrl)
  }

  const pending = new Promise((resolve) => {
    const finish = (value) => {
      inFlightExtractions.delete(imageUrl)
      resolve(value)
    }

    const img = new window.Image()
    img.crossOrigin = 'anonymous'
    img.decoding = 'async'

    img.onload = () => {
      try {
        const canvas = document.createElement('canvas')
        canvas.width = SAMPLE_SIZE
        canvas.height = SAMPLE_SIZE
        const ctx = canvas.getContext('2d', { willReadFrequently: true })
        if (!ctx) {
          finish(null)
          return
        }
        ctx.drawImage(img, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE)
        const { data } = ctx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE)
        const result = extractPaletteFromPixels(data)
        cacheSet(imageUrl, result)
        finish(result)
      } catch {
        // Cross-origin tainted canvas or unavailable 2d context; degrade gracefully.
        finish(null)
      }
    }

    img.onerror = () => {
      finish(null)
    }

    img.src = imageUrl
  })

  inFlightExtractions.set(imageUrl, pending)
  return pending
}
