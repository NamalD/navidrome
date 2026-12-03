import React, { useCallback, useContext, useEffect, useState } from 'react'
import PropTypes from 'prop-types'
import { useDispatch } from 'react-redux'
import {
  useNotify,
  usePermissions,
  useTranslate,
  useDataProvider,
} from 'react-admin'
import { IconButton, Menu, MenuItem } from '@material-ui/core'
import { makeStyles, useTheme } from '@material-ui/core/styles'
import MoreVertIcon from '@material-ui/icons/MoreVert'
import { MdQuestionMark } from 'react-icons/md'
import clsx from 'clsx'
import {
  playNext,
  addTracks,
  setTrack,
  openAddToPlaylist,
  openExtendedInfoDialog,
  openDownloadMenu,
  DOWNLOAD_MENU_SONG,
  openShareMenu,
} from '../actions'
import { LoveButton } from './LoveButton'
import { SongRowMenuContext } from './SongRowMenuContext'
import config from '../config'
import { playSimilar } from './playbackActions.js'
import { isDjSupported, startDjMix } from '../audioplayer/dj'
import { formatBytes } from '../utils'
import { useRedirect } from 'react-admin'

const useStyles = makeStyles({
  noWrap: {
    whiteSpace: 'nowrap',
  },
})

const MoreButton = ({ record, onClick, info }) => {
  const handleClick = record.missing
    ? (e) => {
        info.action(record)
        e.stopPropagation()
      }
    : onClick
  return (
    <IconButton onClick={handleClick} size={'small'}>
      {record?.missing ? (
        <MdQuestionMark fontSize={'large'} />
      ) : (
        <MoreVertIcon fontSize={'small'} />
      )}
    </IconButton>
  )
}

