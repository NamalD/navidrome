import React, { useRef } from 'react'
import {
  GridList,
  GridListTile,
  Typography,
  GridListTileBar,
  useMediaQuery,
} from '@material-ui/core'
import { alpha, makeStyles } from '@material-ui/core/styles'
import withWidth from '@material-ui/core/withWidth'
import { Link } from 'react-router-dom'
import { linkToRecord, useListContext, Loading } from 'react-admin'
import { withContentRect } from 'react-measure'
import { useRollChanged } from './useRollChanged'
import { useDrag } from 'react-dnd'
import {
  AlbumContextMenu,
  AlbumUnanalysedBadge,
  PlayButton,
  ArtistLinkField,
  OverflowTooltip,
} from '../common'
import { DraggableTypes } from '../consts'
import clsx from 'clsx'
import { AlbumDatesField } from './AlbumDatesField.jsx'
import { Artwork } from '../common/Artwork'
import { RowMenuContext, useRowContextMenu } from '../common/SongRowMenuContext'

const useStyles = makeStyles(
  (theme) => {
    const isDark = theme.palette.type === 'dark'
    return {
      root: {
        margin: '20px',
        display: 'grid',
      },
      tileBar: {
        transition: 'all 180ms cubic-bezier(0.22, 1, 0.36, 1)',
        opacity: 0,
        pointerEvents: 'none',
        textAlign: 'left',
        background: 'transparent',
        height: '100%',
        alignItems: 'flex-end',
        '& .MuiGridListTileBar-titleWrap': {
          margin: 10,
          overflow: 'visible',
        },
        '& .MuiGridListTileBar-actionIcon': {
          position: 'absolute',
          top: 8,
          right: 8,
          borderRadius: 999,
          backgroundColor: 'rgba(14, 16, 20, 0.58)',
          backdropFilter: 'blur(10px)',
          WebkitBackdropFilter: 'blur(10px)',
        },
      },
      tileBarMobile: {
        textAlign: 'left',
        background:
          'linear-gradient(to top, rgba(0,0,0,0.72) 0%,rgba(0,0,0,0.36) 65%,rgba(0,0,0,0) 100%)',
      },
      albumArtistName: {
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        textAlign: 'left',
        fontSize: '1em',
      },
      albumName: {
        fontSize: '14px',
        fontWeight: 600,
        marginTop: 8,
        letterSpacing: '-0.01em',
        color: theme.palette.type === 'dark' ? '#f2f2f2' : '#111',
        overflow: 'hidden',
        whiteSpace: 'nowrap',
        textOverflow: 'ellipsis',
      },
      missingAlbum: {
        opacity: 0.3,
      },
      albumVersion: {
        fontSize: '12px',
        color: theme.palette.type === 'dark' ? '#c5c5c5' : '#696969',
        overflow: 'hidden',
        whiteSpace: 'nowrap',
        textOverflow: 'ellipsis',
      },
      albumSubtitle: {
        fontSize: '12px',
        color: theme.palette.type === 'dark' ? '#b5b5b5' : '#666',
        overflow: 'hidden',
        whiteSpace: 'nowrap',
        textOverflow: 'ellipsis',
      },
      link: {
        position: 'relative',
        display: 'block',
        textDecoration: 'none',
        borderRadius: 10,
        overflow: 'hidden',
        boxShadow: isDark
          ? '0 6px 18px rgba(0, 0, 0, 0.36)'
          : '0 4px 14px rgba(0, 0, 0, 0.1)',
        transition:
          'transform 220ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 220ms ease',
        '&:hover': {
          transform: 'translateY(-2px)',
          boxShadow: isDark
            ? '0 14px 30px rgba(0, 0, 0, 0.5)'
            : '0 10px 24px rgba(0, 0, 0, 0.16)',
        },
        '&:hover img': {
          transform: 'scale(1.035)',
        },
        '&:hover $tileBar, &:focus-within $tileBar': {
          opacity: 1,
          pointerEvents: 'auto',
        },
        '&:hover $albumPlayButton, &:focus-within $albumPlayButton': {
          transform: 'translateY(0) scale(1)',
        },
        '@media (prefers-reduced-motion: reduce)': {
          transition: 'none',
          '&:hover': { transform: 'none' },
          '&:hover img': { transform: 'none' },
        },
      },
      albumLink: {
        position: 'relative',
        display: 'block',
        textDecoration: 'none',
      },
      albumContainer: {},
      albumPlayButton: {
        color: theme.palette.primary.contrastText,
        backgroundColor: theme.palette.primary.main,
        boxShadow: `0 6px 18px ${alpha(theme.palette.primary.main, 0.45)}`,
        transform: 'translateY(6px) scale(0.92)',
        transition:
          'transform 180ms cubic-bezier(0.22, 1, 0.36, 1), background-color 140ms ease',
        '&:hover': {
          backgroundColor: theme.palette.primary.dark,
          transform: 'translateY(0) scale(1.06)',
        },
      },
    }
  },
  { name: 'NDAlbumGridView' },
)

