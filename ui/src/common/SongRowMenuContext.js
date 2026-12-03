import { createContext, useCallback, useRef, useState } from 'react'

export const RowMenuContext = createContext(null)
export const SongRowMenuContext = RowMenuContext

export const useRowContextMenu = ({ disabled = false } = {}) => {
  const openMenuRef = useRef(null)

  const handleContextMenu = useCallback(
    (e) => {
      if (e.shiftKey || disabled || !openMenuRef.current) {
        return
      }
      e.preventDefault()
      e.stopPropagation()
      openMenuRef.current(e.clientX, e.clientY)
    },
    [disabled],
  )

  return { openMenuRef, handleContextMenu }
}

export const usePositionContextMenu = () => {
  const [menuState, setMenuState] = useState(null)

  const openContextMenu = useCallback((e, record, extra = {}) => {
    if (e.shiftKey || !record || record.missing) {
      return
    }
    e.preventDefault()
    e.stopPropagation()
    setMenuState({
      record,
      anchorPosition: { left: e.clientX, top: e.clientY },
      ...extra,
    })
  }, [])

  const closeContextMenu = useCallback(() => {
    setMenuState(null)
  }, [])

  return { menuState, openContextMenu, closeContextMenu }
}
