import React, { useCallback, useMemo } from 'react'
import { useDispatch, useSelector } from 'react-redux'
import { Layout as RALayout, toggleSidebar } from 'react-admin'
import { alpha, makeStyles } from '@material-ui/core/styles'
import clsx from 'clsx'
import { HotKeys } from 'react-hotkeys'
import Menu from './Menu'
import AppBar from './AppBar'
import Notification from './Notification'
import useCurrentTheme from '../themes/useCurrentTheme'
import { useSearchRefocus } from '../common'
import useCoverPalette from '../common/useCoverPalette'
import LyricsLayoutFrame from './LyricsLayoutFrame'
import AmbientBackdrop from './AmbientBackdrop'
import { selectActiveCoverUrl } from './ambientBackdropUtils'

const stripImportant = (value) =>
  typeof value === 'string'
    ? value.replace(/\s*!important\s*$/i, '').trim()
    : null

const resolveBaseBackground = (theme, isDark) => {
  const rootBg = stripImportant(
    theme.overrides?.RaLayout?.root?.backgroundColor,
  )
  if (rootBg && rootBg !== 'inherit' && rootBg !== 'transparent') {
    return rootBg
  }
  return theme.palette?.background?.default || (isDark ? '#303030' : '#fafafa')
}

const resolveTranslucentPaper = (theme, isDark) => {
  const listBg = stripImportant(
    theme.overrides?.RaList?.content?.backgroundColor,
  )
  if (listBg === 'inherit' || listBg === 'transparent') {
    return 'transparent'
  }
  const paperCandidate =
    listBg ||
    stripImportant(theme.overrides?.MuiPaper?.root?.backgroundColor) ||
    theme.palette?.background?.paper ||
    (isDark ? '#424242' : '#ffffff')

  try {
    return alpha(paperCandidate, isDark ? 0.56 : 0.72)
  } catch {
    return null
  }
}

const useStyles = makeStyles(
  {
    root: {
      paddingBottom: (props) =>
        props.addPadding ? (props.isStudioNoir ? '88px' : '106px') : 0,
      transition: 'background-color 700ms ease',
      '& .RaLayout-content': {
        transition: 'background-color 700ms ease',
      },
      '& .RaList-content, & .NDAlbumSongs-content, & .NDPlaylistSongs-content':
        {
          transition: 'background-color 600ms ease',
        },
      '@media (prefers-reduced-motion: reduce)': {
        transition: 'none',
        '& .RaLayout-content': {
          transition: 'none',
        },
        '& .RaList-content, & .NDAlbumSongs-content, & .NDPlaylistSongs-content':
          {
            transition: 'none',
          },
      },
    },
    ambientActive: {
      '&$root': {
        backgroundColor: 'transparent',
      },
      '& .RaLayout-content': {
        backgroundColor: 'transparent',
        backgroundImage: 'none',
      },
      '& .RaListToolbar-toolbar': {
        backgroundColor: 'transparent',
      },
      '& .RaList-content, & .NDAlbumSongs-content, & .NDPlaylistSongs-content':
        {
          backgroundColor: (props) => props.translucentPaper || undefined,
        },
      '@media (min-width: 600px)': {
        '& .RaSidebar-fixed, & .RaSidebar-drawerPaper': {
          backgroundColor: 'transparent !important',
        },
      },
    },
  },
  { name: 'NDLayout' },
)

const Layout = (props) => {
  const theme = useCurrentTheme()
  const isDark = theme.palette?.type === 'dark'
  const queue = useSelector((state) => state.player?.queue)
  const activeCoverUrl = useSelector((state) =>
    selectActiveCoverUrl(state.player),
  )
  const isStudioNoir = Boolean(theme.studioNoir)
  const coverPalette = useCoverPalette(
    isStudioNoir ? null : activeCoverUrl,
    isDark,
  )
  const hasAmbient = Boolean(coverPalette) && !isStudioNoir

  const baseBackground = useMemo(
    () => resolveBaseBackground(theme, isDark),
    [theme, isDark],
  )
  const translucentPaper = useMemo(
    () => resolveTranslucentPaper(theme, isDark),
    [theme, isDark],
  )

  const classes = useStyles({
    addPadding: Array.isArray(queue) && queue.length > 0,
    isStudioNoir,
    translucentPaper,
  })
  const dispatch = useDispatch()
  useSearchRefocus()

  const keyHandlers = {
    TOGGLE_MENU: useCallback(() => dispatch(toggleSidebar()), [dispatch]),
  }

  return (
    <HotKeys handlers={keyHandlers}>
      <AmbientBackdrop
        coverPalette={coverPalette}
        isDark={isDark}
        baseBackground={baseBackground}
      />
      <RALayout
        {...props}
        className={clsx(classes.root, hasAmbient && classes.ambientActive)}
        menu={Menu}
        appBar={AppBar}
        theme={theme}
        notification={Notification}
      >
        <LyricsLayoutFrame>{props.children}</LyricsLayoutFrame>
      </RALayout>
    </HotKeys>
  )
}

export default Layout
