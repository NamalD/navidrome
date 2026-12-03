import React, { useCallback, useContext, useEffect, useState } from 'react'
import PropTypes from 'prop-types'
import { useDispatch } from 'react-redux'
import {
  useDataProvider,
  useNotify,
  useRedirect,
  useTranslate,
} from 'react-admin'
import IconButton from '@material-ui/core/IconButton'
import Menu from '@material-ui/core/Menu'
import MenuItem from '@material-ui/core/MenuItem'
import MoreVertIcon from '@material-ui/icons/MoreVert'
import { makeStyles, useTheme } from '@material-ui/core/styles'
import clsx from 'clsx'
import {
  addTracks,
  DOWNLOAD_MENU_PLAY,
  openDownloadMenu,
  openShareMenu,
  playNext,
  playTracks,
  setDjMode,
  shuffleTracks,
} from '../actions'
import { httpClient } from '../dataProvider'
import { M3U_MIME_TYPE, REST_URL } from '../consts'
import config from '../config'
import { formatBytes } from '../utils'
import { fetchSequence, isDjSupported } from '../audioplayer/dj'
import { isWritable } from './playlistUtils.js'
import { RowMenuContext } from './SongRowMenuContext'

const useStyles = makeStyles({
  noWrap: {
    whiteSpace: 'nowrap',
  },
})

