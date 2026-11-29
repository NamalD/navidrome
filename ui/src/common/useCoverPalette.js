import { useEffect, useMemo, useState } from 'react'
import {
  extractCoverPalette,
  getCachedCoverPalette,
  resolveThemePalette,
} from '../utils/coverColor'

export const useCoverPalette = (imageUrl, isDark = true) => {
  const [rawPalette, setRawPalette] = useState(() => {
    const cached = getCachedCoverPalette(imageUrl)
    return cached !== undefined ? cached : null
  })

  useEffect(() => {
    if (!imageUrl) {
      setRawPalette(null)
      return undefined
    }

    const cached = getCachedCoverPalette(imageUrl)
    if (cached !== undefined) {
      setRawPalette(cached)
      return undefined
    }

    let cancelled = false
    extractCoverPalette(imageUrl).then((extracted) => {
      if (!cancelled) {
        setRawPalette(extracted)
      }
    })

    return () => {
      cancelled = true
    }
  }, [imageUrl])

  return useMemo(
    () => resolveThemePalette(rawPalette, isDark),
    [rawPalette, isDark],
  )
}

export default useCoverPalette
