import { useEffect, useState } from 'react'
import {
  Card,
  CardContent,
  Collapse,
  makeStyles,
  Typography,
  useMediaQuery,
  useTheme,
  withWidth,
} from '@material-ui/core'
import { alpha } from '@material-ui/core/styles'
import {
  ArrayField,
  ChipField,
  Link,
  SingleFieldList,
  useRecordContext,
  useTranslate,
} from 'react-admin'
import Lightbox from 'react-image-lightbox'
import config from '../config'
import 'react-image-lightbox/style.css'
import subsonic from '../subsonic'
import { Artwork } from '../common/Artwork'
import useCoverPalette from '../common/useCoverPalette'
import {
  AlbumUnanalysedBadge,
  ArtistLinkField,
  CollapsibleComment,
  DurationField,
  formatRange,
  LoveButton,
  RatingField,
  SizeField,
  useAlbumsPerPage,
} from '../common'
import { useDateLocale } from '../i18n/useDateLocale'
import { formatFullDate, intersperse } from '../utils'
import AlbumExternalLinks from './AlbumExternalLinks'
import { SafeHTML } from '../common/SafeHTML'
import { AlbumContextMenu } from '../common/ContextMenus'
import { usePositionContextMenu } from '../common/SongRowMenuContext'

const useStyles = makeStyles(
  (theme) => {
    const isDark = theme.palette.type === 'dark'
    return {
      root: {
        borderRadius: 16,
        overflow: 'hidden',
        border: `1px solid ${alpha(
          isDark ? '#ffffff' : '#000000',
          isDark ? 0.08 : 0.06,
        )}`,
        boxShadow: isDark
          ? '0 10px 32px rgba(0, 0, 0, 0.34)'
          : '0 8px 26px rgba(0, 0, 0, 0.08)',
        transition: 'background 450ms ease, border-color 450ms ease',
        [theme.breakpoints.down('xs')]: {
          padding: '0.9em',
          minWidth: '20em',
        },
        [theme.breakpoints.up('sm')]: {
          padding: '1.35em 1.5em',
          minWidth: '32em',
        },
      },
      cardContents: {
        display: 'flex',
        alignItems: 'center',
        gap: theme.spacing(2.5),
      },
      details: {
        display: 'flex',
        flexDirection: 'column',
        flex: 1,
        minWidth: 0,
      },
      content: {
        flex: '2 0 auto',
        padding: `${theme.spacing(0.5, 0)} !important`,
      },
      coverParent: {
        [theme.breakpoints.down('xs')]: {
          height: '8em',
          width: '8em',
          minWidth: '8em',
        },
        [theme.breakpoints.up('sm')]: {
          height: '11em',
          width: '11em',
          minWidth: '11em',
        },
        [theme.breakpoints.up('lg')]: {
          height: '15em',
          width: '15em',
          minWidth: '15em',
        },
        backgroundColor: 'transparent',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: 12,
        overflow: 'hidden',
        boxShadow: isDark
          ? '0 16px 40px rgba(0, 0, 0, 0.55)'
          : '0 14px 34px rgba(0, 0, 0, 0.2)',
        transition:
          'transform 220ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 400ms ease',
        '&:hover': {
          transform: 'scale(1.02)',
        },
        '@media (prefers-reduced-motion: reduce)': {
          transition: 'none',
          '&:hover': {
            transform: 'none',
          },
        },
      },
      cover: {
        objectFit: 'contain',
        cursor: 'pointer',
        display: 'block',
        width: '100%',
        height: '100%',
        backgroundColor: 'transparent',
        transition: 'opacity 0.3s ease-in-out',
      },
      loveButton: {
        top: theme.spacing(-0.2),
        left: theme.spacing(0.5),
      },
      notes: {
        display: 'inline-block',
        marginTop: '1em',
        float: 'left',
        wordBreak: 'break-word',
        cursor: 'pointer',
      },
      recordName: {
        fontWeight: 700,
        letterSpacing: '-0.02em',
        lineHeight: 1.2,
      },
      recordArtist: {
        fontWeight: 500,
        marginTop: theme.spacing(0.35),
      },
      recordMeta: {
        marginTop: theme.spacing(0.5),
        color: theme.palette.text.secondary,
        fontSize: '0.875rem',
        fontVariantNumeric: 'tabular-nums',
      },
      genreList: {
        marginTop: theme.spacing(1),
        '& .MuiChip-root': {
          backdropFilter: 'blur(8px)',
          backgroundColor: alpha(
            theme.palette.text.primary,
            isDark ? 0.1 : 0.07,
          ),
          border: `1px solid ${alpha(
            theme.palette.text.primary,
            isDark ? 0.12 : 0.08,
          )}`,
        },
      },
      externalLinks: {
        marginTop: theme.spacing(1.5),
      },
      unanalysedBadge: {
        marginLeft: theme.spacing(1),
      },
    }
  },
  {
    name: 'NDAlbumDetails',
  },
)