export const PlaylistContextMenu = ({
  record,
  className,
  headless,
  anchorPosition: anchorPositionProp,
  onClose,
  onAction,
}) => {
  const classes = useStyles()
  const theme = useTheme()
  const dispatch = useDispatch()
  const dataProvider = useDataProvider()
  const notify = useNotify()
  const translate = useTranslate()
  const redirect = useRedirect()
  const [anchorEl, setAnchorEl] = useState(null)
  const [internalAnchorPosition, setInternalAnchorPosition] = useState(null)
  const rowMenuRef = useContext(RowMenuContext)
  const menuZIndex = (theme?.zIndex?.modal ?? 1300) + 30

  const fetchTracks = useCallback(async () => {
    const res = await dataProvider.getList('playlistTrack', {
      pagination: { page: 1, perPage: 0 },
      sort: { field: 'id', order: 'ASC' },
      filter: { playlist_id: record.id },
    })
    const data = res.data.reduce(
      (acc, curr) => ({ ...acc, [curr.id]: curr }),
      {},
    )
    const ids = res.data.map((curr) => curr.id)
    return { data, ids, rows: res.data }
  }, [dataProvider, record?.id])

  const dispatchWithTracks = useCallback(
    (action) => {
      fetchTracks()
        .then(({ data, ids }) => {
          dispatch(action(data, ids))
        })
        .catch(() => {
          notify('ra.page.error', 'warning')
        })
    },
    [dispatch, fetchTracks, notify],
  )

  const handleSmartDjMix = useCallback(async () => {
    try {
      const { rows } = await fetchTracks()
      const entries = rows.filter((s) => s && !s.missing)
      if (entries.length === 0) return

      const trackIds = entries.map((s) => s.mediaFileId || s.id)
      const seq = await fetchSequence({ trackIds })
      let orderedEntries = entries
      if (seq?.trackIds?.length) {
        const buckets = new Map()
        for (const s of entries) {
          const tid = s.mediaFileId || s.id
          if (!buckets.has(tid)) buckets.set(tid, [])
          buckets.get(tid).push(s)
        }
        const ordered = []
        for (const tid of seq.trackIds) {
          const list = buckets.get(tid)
          if (list && list.length > 0) ordered.push(list.shift())
        }
        for (const leftover of buckets.values()) ordered.push(...leftover)
        orderedEntries = ordered
      }
      const orderedData = {}
      const orderedIds = []
      for (const s of orderedEntries) {
        orderedData[s.id] = s
        orderedIds.push(s.id)
      }
      dispatch(setDjMode(true))
      dispatch(playTracks(orderedData, orderedIds, orderedIds[0]))
    } catch {
      notify('ra.page.error', 'warning')
    }
  }, [dispatch, fetchTracks, notify])

  const handleExport = useCallback(() => {
    httpClient(`${REST_URL}/playlist/${record.id}/tracks`, {
      headers: new Headers({ Accept: M3U_MIME_TYPE }),
    })
      .then((res) => {
        const blob = new Blob([res.body], { type: M3U_MIME_TYPE })
        const url = window.URL.createObjectURL(blob)
        const link = document.createElement('a')
        link.href = url
        link.download = `${record.name}.m3u`
        document.body.appendChild(link)
        link.click()
        link.parentNode.removeChild(link)
      })
      .catch(() => {
        notify('ra.page.error', 'warning')
      })
  }, [notify, record?.id, record?.name])

  const options = {
    play: {
      enabled: true,
      label: translate('resources.album.actions.playAll'),
      action: () => dispatchWithTracks(playTracks),
    },
    playNext: {
      enabled: true,
      label: translate('resources.album.actions.playNext'),
      action: () => dispatchWithTracks(playNext),
    },
    addToQueue: {
      enabled: true,
      label: translate('resources.album.actions.addToQueue'),
      action: () => dispatchWithTracks(addTracks),
    },
    shuffle: {
      enabled: true,
      label: translate('resources.album.actions.shuffle'),
      action: () => dispatchWithTracks(shuffleTracks),
    },
    djMix: {
      enabled: isDjSupported(),
      label: translate('resources.playlist.actions.djMix'),
      action: () => handleSmartDjMix(),
    },
    share: {
      enabled: config.enableSharing,
      label: translate('ra.action.share'),
      action: () =>
        dispatch(openShareMenu([record.id], 'playlist', record.name)),
    },
    download: {
      enabled: config.enableDownloads && Boolean(record?.size),
      label: `${translate('ra.action.download')} (${formatBytes(record?.size || 0)})`,
      action: () => dispatch(openDownloadMenu(record, DOWNLOAD_MENU_PLAY)),
    },
    export: {
      enabled: true,
      label: translate('resources.playlist.actions.export'),
      action: () => handleExport(),
    },
    edit: {
      enabled: isWritable(record?.ownerId),
      label: translate('ra.action.edit'),
      action: () => redirect(`/playlist/${record.id}`),
    },
  }

  const openAtPosition = useCallback(
    (left, top) => {
      if (!record) return
      setAnchorEl(null)
      setInternalAnchorPosition({ left, top })
    },
    [record],
  )

  useEffect(() => {
    if (!rowMenuRef || headless) {
      return undefined
    }
    rowMenuRef.current = openAtPosition
    return () => {
      if (rowMenuRef.current === openAtPosition) {
        rowMenuRef.current = null
      }
    }
  }, [rowMenuRef, openAtPosition, headless])

  const handleClick = (e) => {
    e.preventDefault()
    setInternalAnchorPosition(null)
    setAnchorEl(e.currentTarget)
    e.stopPropagation()
  }

  const handleClose = (e) => {
    e?.preventDefault?.()
    setAnchorEl(null)
    setInternalAnchorPosition(null)
    onClose?.()
    e?.stopPropagation?.()
  }

  const handleItemClick = (e) => {
    setAnchorEl(null)
    setInternalAnchorPosition(null)
    onClose?.()
    const key = e.currentTarget.getAttribute('value')
    options[key].action()
    onAction?.(key)
    e.stopPropagation()
  }

  const effectiveAnchorPosition = anchorPositionProp || internalAnchorPosition
  const open = Boolean(anchorEl || effectiveAnchorPosition)

  if (!record) {
    return null
  }

  const menu = (
    <Menu
      id={'playlist-menu-' + record.id}
      anchorReference={effectiveAnchorPosition ? 'anchorPosition' : 'anchorEl'}
      anchorEl={effectiveAnchorPosition ? null : anchorEl}
      anchorPosition={effectiveAnchorPosition || undefined}
      open={open}
      onClose={handleClose}
      style={{ zIndex: menuZIndex }}
      onContextMenu={(e) => {
        e.preventDefault()
        handleClose(e)
      }}
    >
      {Object.keys(options).map(
        (key) =>
          options[key].enabled && (
            <MenuItem value={key} key={key} onClick={handleItemClick}>
              {options[key].label}
            </MenuItem>
          ),
      )}
    </Menu>
  )

  if (headless) {
    return menu
  }

  return (
    <span className={clsx(classes.noWrap, className)}>
      <IconButton onClick={handleClick} size={'small'} aria-label="more">
        <MoreVertIcon fontSize={'small'} />
      </IconButton>
      {menu}
    </span>
  )
}

PlaylistContextMenu.propTypes = {
  record: PropTypes.object,
  className: PropTypes.string,
  headless: PropTypes.bool,
  anchorPosition: PropTypes.shape({
    left: PropTypes.number,
    top: PropTypes.number,
  }),
  onClose: PropTypes.func,
  onAction: PropTypes.func,
}

PlaylistContextMenu.defaultProps = {
  headless: false,
}
