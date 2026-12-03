import React from 'react'
import PropTypes from 'prop-types'
import Avatar from '@material-ui/core/Avatar'
import List from '@material-ui/core/List'
import ListItem from '@material-ui/core/ListItem'
import ListItemAvatar from '@material-ui/core/ListItemAvatar'
import ListItemIcon from '@material-ui/core/ListItemIcon'
import ListItemSecondaryAction from '@material-ui/core/ListItemSecondaryAction'
import ListItemText from '@material-ui/core/ListItemText'
import { makeStyles } from '@material-ui/core/styles'
import { Link } from 'react-router-dom'
import { linkToRecord, sanitizeListRestProps } from 'react-admin'
import { RowMenuContext, useRowContextMenu } from './SongRowMenuContext'

const useStyles = makeStyles(
  {
    link: {
      textDecoration: 'none',
      color: 'inherit',
    },
    tertiary: { float: 'right', opacity: 0.541176 },
  },
  { name: 'RaSimpleList' },
)

const LinkOrNot = ({
  classes: classesOverride,
  linkType,
  basePath,
  id,
  record,
  onContextMenu,
  children,
}) => {
  const classes = useStyles({ classes: classesOverride })
  return linkType === 'edit' || linkType === true ? (
    <Link
      to={linkToRecord(basePath, id)}
      className={classes.link}
      onContextMenu={onContextMenu}
    >
      {children}
    </Link>
  ) : linkType === 'show' ? (
    <Link
      to={`${linkToRecord(basePath, id)}/show`}
      className={classes.link}
      onContextMenu={onContextMenu}
    >
      {children}
    </Link>
  ) : typeof linkType === 'function' ? (
    <span
      onClick={() => linkType(id, basePath, record)}
      onContextMenu={onContextMenu}
    >
      {children}
    </span>
  ) : (
    <span onContextMenu={onContextMenu}>{children}</span>
  )
}

const SimpleListItem = ({
  basePath,
  classes,
  id,
  leftAvatar,
  leftIcon,
  linkType,
  onItemContextMenu,
  primaryText,
  record,
  rightAvatar,
  rightIcon,
  secondaryText,
  tertiaryText,
}) => {
  const { openMenuRef, handleContextMenu } = useRowContextMenu({
    disabled: record?.missing,
  })
  const handleItemContextMenu = onItemContextMenu
    ? (e) => onItemContextMenu(e, record)
    : handleContextMenu

  return (
    <RowMenuContext.Provider value={openMenuRef}>
      <LinkOrNot
        linkType={linkType}
        basePath={basePath}
        id={id}
        record={record}
        onContextMenu={handleItemContextMenu}
      >
        <ListItem button={!!linkType}>
          {leftIcon && <ListItemIcon>{leftIcon(record, id)}</ListItemIcon>}
          {leftAvatar && (
            <ListItemAvatar>
              <Avatar>{leftAvatar(record, id)}</Avatar>
            </ListItemAvatar>
          )}
          <ListItemText
            primary={
              <div>
                {primaryText(record, id)}
                {tertiaryText && (
                  <span className={classes.tertiary}>
                    {tertiaryText(record, id)}
                  </span>
                )}
              </div>
            }
            secondary={secondaryText && secondaryText(record, id)}
          />
          {(rightAvatar || rightIcon) && (
            <ListItemSecondaryAction>
              {rightAvatar && <Avatar>{rightAvatar(record, id)}</Avatar>}
              {rightIcon && (
                <ListItemIcon>{rightIcon(record, id)}</ListItemIcon>
              )}
            </ListItemSecondaryAction>
          )}
        </ListItem>
      </LinkOrNot>
    </RowMenuContext.Provider>
  )
}

export const SimpleList = ({
  basePath,
  className,
  classes: classesOverride,
  data,
  hasBulkActions,
  ids,
  loading,
  leftAvatar,
  leftIcon,
  linkType,
  onItemContextMenu,
  onToggleItem,
  primaryText,
  rightAvatar,
  rightIcon,
  secondaryText,
  selectedIds,
  tertiaryText,
  total,
  ...rest
}) => {
  const classes = useStyles({ classes: classesOverride })
  return (
    (loading || total > 0) && (
      <List className={className} {...sanitizeListRestProps(rest)}>
        {ids.map((id) => (
          <SimpleListItem
            key={id}
            basePath={basePath}
            classes={classes}
            id={id}
            leftAvatar={leftAvatar}
            leftIcon={leftIcon}
            linkType={linkType}
            onItemContextMenu={onItemContextMenu}
            primaryText={primaryText}
            record={data[id]}
            rightAvatar={rightAvatar}
            rightIcon={rightIcon}
            secondaryText={secondaryText}
            tertiaryText={tertiaryText}
          />
        ))}
      </List>
    )
  )
}

SimpleList.propTypes = {
  basePath: PropTypes.string,
  className: PropTypes.string,
  classes: PropTypes.object,
  data: PropTypes.object,
  hasBulkActions: PropTypes.bool.isRequired,
  ids: PropTypes.array,
  leftAvatar: PropTypes.func,
  leftIcon: PropTypes.func,
  linkType: PropTypes.oneOfType([
    PropTypes.string,
    PropTypes.bool,
    PropTypes.func,
  ]).isRequired,
  onItemContextMenu: PropTypes.func,
  onToggleItem: PropTypes.func,
  primaryText: PropTypes.func,
  rightAvatar: PropTypes.func,
  rightIcon: PropTypes.func,
  secondaryText: PropTypes.func,
  selectedIds: PropTypes.arrayOf(PropTypes.any).isRequired,
  tertiaryText: PropTypes.func,
}

SimpleList.defaultProps = {
  linkType: 'edit',
  hasBulkActions: false,
  selectedIds: [],
}