const useGetHandleGenreClick = (width) => {
  const [perPage] = useAlbumsPerPage(width)

  return (id) => {
    return `/album?filter={"genre_id":["${id}"]}&order=ASC&sort=name&perPage=${perPage}`
  }
}

const GenreChipField = withWidth()(({ width, ...rest }) => {
  const record = useRecordContext(rest)
  const genreLink = useGetHandleGenreClick(width)

  return (
    <Link to={genreLink(record.id)} onClick={(e) => e.stopPropagation()}>
      <ChipField
        source="name"
        // Workaround to force ChipField to be clickable
        onClick={() => {}}
      />
    </Link>
  )
})

const GenreList = () => {
  const classes = useStyles()
  return (
    <ArrayField className={classes.genreList} source={'genres'}>
      <SingleFieldList linkType={false}>
        <GenreChipField />
      </SingleFieldList>
    </ArrayField>
  )
}

export const Details = (props) => {
  const isXsmall = useMediaQuery((theme) => theme.breakpoints.down('xs'))
  const translate = useTranslate()
  const record = useRecordContext(props)
  const locale = useDateLocale()

  // Create an array of detail elements
  let details = []
  const addDetail = (obj) => {
    const id = details.length
    details.push(<span key={`detail-${record.id}-${id}`}>{obj}</span>)
  }

  // Calculate date related fields
  const yearRange = formatRange(record, 'year')
  const date = record.date ? formatFullDate(record.date, locale) : yearRange

  const originalDate = record.originalDate
    ? formatFullDate(record.originalDate, locale)
    : formatRange(record, 'originalYear')
  const releaseDate =
    record?.releaseDate && formatFullDate(record.releaseDate, locale)

  const dateToUse = originalDate || date
  const isOriginalDate = originalDate && dateToUse !== date
  const showDate = dateToUse && dateToUse !== releaseDate

  // Get label for the main date display
  const getDateLabel = () => {
    if (isXsmall) return '♫'
    if (isOriginalDate) return translate('resources.album.fields.originalDate')
    return null
  }

  // Get label for release date display
  const getReleaseDateLabel = () => {
    if (!isXsmall) return translate('resources.album.fields.releaseDate')
    if (showDate) return '○'
    return null
  }

  // Display dates with appropriate labels
  if (showDate) {
    addDetail(<>{[getDateLabel(), dateToUse].filter(Boolean).join('  ')}</>)
  }

  if (releaseDate) {
    addDetail(
      <>{[getReleaseDateLabel(), releaseDate].filter(Boolean).join('  ')}</>,
    )
  }
  addDetail(
    <>
      {record.songCount +
        ' ' +
        translate('resources.song.name', {
          smart_count: record.songCount,
        })}
    </>,
  )
  !isXsmall && addDetail(<DurationField source={'duration'} />)
  !isXsmall && addDetail(<SizeField source="size" />)

  // Return the details rendered with separators
  return <>{intersperse(details, ' · ')}</>
}

