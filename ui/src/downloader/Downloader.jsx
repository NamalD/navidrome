import React, { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { Title, useNotify, useTranslate } from 'react-admin'
import {
  Avatar,
  Button,
  Card,
  CardContent,
  CircularProgress,
  Collapse,
  LinearProgress,
  List,
  ListItem,
  ListItemAvatar,
  ListItemText,
  Link,
  TextField,
  Tooltip,
  Typography,
} from '@material-ui/core'
import { alpha, makeStyles } from '@material-ui/core/styles'
import AlbumIcon from '@material-ui/icons/Album'
import ExpandLessIcon from '@material-ui/icons/ExpandLess'
import ExpandMoreIcon from '@material-ui/icons/ExpandMore'
import { useInterval } from '../common'
import { httpClient } from '../dataProvider'
import { REST_URL } from '../consts'

const POLL_INTERVAL = 3000
const POST_SCAN_REFRESH_DELAY = 6000
const SUGGESTIONS_COLLAPSED_KEY = 'nd.downloader.suggestionsCollapsed'
const FEATURED_COUNT = 3

const readSuggestionsCollapsed = () => {
  try {
    return localStorage.getItem(SUGGESTIONS_COLLAPSED_KEY) === 'true'
  } catch {
    return false
  }
}

const useStyles = makeStyles((theme) => {
  const isDark = theme.palette.type === 'dark'
  const isStudioNoir = Boolean(theme.studioNoir)
  const hairline = isStudioNoir
    ? 'rgba(240, 240, 244, 0.085)'
    : alpha(theme.palette.divider, isDark ? 0.16 : 0.12)
  const ground = isStudioNoir ? '#19191b' : theme.palette.background.paper
  const recessed = isStudioNoir
    ? '#131315'
    : alpha(theme.palette.text.primary, isDark ? 0.05 : 0.04)
  const quietSurface = isStudioNoir
    ? '#212124'
    : alpha(theme.palette.text.primary, isDark ? 0.04 : 0.03)
  const accent = isStudioNoir ? '#98a2eb' : theme.palette.primary.main

  return {
    root: {
      marginTop: '1em',
      backgroundColor: isStudioNoir ? ground : undefined,
      boxShadow: isStudioNoir ? 'none' : undefined,
      border: isStudioNoir ? 'none' : undefined,
      position: 'relative',
    },
    content: {
      padding: isStudioNoir ? theme.spacing(3, 4, 2) : undefined,
      '&:last-child': {
        paddingBottom: isStudioNoir ? theme.spacing(2) : undefined,
      },
    },
    searchForm: {
      display: 'flex',
      alignItems: 'flex-start',
      gap: theme.spacing(2),
    },
    searchInput: { flex: 1 },
    section: { marginTop: theme.spacing(4) },
    sectionHeader: {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: theme.spacing(1),
      marginBottom: theme.spacing(1.5),
    },
    sectionTitle: {
      display: 'flex',
      alignItems: 'baseline',
      gap: theme.spacing(1),
      fontWeight: 500,
      letterSpacing: '-0.015em',
    },
    sectionCount: {
      fontSize: '0.875rem',
      fontWeight: 400,
      color: theme.palette.text.secondary,
      fontVariantNumeric: 'tabular-nums',
    },
    collapseButton: {
      color: theme.palette.text.secondary,
      textTransform: 'none',
    },
    suggestionsHelp: {
      marginBottom: theme.spacing(2.5),
    },
    featuredRow: {
      display: 'grid',
      gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
      gap: theme.spacing(4),
      marginBottom: theme.spacing(4),
      [theme.breakpoints.down('md')]: {
        gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
      },
      [theme.breakpoints.down('xs')]: {
        gridTemplateColumns: '1fr',
      },
    },
    featuredCard: {
      display: 'flex',
      gap: theme.spacing(2.25),
      alignItems: 'center',
      minWidth: 0,
    },
    coverFeatured: {
      width: 120,
      height: 120,
      borderRadius: 4,
      flexShrink: 0,
      backgroundColor: recessed,
      border: `1px solid ${hairline}`,
    },
    featuredMeta: {
      display: 'flex',
      flexDirection: 'column',
      minWidth: 0,
      flex: 1,
      gap: 4,
    },
    featuredTitle: {
      fontSize: '1.05rem',
      fontWeight: 500,
      lineHeight: 1.25,
      color: theme.palette.text.primary,
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      display: '-webkit-box',
      WebkitLineClamp: 2,
      WebkitBoxOrient: 'vertical',
    },
    featuredArtist: {
      fontSize: '0.84rem',
      color: theme.palette.text.secondary,
      whiteSpace: 'nowrap',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
    },
    featuredReason: {
      fontSize: '0.75rem',
      color: theme.palette.text.secondary,
      opacity: 0.82,
      lineHeight: 1.4,
      marginBottom: theme.spacing(0.75),
    },
    shelfDivider: {
      height: 1,
      width: '100%',
      backgroundColor: hairline,
      marginBottom: theme.spacing(3.5),
    },
    shelfGrid: {
      display: 'grid',
      gridTemplateColumns: 'repeat(auto-fill, minmax(175px, 1fr))',
      gap: theme.spacing(3),
    },
    shelfCard: {
      display: 'flex',
      flexDirection: 'column',
      gap: theme.spacing(1.25),
      minWidth: 0,
    },
    coverShelf: {
      width: '100%',
      height: 'auto',
      aspectRatio: '1 / 1',
      borderRadius: 4,
      backgroundColor: recessed,
      border: `1px solid ${hairline}`,
    },
    shelfMeta: {
      display: 'flex',
      flexDirection: 'column',
      gap: 3,
      minWidth: 0,
      flex: 1,
    },
    shelfTitle: {
      fontSize: '0.84rem',
      fontWeight: 500,
      color: theme.palette.text.primary,
      whiteSpace: 'nowrap',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
    },
    shelfArtist: {
      fontSize: '0.76rem',
      color: theme.palette.text.secondary,
      whiteSpace: 'nowrap',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
    },
    shelfReason: {
      fontSize: '0.7rem',
      color: theme.palette.text.secondary,
      opacity: 0.72,
      lineHeight: 1.35,
      marginTop: 2,
    },
    findButton: {
      alignSelf: 'flex-start',
      borderColor: hairline,
      color: theme.palette.text.secondary,
      fontSize: '0.72rem',
      padding: '3px 12px',
      textTransform: 'none',
      borderRadius: 4,
      '&:hover': {
        borderColor: accent,
        color: theme.palette.text.primary,
        backgroundColor: quietSurface,
      },
    },
    shelfFindButton: {
      width: '100%',
      marginTop: 'auto',
      borderColor: hairline,
      color: theme.palette.text.secondary,
      fontSize: '0.72rem',
      padding: '4px 8px',
      textTransform: 'none',
      borderRadius: 4,
      '&:hover': {
        borderColor: accent,
        color: theme.palette.text.primary,
        backgroundColor: quietSurface,
      },
    },
    albumLink: {
      color: 'inherit',
      textDecoration: 'none',
      '&:hover': {
        textDecoration: 'underline',
      },
    },
    cover: {
      width: 52,
      height: 52,
      borderRadius: 4,
      marginRight: theme.spacing(2),
      backgroundColor: recessed,
      border: `1px solid ${hairline}`,
    },
    resultItem: {
      display: 'flex',
      alignItems: 'center',
      gap: theme.spacing(1.5),
      borderBottom: `1px solid ${hairline}`,
      paddingLeft: 0,
      paddingRight: 0,
    },
    resultText: { minWidth: 0, flex: 1 },
    resultActions: {
      display: 'flex',
      alignItems: 'center',
      gap: theme.spacing(2),
      flexShrink: 0,
    },
    listens: {
      color: theme.palette.text.secondary,
      opacity: 0.72,
      fontSize: '0.8125rem',
      fontVariantNumeric: 'tabular-nums',
      whiteSpace: 'nowrap',
    },
    progress: {
      marginTop: theme.spacing(0.75),
      height: 2,
      borderRadius: 0,
      backgroundColor: recessed,
      '& .MuiLinearProgress-bar': {
        backgroundColor: accent,
      },
    },
    /* Docked Bottom Queue Seam (R2 Variant 02) */
    queueDock: {
      position: 'sticky',
      bottom: 0,
      marginTop: theme.spacing(5),
      backgroundColor: ground,
      borderTop: `1px solid ${hairline}`,
      zIndex: 5,
    },
    queueBar: {
      width: '100%',
      minHeight: 44,
      padding: theme.spacing(0.75, 2),
      backgroundColor: ground,
      border: 0,
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: theme.spacing(2),
      cursor: 'pointer',
      color: theme.palette.text.primary,
      textAlign: 'left',
      fontFamily: 'inherit',
      transition: 'background-color 140ms ease',
      '&:hover': {
        backgroundColor: recessed,
      },
      '&:focus-visible': {
        outline: `2px solid ${accent}`,
        outlineOffset: -2,
      },
    },
    queueBarLeft: {
      display: 'flex',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: theme.spacing(1.5),
      minWidth: 0,
      fontSize: '0.8rem',
    },
    queueBarLabel: {
      fontWeight: 500,
      color: theme.palette.text.primary,
    },
    queueBarActive: {
      color: accent,
      fontWeight: 500,
      whiteSpace: 'nowrap',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      maxWidth: 340,
    },
    queueBarMeta: {
      fontFamily:
        "'SF Mono', 'Menlo', 'Monaco', 'Consolas', 'Liberation Mono', monospace",
      fontSize: '0.72rem',
      color: theme.palette.text.secondary,
      fontVariantNumeric: 'tabular-nums',
    },
    queueBarTrack: {
      width: 96,
      height: 2,
      backgroundColor: recessed,
      overflow: 'hidden',
      flexShrink: 0,
    },
    queueBarFill: {
      height: '100%',
      backgroundColor: accent,
      transition: 'width 200ms linear',
    },
    queueBarToggle: {
      display: 'inline-flex',
      alignItems: 'center',
      gap: 4,
      fontSize: '0.75rem',
      color: theme.palette.text.secondary,
      flexShrink: 0,
    },
    queueDrawer: {
      backgroundColor: recessed,
      borderTop: `1px solid ${hairline}`,
      padding: theme.spacing(2),
    },
    queueGrid: {
      display: 'grid',
      gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))',
      gap: theme.spacing(1.5),
      padding: 0,
      margin: 0,
      listStyle: 'none',
    },
    queueCard: {
      display: 'flex',
      alignItems: 'center',
      gap: theme.spacing(1.5),
      padding: theme.spacing(1.25, 1.5),
      backgroundColor: quietSurface,
      border: `1px solid ${hairline}`,
      borderRadius: 4,
      minWidth: 0,
    },
    queueCover: {
      width: 40,
      height: 40,
      borderRadius: 3,
      flexShrink: 0,
      backgroundColor: ground,
      border: `1px solid ${hairline}`,
    },
    queueCardMeta: {
      minWidth: 0,
      flex: 1,
    },
    queueCardTitle: {
      fontSize: '0.82rem',
      fontWeight: 500,
      color: theme.palette.text.primary,
      whiteSpace: 'nowrap',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
    },
  }
})