const useCoverStyles = makeStyles({
  coverContainer: {
    width: '100%',
    aspectRatio: '1',
    overflow: 'hidden',
    borderRadius: 10,
  },
  cover: {
    display: 'inline-block',
    width: '100%',
    objectFit: 'contain',
    // The image fills this box absolutely, so it lends no height: a remount that has not been
    // re-measured yet would collapse the tile and blank the cover for a frame.
    aspectRatio: '1',
    height: (props) => props.height,
    transition:
      'opacity 0.3s ease-in-out, transform 280ms cubic-bezier(0.22, 1, 0.36, 1)',
    '& img': {
      transition:
        'opacity 150ms ease-out, transform 280ms cubic-bezier(0.22, 1, 0.36, 1)',
    },
  },
})

const getColsForWidth = (width) => {
  if (width === 'xs') return 2
  if (width === 'sm') return 3
  if (width === 'md') return 4
  if (width === 'lg') return 6
  return 9
}

const Cover = withContentRect('bounds')(({
  record,
  measureRef,
  contentRect,
}) => {
  // Force height to be the same as the width determined by the GridList
  // noinspection JSSuspiciousNameCombination
  const classes = useCoverStyles({ height: contentRect.bounds.width })
  const [, dragAlbumRef] = useDrag(
    () => ({
      type: DraggableTypes.ALBUM,
      item: { albumIds: [record.id] },
      options: { dropEffect: 'copy' },
    }),
    [record],
  )

  return (
    <div ref={measureRef} className={classes.coverContainer}>
      <div ref={dragAlbumRef}>
        <Artwork
          record={record}
          square
          className={classes.cover}
          title={record.name}
        />
      </div>
    </div>
  )
})

const AlbumGridTile = ({ showArtist, record, basePath, ...props }) => {
  const classes = useStyles()
  const isDesktop = useMediaQuery((theme) => theme.breakpoints.up('md'), {
    noSsr: true,
  })
  const { openMenuRef, handleContextMenu } = useRowContextMenu({
    disabled: record?.missing,
  })
  if (!record) {
    return null
  }
  const computedClasses = clsx(
    classes.albumContainer,
    record.missing && classes.missingAlbum,
  )
  return (
    <RowMenuContext.Provider value={openMenuRef}>
      <div className={computedClasses} onContextMenu={handleContextMenu}>
        <Link
          className={classes.link}
          to={linkToRecord(basePath, record.id, 'show')}
        >
          <Cover record={record} />
          <AlbumUnanalysedBadge record={record} variant="overlay" />
          <GridListTileBar
            className={isDesktop ? classes.tileBar : classes.tileBarMobile}
            subtitle={
              !record.missing && (
                <PlayButton
                  className={classes.albumPlayButton}
                  record={record}
                  size="small"
                />
              )
            }
            actionIcon={<AlbumContextMenu record={record} color={'white'} />}
          />
        </Link>
        <Link
          className={classes.albumLink}
          to={linkToRecord(basePath, record.id, 'show')}
        >
          <span>
            <OverflowTooltip title={record.name}>
              <Typography className={classes.albumName}>
                {record.name}
              </Typography>
            </OverflowTooltip>
            {record.tags && record.tags['albumversion'] && (
              <Typography className={classes.albumVersion}>
                {record.tags['albumversion']}
              </Typography>
            )}
          </span>
        </Link>
        {showArtist ? (
          <ArtistLinkField record={record} className={classes.albumSubtitle} />
        ) : (
          <AlbumDatesField record={record} className={classes.albumSubtitle} />
        )}
      </div>
    </RowMenuContext.Provider>
  )
}

const LoadedAlbumGrid = ({ ids, data, basePath, width }) => {
  const classes = useStyles()
  const { filterValues } = useListContext()
  const isArtistView = !!(filterValues && filterValues.artist_id)
  return (
    <div className={classes.root}>
      <GridList
        component={'div'}
        cellHeight={'auto'}
        cols={getColsForWidth(width)}
        spacing={20}
      >
        {ids.map((id) => (
          <GridListTile className={classes.gridListTile} key={id}>
            <AlbumGridTile
              record={data[id]}
              basePath={basePath}
              showArtist={!isArtistView}
            />
          </GridListTile>
        ))}
      </GridList>
    </div>
  )
}

const AlbumGridView = ({
  albumListType,
  loaded,
  loading,
  seed,
  shownSeed,
  ...props
}) => {
  // ArtistShow renders this grid too, with no roll to track, so own a ref when none is passed.
  const ownSeed = useRef(null)
  // A re-roll replaces every album, so the previous roll must not linger while it loads.
  const rerolling =
    useRollChanged(shownSeed ?? ownSeed, seed, loading) &&
    albumListType === 'random'
  const hide = rerolling || !props.data || !props.ids
  return hide ? <Loading /> : <LoadedAlbumGrid {...props} />
}

const AlbumGridViewWithWidth = withWidth()(AlbumGridView)

export default AlbumGridViewWithWidth
