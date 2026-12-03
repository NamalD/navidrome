import React, { useCallback, useContext, useEffect, useState } from 'react'
import PropTypes from 'prop-types'
import { useDispatch } from 'react-redux'
import IconButton from '@material-ui/core/IconButton'
import Menu from '@material-ui/core/Menu'
import MenuItem from '@material-ui/core/MenuItem'
import MoreVertIcon from '@material-ui/icons/MoreVert'
import { MdQuestionMark } from 'react-icons/md'
import { makeStyles, useTheme } from '@material-ui/core/styles'
import {
  useDataProvider,
  useNotify,
  usePermissions,
  useTranslate,
} from 'react-admin'
import clsx from 'clsx'
import {
  playNext,
  addTracks,
  playTracks,
  shuffleTracks,
  openAddToPlaylist,
  openDownloadMenu,
  openExtendedInfoDialog,
  DOWNLOAD_MENU_ALBUM,
  DOWNLOAD_MENU_ARTIST,
  openShareMenu,
} from '../actions'
import { LoveButton } from './LoveButton'
import { RowMenuContext } from './SongRowMenuContext'
import config from '../config'
import { formatBytes } from '../utils'
import { artistDownloadSize } from './artist'
import { useRefreshMetadata } from './useRefreshMetadata'

const useStyles = makeStyles({
  noWrap: {
    whiteSpace: 'nowrap',
  },
  menu: {
    color: (props) => props.color,
  },
})

const MoreButton = ({ record, onClick, info, ...rest }) => {
  const handleClick = record.missing
    ? (e) => {
        e.preventDefault()
        info.action(record)
        e.stopPropagation()
      }
    : onClick
  return (
    <IconButton onClick={handleClick} size={'small'} {...rest}>
      {record?.missing ? (
        <MdQuestionMark fontSize={'large'} />
      ) : (
        <MoreVertIcon fontSize={'small'} />
      )}
    </IconButton>
  )
}