const isActive = (job) => job.status === 'queued' || job.status === 'running'

const isLink = (text) => /^https:\/\/\S+$/.test(text)

const Cover = ({ src, className }) => (
  <ListItemAvatar>
    <Avatar variant="rounded" src={src || undefined} className={className}>
      <AlbumIcon />
    </Avatar>
  </ListItemAvatar>
)

const ArtTile = ({ src, className }) => (
  <Avatar variant="rounded" src={src || undefined} className={className}>
    <AlbumIcon />
  </Avatar>
)

const jobStatus = (job, translate) => {
  switch (job.status) {
    case 'queued':
      return translate('downloader.status.queued')
    case 'running':
      return job.tracksTotal > 0
        ? translate('downloader.status.running', {
            done: job.tracksDone + job.tracksFailed + job.tracksSkipped,
            total: job.tracksTotal,
            track: job.currentTrack,
          })
        : translate('downloader.status.starting')
    case 'completed':
      if (job.tracksDone === 0) {
        return translate('downloader.status.alreadyInLibrary')
      }
      return job.tracksFailed > 0
        ? translate('downloader.status.completedWithFailures', {
            smart_count: job.tracksDone,
            failed: job.tracksFailed,
          })
        : translate('downloader.status.completed', {
            smart_count: job.tracksDone,
          })
    default:
      return translate('downloader.status.failed', { error: job.error })
  }
}

