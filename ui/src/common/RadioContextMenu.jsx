import React, { useCallback, useContext, useEffect, useState } from 'react'
import PropTypes from 'prop-types'
import { useDispatch } from 'react-redux'
import { usePermissions, useRedirect, useTranslate } from 'react-admin'
import IconButton from '@material-ui/core/IconButton'
import Menu from '@material-ui/core/Menu'
import MenuItem from '@material-ui/core/MenuItem'
import MoreVertIcon from '@material-ui/icons/MoreVert'
import { makeStyles, useTheme } from '@material-ui/core/styles'
import clsx from 'clsx'
import { setTrack } from '../actions'
import { songFromRadio } from '../radio/helper'
import { RowMenuContext } from './SongRowMenuContext'

const useStyles = makeStyles({
  noWrap: {
    whiteSpace: 'nowrap',
  },
})

export const RadioContextMenu = ({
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
  const translate = useTranslate()
  const redirect = useRedirect()
  const { permissions } = usePermissions()
  const [anchorEl, setAnchorEl] = useState(null)
  const [internalAnchorPosition, setInternalAnchorPosition] = useState(null)
  const rowMenuRef = useContext(RowMenuContext)
  const menuZIndex = (theme?.zIndex?.modal ?? 1300) + 30

  const options = {
    playNow: {
      enabled: true,
      label: translate('resources.radio.actions.playNow'),
      action: async () => {
        dispatch(setTrack(await songFromRadio(record)))
      },
    },
    edit: {
      enabled: permissions === 'admin',
      label: translate('ra.action.edit'),
      action: () => redirect(`/radio/${record.id}`),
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
      id={'radio-menu-' + record.id}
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

RadioContextMenu.propTypes = {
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

RadioContextMenu.defaultProps = {
  headless: false,
}
