/* eslint-disable react-refresh/only-export-components */
import React, {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
} from 'react'

const noop = () => {}

const fallbackState = {
  desktopLyricsProps: null,
  desktopQueueProps: null,
}

const fallbackActions = {
  setDesktopLyricsProps: noop,
  setDesktopQueueProps: noop,
}

const LyricsLayoutStateContext = createContext(fallbackState)
const LyricsLayoutActionsContext = createContext(fallbackActions)

export const LyricsLayoutProvider = ({ children }) => {
  const [desktopLyricsProps, setDesktopLyricsPropsState] = useState(null)
  const [desktopQueueProps, setDesktopQueuePropsState] = useState(null)

  const setDesktopLyricsProps = useCallback((nextProps) => {
    setDesktopLyricsPropsState(nextProps || null)
  }, [])

  const setDesktopQueueProps = useCallback((nextProps) => {
    setDesktopQueuePropsState(nextProps || null)
  }, [])

  const stateValue = useMemo(
    () => ({
      desktopLyricsProps,
      desktopQueueProps,
    }),
    [desktopLyricsProps, desktopQueueProps],
  )

  const actionsValue = useMemo(
    () => ({
      setDesktopLyricsProps,
      setDesktopQueueProps,
    }),
    [setDesktopLyricsProps, setDesktopQueueProps],
  )

  return (
    <LyricsLayoutActionsContext.Provider value={actionsValue}>
      <LyricsLayoutStateContext.Provider value={stateValue}>
        {children}
      </LyricsLayoutStateContext.Provider>
    </LyricsLayoutActionsContext.Provider>
  )
}

export const useLyricsLayoutActions = () =>
  useContext(LyricsLayoutActionsContext)

export const useLyricsLayout = () => {
  const state = useContext(LyricsLayoutStateContext)
  const actions = useContext(LyricsLayoutActionsContext)
  return useMemo(() => ({ ...state, ...actions }), [state, actions])
}
