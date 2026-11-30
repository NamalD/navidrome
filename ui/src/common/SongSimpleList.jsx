import React, { useCallback, useRef } from 'react'
import PropTypes from 'prop-types'
import List from '@material-ui/core/List'
import ListItem from '@material-ui/core/ListItem'
import ListItemIcon from '@material-ui/core/ListItemIcon'
import ListItemSecondaryAction from '@material-ui/core/ListItemSecondaryAction'
import ListItemText from '@material-ui/core/ListItemText'
import { makeStyles } from '@material-ui/core/styles'
import { sanitizeListRestProps } from 'react-admin'
import { DurationField, SongContextMenu, RatingField } from './index'
import { SongRowMenuContext } from './SongRowMenuContext'
import { setTrack } from '../actions'
import { useDispatch } from 'react-redux'
import config from '../config'

const useStyles = makeStyles(
  {
    link: {
      textDecoration: 'none',
      color: 'inherit',
    },
    listItem: {
      padding: '10px',
    },
    title: {
      paddingRight: '10px',
      width: '80%',
    },
    secondary: {
      marginTop: '-3px',
      width: '96%',
      display: 'flex',
      alignItems: 'flex-start',
      justifyContent: 'space-between',
    },
    artist: {
      paddingRight: '30px',
    },
    timeStamp: {
      float: 'right',
      color: '#fff',
      fontWeight: '200',
      opacity: 0.6,
      fontSize: '12px',
      padding: '2px',
    },
    rightIcon: {
      top: '26px',
    },
  },
  { name: 'RaSongSimpleList' },
)

const SongSimpleListItem = ({ record, classes, onPlay }) => {
  const openMenuRef = useRef(null)
  const handleContextMenu = useCallback(
    (e) => {
      if (e.shiftKey || record?.missing || !openMenuRef.current) {
        return
      }
      e.preventDefault()
      e.stopPropagation()
      openMenuRef.current(e.clientX, e.clientY)
    },
    [record?.missing],
  )

  return (
    <SongRowMenuContext.Provider value={openMenuRef}>
      <span onClick={() => onPlay(record)} onContextMenu={handleContextMenu}>
        <ListItem className={classes.listItem} button={true}>
          <ListItemText
            primary={<div className={classes.title}>{record.title}</div>}
            secondary={
              <>
                <span className={classes.secondary}>
                  <span className={classes.artist}>{record.artist}</span>
                  <span className={classes.timeStamp}>
                    <DurationField record={record} source={'duration'} />
                  </span>
                </span>
                {config.enableStarRating && (
                  <RatingField
                    record={record}
                    source={'rating'}
                    resource={'song'}
                    size={'small'}
                  />
                )}
              </>
            }
          />
          <ListItemSecondaryAction className={classes.rightIcon}>
            <ListItemIcon>
              <SongContextMenu record={record} visible={true} />
            </ListItemIcon>
          </ListItemSecondaryAction>
        </ListItem>
      </span>
    </SongRowMenuContext.Provider>
  )
}

export const SongSimpleList = ({
  basePath,
  className,
  classes: classesOverride,
  data,
  hasBulkActions,
  ids,
  loading,
  onToggleItem,
  selectedIds,
  total,
  ...rest
}) => {
  const dispatch = useDispatch()
  const classes = useStyles({ classes: classesOverride })
  const handlePlay = useCallback(
    (record) => dispatch(setTrack(record)),
    [dispatch],
  )
  return (
    (loading || total > 0) && (
      <List className={className} {...sanitizeListRestProps(rest)}>
        {ids.map(
          (id) =>
            data[id] && (
              <SongSimpleListItem
                key={id}
                record={data[id]}
                classes={classes}
                onPlay={handlePlay}
              />
            ),
        )}
      </List>
    )
  )
}

SongSimpleList.propTypes = {
  basePath: PropTypes.string,
  className: PropTypes.string,
  classes: PropTypes.object,
  data: PropTypes.object,
  hasBulkActions: PropTypes.bool.isRequired,
  ids: PropTypes.array,
  onToggleItem: PropTypes.func,
  selectedIds: PropTypes.arrayOf(PropTypes.any).isRequired,
}

SongSimpleList.defaultProps = {
  hasBulkActions: false,
  selectedIds: [],
}