const ContextMenu = ({
  resource,
  showLove,
  record,
  color,
  className,
  songQueryParams,
  hideShare,
  hideInfo,
  headless,
  anchorPosition: anchorPositionProp,
  onClose,
  onAction,
}) => {
  const classes = useStyles({ color })
  const theme = useTheme()
  const dataProvider = useDataProvider()
  const dispatch = useDispatch()
  const translate = useTranslate()
  const notify = useNotify()
  const { permissions } = usePermissions()
  const refreshMetadata = useRefreshMetadata()
  const [anchorEl, setAnchorEl] = useState(null)
  const [internalAnchorPosition, setInternalAnchorPosition] = useState(null)
  const rowMenuRef = useContext(RowMenuContext)
  const menuZIndex = (theme?.zIndex?.modal ?? 1300) + 30

  const isArtist = resource === 'artist'
  const downloadSize = isArtist ? artistDownloadSize(record) : record?.size

  const options = {
    play: {
      enabled: true,
      needData: true,
      label: translate('resources.album.actions.playAll'),
      action: (data, ids) => dispatch(playTracks(data, ids)),
    },
    playNext: {
      enabled: true,
      needData: true,
      label: translate('resources.album.actions.playNext'),
      action: (data, ids) => dispatch(playNext(data, ids)),
    },
    addToQueue: {
      enabled: true,
      needData: true,
      label: translate('resources.album.actions.addToQueue'),
      action: (data, ids) => dispatch(addTracks(data, ids)),
    },
    shuffle: {
      enabled: true,
      needData: true,
      label: translate('resources.album.actions.shuffle'),
      action: (data, ids) => dispatch(shuffleTracks(data, ids)),
    },
    addToPlaylist: {
      enabled: true,
      needData: true,
      label: translate('resources.album.actions.addToPlaylist'),
      action: (data, ids) => dispatch(openAddToPlaylist({ selectedIds: ids })),
    },
    ...(!hideShare && {
      share: {
        enabled: config.enableSharing && (!isArtist || downloadSize),
        needData: false,
        label: translate('ra.action.share'),
        action: (record) =>
          dispatch(openShareMenu([record.id], resource, record.name)),
      },
    }),
    download: {
      enabled: config.enableDownloads && downloadSize,
      needData: false,
      label: `${translate('ra.action.download')} (${formatBytes(downloadSize)})`,
      action: () => {
        dispatch(
          openDownloadMenu(
            record,
            record.duration !== undefined
              ? DOWNLOAD_MENU_ALBUM
              : DOWNLOAD_MENU_ARTIST,
          ),
        )
      },
    },
    refresh: {
      enabled: permissions === 'admin',
      needData: false,
      label: translate('resources.album.actions.refresh'),
      action: (record) => refreshMetadata(resource, record.id),
    },
    ...(!hideInfo && {
      info: {
        enabled: true,
        needData: false,
        label: translate('resources.album.actions.info'),
        action: () => dispatch(openExtendedInfoDialog(record, resource)),
      },
    }),
  }

  const openAtPosition = useCallback(
    (left, top) => {
      if (!record || record.missing) {
        return
      }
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

  const handleOnClose = (e) => {
    e?.preventDefault?.()
    setAnchorEl(null)
    setInternalAnchorPosition(null)
    onClose?.()
    e?.stopPropagation?.()
  }

  let extractSongsData = function (response) {
    const data = response.data.reduce(
      (acc, cur) => ({ ...acc, [cur.id]: cur }),
      {},
    )
    const ids = response.data.map((r) => r.id)
    return { data, ids }
  }

  const handleItemClick = (e) => {
    setAnchorEl(null)
    setInternalAnchorPosition(null)
    onClose?.()
    const key = e.currentTarget.getAttribute('value')
    if (options[key].needData) {
      dataProvider
        .getList('song', songQueryParams)
        .then((response) => {
          let { data, ids } = extractSongsData(response)
          options[key].action(data, ids)
        })
        .catch(() => {
          notify('ra.page.error', 'warning')
        })
    } else {
      options[key].action(record)
    }
    onAction?.(key)
    e.stopPropagation()
  }

  const effectiveAnchorPosition = anchorPositionProp || internalAnchorPosition
  const open = Boolean(anchorEl || effectiveAnchorPosition)

  if (!record) {
    return null
  }

  const present = !record.missing

  const menu = (
    <Menu
      id="context-menu"
      anchorReference={effectiveAnchorPosition ? 'anchorPosition' : 'anchorEl'}
      anchorEl={effectiveAnchorPosition ? null : anchorEl}
      anchorPosition={effectiveAnchorPosition || undefined}
      open={open}
      onClose={handleOnClose}
      style={{ zIndex: menuZIndex }}
      onContextMenu={(e) => {
        e.preventDefault()
        handleOnClose(e)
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
      <LoveButton
        record={record}
        resource={resource}
        visible={config.enableFavourites && showLove && present}
        color={color}
      />
      <MoreButton
        record={record}
        onClick={handleClick}
        info={options.info}
        aria-label="more"
        aria-controls="context-menu"
        aria-haspopup="true"
        className={classes.menu}
      />
      {menu}
    </span>
  )
}

export const AlbumContextMenu = (props) =>
  props.record ? (
    <ContextMenu
      {...props}
      resource={'album'}
      songQueryParams={{
        pagination: { page: 1, perPage: -1 },
        sort: { field: 'album', order: 'ASC' },
        filter: {
          album_id: props.record.id,
          disc_number: props.discNumber,
          missing: false,
        },
      }}
    />
  ) : null

AlbumContextMenu.propTypes = {
  record: PropTypes.object,
  discNumber: PropTypes.number,
  color: PropTypes.string,
  showLove: PropTypes.bool,
}

AlbumContextMenu.defaultProps = {
  showLove: true,
  addLabel: true,
}

export const ArtistContextMenu = (props) =>
  props.record ? (
    <ContextMenu
      {...props}
      hideInfo={true}
      resource={'artist'}
      songQueryParams={{
        pagination: { page: 1, perPage: 200 },
        sort: {
          field: 'album',
          order: 'ASC',
        },
        filter: { album_artist_id: props.record.id, missing: false },
      }}
    />
  ) : null

ArtistContextMenu.propTypes = {
  record: PropTypes.object,
  color: PropTypes.string,
  showLove: PropTypes.bool,
}

ArtistContextMenu.defaultProps = {
  showLove: true,
  addLabel: true,
}