export const SongContextMenu = ({
  resource,
  record,
  showLove,
  onAddToPlaylist,
  className,
  headless,
  anchorPosition: anchorPositionProp,
  onClose,
  onAction,
}) => {
  const classes = useStyles()
  const theme = useTheme()
  const dispatch = useDispatch()
  const translate = useTranslate()
  const notify = useNotify()
  const dataProvider = useDataProvider()
  const [anchorEl, setAnchorEl] = useState(null)
  const [internalAnchorPosition, setInternalAnchorPosition] = useState(null)
  const [playlistAnchorEl, setPlaylistAnchorEl] = useState(null)
  const [playlists, setPlaylists] = useState([])
  const [playlistsLoaded, setPlaylistsLoaded] = useState(false)
  const { permissions } = usePermissions()
  const redirect = useRedirect()
  const rowMenuRef = useContext(SongRowMenuContext)
  const menuZIndex = (theme?.zIndex?.modal ?? 1300) + 30
  const songId = record?.mediaFileId || record?.id

  useEffect(() => {
    setPlaylists([])
    setPlaylistsLoaded(false)
  }, [songId])

  const options = {
    playNow: {
      enabled: true,
      label: translate('resources.song.actions.playNow'),
      action: (record) => dispatch(setTrack(record)),
    },
    playNext: {
      enabled: true,
      label: translate('resources.song.actions.playNext'),
      action: (record) => dispatch(playNext({ [record.id]: record })),
    },
    addToQueue: {
      enabled: true,
      label: translate('resources.song.actions.addToQueue'),
      action: (record) => dispatch(addTracks({ [record.id]: record })),
    },
    djMix: {
      enabled: isDjSupported(),
      label: translate('resources.song.actions.djMix'),
      action: (record) => startDjMix(dispatch, record),
    },
    instantMix: {
      enabled: config.enableExternalServices,
      label: translate('resources.song.actions.instantMix'),
      action: async (record) => {
        notify('message.startingInstantMix', { type: 'info' })
        try {
          const id = record.mediaFileId || record.id
          await playSimilar(dispatch, notify, id, {
            seedRecord: record,
            shuffle: false,
          })
        } catch (e) {
          // eslint-disable-next-line no-console
          console.error('Error starting instant mix:', e)
          notify('ra.page.error', { type: 'warning' })
        }
      },
    },
    addToPlaylist: {
      enabled: true,
      label: translate('resources.song.actions.addToPlaylist'),
      action: (record) =>
        dispatch(
          openAddToPlaylist({
            selectedIds: [record.mediaFileId || record.id],
            onSuccess: (id) => onAddToPlaylist(id),
          }),
        ),
    },
    showInPlaylist: {
      enabled: true,
      label:
        translate('resources.song.actions.showInPlaylist') +
        (playlists.length > 0 ? ' ►' : ''),
      action: (record, e) => {
        setPlaylistAnchorEl(e.currentTarget)
      },
    },
    share: {
      enabled: config.enableSharing,
      label: translate('ra.action.share'),
      action: (record) =>
        dispatch(
          openShareMenu(
            [record.mediaFileId || record.id],
            'song',
            record.title,
          ),
        ),
    },
    download: {
      enabled: config.enableDownloads,
      label:
        record?.size != null
          ? `${translate('ra.action.download')} (${formatBytes(record.size)})`
          : translate('ra.action.download'),
      action: (record) =>
        dispatch(openDownloadMenu(record, DOWNLOAD_MENU_SONG)),
    },
    info: {
      enabled: true,
      label: translate('resources.song.actions.info'),
      action: async (record) => {
        let fullRecord = record
        const id = record.mediaFileId ?? record.id
        if (!record.missing && !record.path && dataProvider?.getOne) {
          try {
            const res = await dataProvider.getOne('song', { id })
            if (res?.data) {
              fullRecord = { ...record, ...res.data }
            }
          } catch {
            // Fall back to the available record fields
          }
        }
        if (permissions === 'admin' && !record.missing) {
          try {
            const data = await dataProvider.inspect(id)
            fullRecord = { ...fullRecord, rawTags: data.data.rawTags }
          } catch (error) {
            notify(
              translate('ra.notification.http_error') + ': ' + error.message,
              {
                type: 'warning',
                multiLine: true,
                duration: 0,
              },
            )
          }
        }

        dispatch(openExtendedInfoDialog(fullRecord, 'song'))
      },
    },
  }

  const loadPlaylists = useCallback(() => {
    if (!playlistsLoaded && record && songId && dataProvider?.getPlaylists) {
      dataProvider
        .getPlaylists(songId)
        .then((res) => {
          setPlaylists(res.data)
          setPlaylistsLoaded(true)
        })
        .catch((error) => {
          // eslint-disable-next-line no-console
          console.error('Failed to fetch playlists:', error)
          setPlaylists([])
          setPlaylistsLoaded(true)
        })
    }
  }, [dataProvider, playlistsLoaded, record, songId])

  useEffect(() => {
    if (anchorPositionProp && record && !record.missing) {
      loadPlaylists()
    }
  }, [anchorPositionProp, loadPlaylists, record])

  const openAtPosition = useCallback(
    (left, top) => {
      if (!record || record.missing) {
        return
      }
      setAnchorEl(null)
      setInternalAnchorPosition({ left, top })
      loadPlaylists()
    },
    [loadPlaylists, record],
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
    setInternalAnchorPosition(null)
    setAnchorEl(e.currentTarget)
    loadPlaylists()
    e.stopPropagation()
  }

  const handleItemClick = (e) => {
    e.preventDefault()
    const key = e.currentTarget.getAttribute('value')
    const action = options[key].action

    if (key === 'showInPlaylist') {
      // For showInPlaylist, we keep the main menu open and show submenu
      action(record, e)
    } else {
      // For other actions, close the main menu
      setAnchorEl(null)
      setInternalAnchorPosition(null)
      setPlaylistAnchorEl(null)
      onClose?.()
      action(record)
      onAction?.(key)
    }
    e.stopPropagation()
  }

  const handlePlaylistClose = (e) => {
    setPlaylistAnchorEl(null)
    if (e) {
      e.stopPropagation()
    }
  }

  const handleMainMenuClose = (e) => {
    setAnchorEl(null)
    setInternalAnchorPosition(null)
    setPlaylistAnchorEl(null) // Close both menus
    onClose?.()
    e?.stopPropagation?.()
  }

  const handlePlaylistClick = (id, e) => {
    e.stopPropagation()
    redirect(`/playlist/${id}/show`)
    handleMainMenuClose(e)
    onAction?.('showInPlaylist')
  }

  const effectiveAnchorPosition = anchorPositionProp || internalAnchorPosition
  const open = Boolean(anchorEl || effectiveAnchorPosition)

  if (!record) {
    return null
  }

  const present = !record.missing

  const menus = (
    <>
      <Menu
        id={'menu' + record.id}
        anchorReference={
          effectiveAnchorPosition ? 'anchorPosition' : 'anchorEl'
        }
        anchorEl={effectiveAnchorPosition ? null : anchorEl}
        anchorPosition={effectiveAnchorPosition || undefined}
        open={open}
        onClose={handleMainMenuClose}
        style={{ zIndex: menuZIndex }}
        onContextMenu={(e) => {
          e.preventDefault()
          handleMainMenuClose(e)
        }}
      >
        {Object.keys(options).map((key) => {
          const showInPlaylistDisabled =
            key === 'showInPlaylist' && !playlists.length
          return (
            options[key].enabled && (
              <MenuItem
                value={key}
                key={key}
                onClick={
                  showInPlaylistDisabled
                    ? (e) => e.stopPropagation()
                    : handleItemClick
                }
                disabled={showInPlaylistDisabled}
                style={
                  showInPlaylistDisabled ? { pointerEvents: 'auto' } : undefined
                }
              >
                {options[key].label}
              </MenuItem>
            )
          )
        })}
      </Menu>
      <Menu
        anchorEl={playlistAnchorEl}
        open={Boolean(playlistAnchorEl)}
        onClose={handlePlaylistClose}
        style={{ zIndex: menuZIndex + 1 }}
        anchorOrigin={{
          vertical: 'top',
          horizontal: 'right',
        }}
        transformOrigin={{
          vertical: 'top',
          horizontal: 'left',
        }}
      >
        {playlists.map((p) => (
          <MenuItem key={p.id} onClick={(e) => handlePlaylistClick(p.id, e)}>
            {p.name}
          </MenuItem>
        ))}
      </Menu>
    </>
  )

  if (headless) {
    return menus
  }

  return (
    <span className={clsx(classes.noWrap, className)}>
      <LoveButton
        record={record}
        resource={resource}
        visible={config.enableFavourites && showLove && present}
      />
      <MoreButton record={record} onClick={handleClick} info={options.info} />
      {menus}
    </span>
  )
}

SongContextMenu.propTypes = {
  resource: PropTypes.string.isRequired,
  record: PropTypes.object.isRequired,
  onAddToPlaylist: PropTypes.func,
  showLove: PropTypes.bool,
  headless: PropTypes.bool,
  anchorPosition: PropTypes.shape({
    left: PropTypes.number,
    top: PropTypes.number,
  }),
  onClose: PropTypes.func,
  onAction: PropTypes.func,
}

SongContextMenu.defaultProps = {
  onAddToPlaylist: () => {},
  record: {},
  resource: 'song',
  showLove: true,
  headless: false,
  addLabel: true,
}