const JobProgress = ({ job, className }) => {
  if (!isActive(job)) {
    return null
  }
  const known = job.status === 'running' && job.tracksTotal > 0
  const finished = job.tracksDone + job.tracksFailed + job.tracksSkipped
  return (
    <LinearProgress
      className={className}
      variant={known ? 'determinate' : 'indeterminate'}
      value={known ? (finished / job.tracksTotal) * 100 : undefined}
    />
  )
}

const formatDate = (iso) => {
  const date = new Date(iso)
  return isNaN(date) ? '' : date.toLocaleDateString()
}

const compactNumber = new Intl.NumberFormat('en', {
  notation: 'compact',
  maximumFractionDigits: 1,
})

const formatListens = (count) => compactNumber.format(count)

const AlbumTitle = ({ album, className, linkClassName }) => (
  <Typography component="div" className={className}>
    {album.infoUrl ? (
      <Link
        href={album.infoUrl}
        target="_blank"
        rel="noopener noreferrer"
        className={linkClassName}
      >
        {album.title}
      </Link>
    ) : (
      album.title
    )}
  </Typography>
)

// Two-row Studio Noir Picks layout (R2 Variant 02):
// Row 1: Featured Row (first 3 albums) + 1px hairline + Row 2: Quiet Shelf (remaining albums).
const Suggestions = ({
  suggestions,
  collapsed,
  onToggleCollapse,
  onFind,
  classes,
  translate,
}) => {
  if (!suggestions?.albums?.length) {
    return null
  }
  const featured = suggestions.albums.slice(0, FEATURED_COUNT)
  const shelf = suggestions.albums.slice(FEATURED_COUNT)

  return (
    <div className={classes.section}>
      <div className={classes.sectionHeader}>
        <Typography variant="h6" className={classes.sectionTitle}>
          {translate('downloader.suggestions')}
          <span className={classes.sectionCount}>
            ({suggestions.albums.length})
          </span>
        </Typography>
        <Button
          size="small"
          onClick={onToggleCollapse}
          aria-expanded={!collapsed}
          aria-controls="downloader-suggestions-list"
          endIcon={collapsed ? <ExpandMoreIcon /> : <ExpandLessIcon />}
          className={classes.collapseButton}
        >
          {translate(
            collapsed ? 'downloader.showPicks' : 'downloader.hidePicks',
          )}
        </Button>
      </div>
      <Collapse in={!collapsed} unmountOnExit>
        <div id="downloader-suggestions-list">
          <Typography
            variant="body2"
            color="textSecondary"
            className={classes.suggestionsHelp}
          >
            {translate('downloader.suggestionsHelp', {
              date: formatDate(suggestions.generatedAt),
            })}
          </Typography>

          <div className={classes.featuredRow} data-testid="picks-featured-row">
            {featured.map((album) => (
              <div
                key={`${album.artist}/${album.title}`}
                className={classes.featuredCard}
              >
                <ArtTile
                  src={album.artworkUrl}
                  className={classes.coverFeatured}
                />
                <div className={classes.featuredMeta}>
                  <AlbumTitle
                    album={album}
                    className={classes.featuredTitle}
                    linkClassName={classes.albumLink}
                  />
                  <div className={classes.featuredArtist}>
                    {[album.artist, album.year || null]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                  {album.reason && (
                    <div className={classes.featuredReason}>{album.reason}</div>
                  )}
                  <Button
                    variant="outlined"
                    size="small"
                    className={classes.findButton}
                    onClick={() => onFind(`${album.artist} ${album.title}`)}
                  >
                    {translate('downloader.find')}
                  </Button>
                </div>
              </div>
            ))}
          </div>

          {shelf.length > 0 && (
            <>
              <div
                className={classes.shelfDivider}
                data-testid="picks-shelf-divider"
              />
              <div
                className={classes.shelfGrid}
                data-testid="picks-quiet-shelf"
              >
                {shelf.map((album) => (
                  <div
                    key={`${album.artist}/${album.title}`}
                    className={classes.shelfCard}
                  >
                    <ArtTile
                      src={album.artworkUrl}
                      className={classes.coverShelf}
                    />
                    <div className={classes.shelfMeta}>
                      <AlbumTitle
                        album={album}
                        className={classes.shelfTitle}
                        linkClassName={classes.albumLink}
                      />
                      <div className={classes.shelfArtist}>
                        {[album.artist, album.year || null]
                          .filter(Boolean)
                          .join(' · ')}
                      </div>
                      {album.reason && (
                        <div className={classes.shelfReason}>
                          {album.reason}
                        </div>
                      )}
                    </div>
                    <Button
                      variant="outlined"
                      size="small"
                      className={classes.shelfFindButton}
                      onClick={() => onFind(`${album.artist} ${album.title}`)}
                    >
                      {translate('downloader.find')}
                    </Button>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </Collapse>
    </div>
  )
}

const DownloadQueueDock = ({ jobs, open, onToggle, classes, translate }) => {
  if (!jobs.length) {
    return null
  }
  const running = jobs.find((j) => j.status === 'running')
  const queuedCount = jobs.filter((j) => j.status === 'queued').length
  const completedCount = jobs.filter((j) => j.status === 'completed').length
  const failedCount = jobs.filter((j) => j.status === 'failed').length

  const runningPct =
    running && running.tracksTotal > 0
      ? Math.round(
          ((running.tracksDone + running.tracksFailed + running.tracksSkipped) /
            running.tracksTotal) *
            100,
        )
      : null

  const summaryParts = []
  if (queuedCount > 0) summaryParts.push(`${queuedCount} queued`)
  if (completedCount > 0) summaryParts.push(`${completedCount} done`)
  if (failedCount > 0) summaryParts.push(`${failedCount} failed`)

  return (
    <section
      className={classes.queueDock}
      aria-label={translate('downloader.downloads')}
      data-testid="download-queue-dock"
    >
      <Collapse in={open} unmountOnExit>
        <div
          id="downloader-queue-drawer"
          className={classes.queueDrawer}
          data-testid="download-queue-drawer"
        >
          <ul className={classes.queueGrid}>
            {jobs.map((job) => (
              <li key={job.id} className={classes.queueCard}>
                <ArtTile src={job.artworkUrl} className={classes.queueCover} />
                <div className={classes.queueCardMeta}>
                  <Typography
                    component="div"
                    className={classes.queueCardTitle}
                  >
                    {[job.title || job.url, job.artist]
                      .filter(Boolean)
                      .join(' · ')}
                  </Typography>
                  <Typography
                    variant="body2"
                    color={job.status === 'failed' ? 'error' : 'textSecondary'}
                  >
                    {jobStatus(job, translate)}
                  </Typography>
                  <JobProgress job={job} className={classes.progress} />
                </div>
              </li>
            ))}
          </ul>
        </div>
      </Collapse>

      <button
        type="button"
        className={classes.queueBar}
        onClick={onToggle}
        aria-expanded={open}
        aria-controls="downloader-queue-drawer"
        data-testid="download-queue-bar"
      >
        <div className={classes.queueBarLeft}>
          <span className={classes.queueBarLabel}>
            {translate('downloader.downloads')}
          </span>
          {running && (
            <>
              <span className={classes.queueBarActive}>
                {[running.artist, running.title || running.url]
                  .filter(Boolean)
                  .join(' — ')}
              </span>
              {runningPct !== null && (
                <>
                  <span className={classes.queueBarTrack} aria-hidden="true">
                    <span
                      className={classes.queueBarFill}
                      style={{ width: `${runningPct}%`, display: 'block' }}
                    />
                  </span>
                  <span className={classes.queueBarMeta}>{runningPct}%</span>
                </>
              )}
            </>
          )}
          {summaryParts.length > 0 && (
            <span className={classes.queueBarMeta}>
              {summaryParts.join(' · ')}
            </span>
          )}
        </div>
        <span className={classes.queueBarToggle}>
          {open ? (
            <>
              <span>Hide queue</span>
              <ExpandMoreIcon fontSize="small" />
            </>
          ) : (
            <>
              <span>Show queue ({jobs.length})</span>
              <ExpandLessIcon fontSize="small" />
            </>
          )}
        </span>
      </button>
    </section>
  )
}

const Downloader = () => {
  const classes = useStyles()
  const translate = useTranslate()
  const notify = useNotify()
  const location = useLocation()
  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  // null until a search has been made
  const [results, setResults] = useState(null)
  const [jobs, setJobs] = useState([])
  const [queueOpen, setQueueOpen] = useState(true)
  const [suggestions, setSuggestions] = useState(null)
  const [suggestionsCollapsed, setSuggestionsCollapsed] = useState(
    readSuggestionsCollapsed,
  )

  const toggleSuggestions = useCallback(() => {
    setSuggestionsCollapsed((prev) => {
      const next = !prev
      try {
        localStorage.setItem(SUGGESTIONS_COLLAPSED_KEY, String(next))
      } catch {
        // Ignore storage write errors in restricted browsing contexts.
      }
      return next
    })
  }, [])

  const toggleQueue = useCallback(() => {
    setQueueOpen((prev) => !prev)
  }, [])

  const completedJobIdsRef = useRef(null)
  const refreshTimerRef = useRef(null)

  const loadSuggestions = useCallback(() => {
    httpClient(`${REST_URL}/downloader/suggestions`)
      .then(({ json }) => setSuggestions(json))
      .catch(() => {})
  }, [])

  const loadJobs = useCallback(() => {
    httpClient(`${REST_URL}/downloader/job`)
      .then(({ json }) => {
        setJobs(json)
        const completed = json
          .filter((job) => job.status === 'completed')
          .map((job) => job.id)
        if (completedJobIdsRef.current === null) {
          completedJobIdsRef.current = new Set(completed)
          return
        }
        let newlyCompleted = false
        for (const id of completed) {
          if (!completedJobIdsRef.current.has(id)) {
            completedJobIdsRef.current.add(id)
            newlyCompleted = true
          }
        }
        if (newlyCompleted) {
          loadSuggestions()
          clearTimeout(refreshTimerRef.current)
          refreshTimerRef.current = setTimeout(
            loadSuggestions,
            POST_SCAN_REFRESH_DELAY,
          )
        }
      })
      .catch(() => {})
  }, [loadSuggestions])

  useEffect(() => {
    loadJobs()
  }, [loadJobs])
  useInterval(loadJobs, jobs.some(isActive) ? POLL_INTERVAL : null)

  useEffect(() => {
    loadSuggestions()
  }, [loadSuggestions])

  useEffect(() => () => clearTimeout(refreshTimerRef.current), [])

  const runSearch = useCallback(
    (text) => {
      setSearching(true)
      httpClient(`${REST_URL}/downloader/search?q=${encodeURIComponent(text)}`)
        .then(({ json }) => setResults(json))
        .catch(() => notify('downloader.error', 'warning'))
        .finally(() => setSearching(false))
    },
    [notify],
  )

  // /downloader?q=<text> opens the page with that search already made
  const linkedQuery = new URLSearchParams(location.search).get('q')?.trim()
  useEffect(() => {
    if (linkedQuery) {
      setQuery(linkedQuery)
      runSearch(linkedQuery)
    }
  }, [linkedQuery, runSearch])

  const find = (text) => {
    setQuery(text)
    runSearch(text)
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const download = (item) => {
    httpClient(`${REST_URL}/downloader/job`, {
      method: 'POST',
      body: JSON.stringify(item),
    })
      .then(({ json }) => {
        setJobs((prev) => [json, ...prev.filter((job) => job.id !== json.id)])
        setQueueOpen(true)
        const name = item.title || json.title
        if (name) {
          notify('downloader.queuedToast', 'info', { name })
        } else {
          notify('downloader.queuedToastGeneric', 'info')
        }
      })
      .catch(() => notify('downloader.error', 'warning'))
  }

  const handleSubmit = (event) => {
    event.preventDefault()
    const text = query.trim()
    if (!text) {
      return
    }
    if (isLink(text)) {
      download({ url: text })
      setQuery('')
      return
    }
    runSearch(text)
  }

  const jobFor = (url) => jobs.find((job) => job.url === url)

  const downloadLabel = (job) => {
    if (!job || job.status === 'failed') {
      return translate('ra.action.download')
    }
    return translate(
      isActive(job) ? 'downloader.downloading' : 'downloader.downloaded',
    )
  }

  return (
    <Card className={classes.root}>
      <Title title={'Navidrome - ' + translate('menu.downloader')} />
      <CardContent className={classes.content}>
        <form className={classes.searchForm} onSubmit={handleSubmit}>
          <TextField
            id="downloader-search"
            className={classes.searchInput}
            variant="outlined"
            size="small"
            autoFocus
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            label={translate('downloader.searchLabel')}
            helperText={translate('downloader.searchHelp')}
          />
          <Button
            type="submit"
            variant="contained"
            color="primary"
            disabled={searching || !query.trim()}
          >
            {searching ? (
              <CircularProgress size={24} />
            ) : (
              translate(
                isLink(query.trim())
                  ? 'ra.action.download'
                  : 'ra.action.search',
              )
            )}
          </Button>
        </form>

        {results && (
          <div className={classes.section}>
            <Typography variant="h6" className={classes.sectionTitle}>
              {translate('downloader.results')}
            </Typography>
            {results.length === 0 && (
              <Typography color="textSecondary">
                {translate('downloader.noResults')}
              </Typography>
            )}
            <List>
              {results.map((album) => {
                const job = jobFor(album.url)
                return (
                  <ListItem key={album.url} className={classes.resultItem}>
                    <Cover src={album.artworkUrl} className={classes.cover} />
                    <ListItemText
                      className={classes.resultText}
                      primary={album.title}
                      secondary={[album.artist, album.year || null]
                        .filter(Boolean)
                        .join(' · ')}
                    />
                    <div className={classes.resultActions}>
                      {album.lastfmListens > 0 && (
                        <Tooltip
                          title={translate('downloader.lastfmListens', {
                            count: album.lastfmListens.toLocaleString(),
                          })}
                        >
                          <Typography
                            component="span"
                            variant="body2"
                            className={classes.listens}
                            data-testid="lastfm-listens"
                          >
                            {translate('downloader.listensCompact', {
                              count: formatListens(album.lastfmListens),
                            })}
                          </Typography>
                        </Tooltip>
                      )}
                      <Button
                        variant="outlined"
                        size="small"
                        disabled={Boolean(job) && job.status !== 'failed'}
                        onClick={() => download(album)}
                      >
                        {downloadLabel(job)}
                      </Button>
                    </div>
                  </ListItem>
                )
              })}
            </List>
          </div>
        )}

        <Suggestions
          suggestions={suggestions}
          collapsed={suggestionsCollapsed}
          onToggleCollapse={toggleSuggestions}
          onFind={find}
          classes={classes}
          translate={translate}
        />

        <DownloadQueueDock
          jobs={jobs}
          open={queueOpen}
          onToggle={toggleQueue}
          classes={classes}
          translate={translate}
        />
      </CardContent>
    </Card>
  )
}

export default Downloader