const AlbumDetails = (props) => {
  const record = useRecordContext(props)
  const isXsmall = useMediaQuery((theme) => theme.breakpoints.down('xs'))
  const isDesktop = useMediaQuery((theme) => theme.breakpoints.up('lg'))
  const isDark = useTheme().palette.type === 'dark'
  const classes = useStyles()
  const [expanded, setExpanded] = useState(false)
  const [albumInfo, setAlbumInfo] = useState()
  const [isLightboxOpen, setLightboxOpen] = useState(false)
  const { menuState, openContextMenu, closeContextMenu } =
    usePositionContextMenu()

  const coverSampleUrl = record ? subsonic.getCoverArtUrl(record, 300) : ''
  const coverPalette = useCoverPalette(coverSampleUrl, isDark)

  const heroStyle = coverPalette
    ? {
        backgroundImage: `radial-gradient(640px 360px at 14% 28%, rgba(${coverPalette.glowRgb}, ${isDark ? 0.36 : 0.2}), rgba(${coverPalette.secondaryRgb}, ${isDark ? 0.14 : 0.08}) 52%, transparent 82%)`,
        borderColor: `rgba(${coverPalette.accentRgb}, ${isDark ? 0.24 : 0.18})`,
      }
    : undefined

  const coverGlowStyle = coverPalette
    ? {
        boxShadow: `0 18px 46px rgba(${coverPalette.glowRgb}, ${isDark ? 0.48 : 0.3})`,
      }
    : undefined

  let notes = albumInfo?.notes || record.notes

  if (notes) {
    notes += '..'
  }

  useEffect(() => {
    subsonic
      .getAlbumInfo(record.id)
      .then((resp) => resp.json['subsonic-response'])
      .then((data) => {
        if (data.status === 'ok') {
          setAlbumInfo(data.albumInfo)
        }
      })
      .catch((e) => {
        // eslint-disable-next-line no-console
        console.error('error on album page', e)
      })
  }, [record])

  const fullImageUrl = subsonic.getCoverArtUrl(record)

  return (
    <Card
      className={classes.root}
      style={heroStyle}
      onContextMenu={(e) => {
        if (!isLightboxOpen) {
          openContextMenu(e, record)
        }
      }}
    >
      <div className={classes.cardContents}>
        <div className={classes.coverParent} style={coverGlowStyle}>
          <Artwork
            record={record}
            fit="contain"
            className={classes.cover}
            title={record.name}
            onClick={() => setLightboxOpen(true)}
          />
        </div>
        <div className={classes.details}>
          <CardContent className={classes.content}>
            <Typography
              variant={isDesktop ? 'h5' : 'h6'}
              className={classes.recordName}
            >
              {record.name}
              <LoveButton
                className={classes.loveButton}
                record={record}
                resource={'album'}
                size={isDesktop ? 'default' : 'small'}
                aria-label="love"
                color="primary"
              />
            </Typography>
            <Typography component={'h6'} className={classes.recordArtist}>
              {record?.tags?.['albumversion']}
            </Typography>
            <Typography component={'h6'} className={classes.recordArtist}>
              <ArtistLinkField record={record} />
            </Typography>
            <Typography component={'div'} className={classes.recordMeta}>
              <Details />
              <AlbumUnanalysedBadge
                record={record}
                variant="inline"
                className={classes.unanalysedBadge}
              />
            </Typography>
            {config.enableStarRating && (
              <div>
                <RatingField
                  record={record}
                  resource={'album'}
                  size={isDesktop ? 'medium' : 'small'}
                />
              </div>
            )}
            {isDesktop ? (
              <GenreList />
            ) : (
              <Typography component={'p'}>{record.genre}</Typography>
            )}
            {!isXsmall && (
              <Typography component={'div'} className={classes.recordMeta}>
                {config.enableExternalServices && (
                  <AlbumExternalLinks className={classes.externalLinks} />
                )}
              </Typography>
            )}
            {isDesktop && notes && (
              <Collapse
                collapsedHeight={'2.75em'}
                in={expanded}
                timeout={'auto'}
                className={classes.notes}
              >
                <Typography
                  variant={'body1'}
                  onClick={() => setExpanded(!expanded)}
                >
                  <span>
                    <SafeHTML>{notes}</SafeHTML>
                  </span>
                </Typography>
              </Collapse>
            )}
            {isDesktop && record['comment'] && (
              <CollapsibleComment record={record} />
            )}
          </CardContent>
        </div>
      </div>
      {!isDesktop && record['comment'] && (
        <CollapsibleComment record={record} />
      )}
      {!isDesktop && notes && (
        <div className={classes.notes}>
          <Collapse collapsedHeight={'1.5em'} in={expanded} timeout={'auto'}>
            <Typography
              variant={'body1'}
              onClick={() => setExpanded(!expanded)}
            >
              <span>
                <SafeHTML>{notes}</SafeHTML>
              </span>
            </Typography>
          </Collapse>
        </div>
      )}
      {isLightboxOpen && (
        <Lightbox
          imagePadding={50}
          animationDuration={200}
          imageTitle={record.name}
          mainSrc={fullImageUrl}
          onCloseRequest={() => setLightboxOpen(false)}
        />
      )}
      {menuState && (
        <AlbumContextMenu
          headless
          record={menuState.record}
          anchorPosition={menuState.anchorPosition}
          onClose={closeContextMenu}
        />
      )}
    </Card>
  )
}

export default AlbumDetails
