/* eslint-disable react-refresh/only-export-components */
import React, {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
} from 'react'

const noop = () => {}

const fallbackContext = {
  desktopLyricsProps: null,
  setDesktopLyricsProps: noop,
  desktopQueueProps: null,
  setDesktopQueueProps: noop,
}

const LyricsLayoutContext = createContext(fallbackContext)

export const LyricsLayoutProvider = ({ children }) => {
  const [desktopLyricsProps, setDesktopLyricsPropsState] = useState(null)
  const [desktopQueueProps, setDesktopQueuePropsState] = useState(null)

  const setDesktopLyricsProps = useCallback((nextProps) => {
    setDesktopLyricsPropsState(nextProps || null)
  }, [])

  const setDesktopQueueProps = useCallback((nextProps) => {
    setDesktopQueuePropsState(nextProps || null)
  }, [])

  const value = useMemo(
    () => ({
      desktopLyricsProps,
      setDesktopLyricsProps,
      desktopQueueProps,
      setDesktopQueueProps,
    }),
    [
      desktopLyricsProps,
      setDesktopLyricsProps,
      desktopQueueProps,
      setDesktopQueueProps,
    ],
  )

  return (
    <LyricsLayoutContext.Provider value={value}>
      {children}
    </LyricsLayoutContext.Provider>
  )
}

export const useLyricsLayout = () => useContext(LyricsLayoutContext)
