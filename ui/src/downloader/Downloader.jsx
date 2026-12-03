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
  ListItemSecondaryAction,
  ListItemText,
  Link,
  TextField,
  Tooltip,
  Typography,
} from '@material-ui/core'
import { makeStyles } from '@material-ui/core/styles'
import AlbumIcon from '@material-ui/icons/Album'
import ExpandLessIcon from '@material-ui/icons/ExpandLess'
import ExpandMoreIcon from '@material-ui/icons/ExpandMore'
import { useInterval } from '../common'
import { httpClient } from '../dataProvider'
import { REST_URL } from '../consts'

const POLL_INTERVAL = 3000
const POST_SCAN_REFRESH_DELAY = 6000
const SUGGESTIONS_COLLAPSED_KEY = 'nd.downloader.suggestionsCollapsed'

const readSuggestionsCollapsed = () => {
  try {
    return localStorage.getItem(SUGGESTIONS_COLLAPSED_KEY) === 'true'
  } catch {
    return false
  }
}

const useStyles = makeStyles((theme) => ({
  root: { marginTop: '1em' },
  searchForm: {
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(2),
  },
  searchInput: { flex: 1 },
  section: { marginTop: theme.spacing(3) },
  sectionHeader: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.spacing(1),
  },
  sectionTitle: {
    display: 'flex',
    alignItems: 'baseline',
    gap: theme.spacing(1),
  },
  sectionCount: {
    fontSize: '0.875rem',
    fontWeight: 400,
    color: theme.palette.text.secondary,
  },
  collapseButton: {
    color: theme.palette.text.secondary,
    textTransform: 'none',
  },
  cover: { width: 56, height: 56, marginRight: theme.spacing(2) },
  // Leaves room for the button, which is wider than the icon a secondary action usually holds
  item: { paddingRight: theme.spacing(18) },
  resultItem: {
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(1.5),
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
  progress: { marginTop: theme.spacing(0.5) },
  reason: { display: 'block' },
}))

const isActive = (job) => job.status === 'queued' || job.status === 'running'

const isLink = (text) => /^https:\/\/\S+$/.test(text)

const Cover = ({ src, className }) => (
  <ListItemAvatar>
    <Avatar variant="rounded" src={src || undefined} className={className}>
      <AlbumIcon />
    </Avatar>
  </ListItemAvatar>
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

// The albums contrib/nowplaylist picked from the listening history this week. "Find" searches the catalog for
// one, the same as typing it.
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
          <Typography variant="body2" color="textSecondary">
            {translate('downloader.suggestionsHelp', {
              date: formatDate(suggestions.generatedAt),
            })}
          </Typography>
          <List>
            {suggestions.albums.map((album) => (
              <ListItem
                key={`${album.artist}/${album.title}`}
                className={classes.item}
              >
                <Cover src={album.artworkUrl} className={classes.cover} />
                <ListItemText
                  disableTypography
                  primary={
                    <Typography>
                      {album.infoUrl ? (
                        <Link
                          href={album.infoUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          {album.title}
                        </Link>
                      ) : (
                        album.title
                      )}
                    </Typography>
                  }
                  secondary={
                    <Typography variant="body2" color="textSecondary">
                      {[album.artist, album.year || null]
                        .filter(Boolean)
                        .join(' · ')}
                      {album.reason && (
                        <span className={classes.reason}>{album.reason}</span>
                      )}
                    </Typography>
                  }
                />
                <ListItemSecondaryAction>
                  <Button
                    variant="outlined"
                    size="small"
                    onClick={() => onFind(`${album.artist} ${album.title}`)}
                  >
                    {translate('downloader.find')}
                  </Button>
                </ListItemSecondaryAction>
              </ListItem>
            ))}
          </List>
        </div>
      </Collapse>
    </div>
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
      <CardContent>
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
            <Typography variant="h6">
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

        {jobs.length > 0 && (
          <div className={classes.section}>
            <Typography variant="h6">
              {translate('downloader.downloads')}
            </Typography>
            <List>
              {jobs.map((job) => (
                <ListItem key={job.id}>
                  <Cover src={job.artworkUrl} className={classes.cover} />
                  <ListItemText
                    disableTypography
                    primary={
                      <Typography>
                        {[job.title || job.url, job.artist]
                          .filter(Boolean)
                          .join(' · ')}
                      </Typography>
                    }
                    secondary={
                      <>
                        <Typography
                          variant="body2"
                          color={
                            job.status === 'failed' ? 'error' : 'textSecondary'
                          }
                        >
                          {jobStatus(job, translate)}
                        </Typography>
                        <JobProgress job={job} className={classes.progress} />
                      </>
                    }
                  />
                </ListItem>
              ))}
            </List>
          </div>
        )}
      </CardContent>
    </Card>
  )
}

export default Downloader
