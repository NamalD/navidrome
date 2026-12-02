import React, { useState, useEffect } from 'react'
import { useSelector } from 'react-redux'
import { useNotify, useTranslate } from 'react-admin'
import clsx from 'clsx'
import {
  Popover,
  CircularProgress,
  IconButton,
  makeStyles,
  Tooltip,
  Card,
  CardContent,
  CardActions,
  Divider,
  Box,
  LinearProgress,
  Typography,
} from '@material-ui/core'
import { FiActivity } from 'react-icons/fi'
import { BiError, BiMessageError } from 'react-icons/bi'
import { VscSync } from 'react-icons/vsc'
import { GiMagnifyingGlass } from 'react-icons/gi'
import subsonic from '../subsonic'
import { useInitialScanStatus } from './useInitialScanStatus'
import { useInterval } from '../common'
import { useScanElapsedTime } from './useScanElapsedTime'
import { formatBytes, formatDuration, formatShortDuration } from '../utils'
import { httpClient } from '../dataProvider'
import { REST_URL } from '../consts'
import config from '../config'

const useStyles = makeStyles((theme) => ({
  wrapper: {
    position: 'relative',
    color: (props) =>
      props.serverDown
        ? theme.palette.error.main
        : props.hasWarning
          ? theme.palette.warning.main
          : null,
  },
  progress: {
    color: theme.palette.primary.light,
    position: 'absolute',
    top: 10,
    left: 10,
    zIndex: 1,
  },
  button: {
    color: 'inherit',
    zIndex: 2,
  },
  counterStatus: {
    minWidth: '20em',
  },
  error: {
    color: theme.palette.error.main,
  },
  card: {
    maxWidth: 'none',
  },
  cardContent: {
    padding: theme.spacing(2, 3),
  },
  storageBar: {
    height: 8,
    borderRadius: 4,
    margin: theme.spacing(1, 0, 0.5),
  },
  storageBarFill: {
    borderRadius: 4,
  },
  storageBarFull: {
    borderRadius: 4,
    backgroundColor: theme.palette.error.main,
  },
  djMeta: {
    display: 'block',
    marginTop: theme.spacing(0.5),
  },
  djWarning: {
    display: 'block',
    marginTop: theme.spacing(0.5),
    color: theme.palette.warning.main,
  },
  djTrack: {
    display: 'block',
    marginTop: theme.spacing(0.25),
    maxWidth: '24em',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
}))

// At or above this share used, the bar turns red
const STORAGE_FULL_PERCENT = 90
// Treat a "running"/"uploading" desktop worker heartbeat older than this as stale.
const WORKER_STALE_MS = 10 * 60 * 1000

const formatRelativeDelta = (diffMs) => {
  const mins = Math.round(Math.abs(diffMs) / 60000)
  if (mins < 1) return '<1m'
  const hours = Math.floor(mins / 60)
  const remMins = mins % 60
  if (hours > 0) {
    return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`
  }
  return `${mins}m`
}

const formatClockTime = (iso) => {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

const formatNextRun = (iso, nowMs) => {
  const ts = Date.parse(iso)
  if (Number.isNaN(ts)) return null
  const clock = formatClockTime(iso)
  const diff = ts - nowMs
  if (diff > 0) {
    return `Next run: ${clock} (in ${formatRelativeDelta(diff)})`
  }
  return `Next run: ${clock} (pending)`
}

const getUptime = (serverStart) =>
  formatDuration((Date.now() - serverStart.startTime) / 1000)

const Uptime = () => {
  const serverStart = useSelector((state) => state.activity.serverStart)
  const [uptime, setUptime] = useState(getUptime(serverStart))
  useInterval(() => {
    setUptime(getUptime(serverStart))
  }, 1000)
  return <span>{uptime}</span>
}

// The share of the disk in use, out of what the library could use (as df reports it)
const usedPercent = ({ used, free }) =>
  used + free > 0 ? Math.round((used / (used + free)) * 100) : 0

const ActivityPanel = () => {
  const serverStart = useSelector((state) => state.activity.serverStart)
  const up = serverStart.startTime
  const scanStatus = useSelector((state) => state.activity.scanStatus)
  const elapsed = useScanElapsedTime(
    scanStatus.scanning,
    scanStatus.elapsedTime,
  )
  // Determine icon state: error (server down), warning (scan error), or normal
  const serverDown = !up
  const hasWarning = Boolean(scanStatus.error)
  const classes = useStyles({ serverDown, hasWarning })
  const translate = useTranslate()
  const notify = useNotify()
  const [anchorEl, setAnchorEl] = useState(null)
  const open = Boolean(anchorEl)
  const [storage, setStorage] = useState([])
  const [djStatus, setDjStatus] = useState(null)
  const [nowMs, setNowMs] = useState(() => Date.now())
  useInitialScanStatus()

  useEffect(() => {
    if (!open) return
    httpClient(`${REST_URL}/storage`)
      .then(({ json }) => setStorage(json))
      .catch(() => setStorage([]))
  }, [open])

  useEffect(() => {
    if (!open || !config.enableDJAnalysis) return
    let cancelled = false
    const fetchDjStatus = () => {
      httpClient(`${REST_URL}/dj/status`)
        .then(({ json }) => {
          if (!cancelled && json && typeof json.totalSongs === 'number') {
            setDjStatus(json)
            setNowMs(Date.now())
          }
        })
        .catch(() => {
          if (!cancelled) setDjStatus(null)
        })
    }
    fetchDjStatus()
    const timer = setInterval(fetchDjStatus, 5000)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [open])

  const handleMenuOpen = (event) => {
    setAnchorEl(event.currentTarget)
  }

  const handleMenuClose = () => {
    setAnchorEl(null)
  }
  const triggerScan = (full) => () => subsonic.startScan({ fullScan: full })

  useEffect(() => {
    if (serverStart.version && serverStart.version !== config.version) {
      notify('ra.notification.new_version', 'info', {}, false, 604800000 * 50)
    }
  }, [serverStart, notify])

  const tooltipTitle = scanStatus.error
    ? `${translate('activity.status')}: ${scanStatus.error}`
    : translate('activity.title')

  const lastScanType = (() => {
    switch (scanStatus.scanType) {
      case 'full':
        return translate('activity.fullScan')
      case 'quick':
        return translate('activity.quickScan')
      case 'full-selective':
      case 'quick-selective':
        return translate('activity.selectiveScan')
      default:
        return ''
    }
  })()

  return (
    <div className={classes.wrapper}>
      <Tooltip title={tooltipTitle}>
        <IconButton className={classes.button} onClick={handleMenuOpen}>
          {serverDown ? (
            <BiError data-testid="activity-error-icon" size={'20'} />
          ) : hasWarning ? (
            <BiMessageError data-testid="activity-warning-icon" size={'20'} />
          ) : (
            <FiActivity data-testid="activity-ok-icon" size={'20'} />
          )}
        </IconButton>
      </Tooltip>
      {scanStatus.scanning && (
        <CircularProgress size={24} className={classes.progress} />
      )}
      <Popover
        id="panel-activity"
        anchorEl={anchorEl}
        anchorOrigin={{
          vertical: 'bottom',
          horizontal: 'right',
        }}
        transformOrigin={{
          vertical: 'top',
          horizontal: 'right',
        }}
        open={open}
        onClose={handleMenuClose}
      >
        <Card className={classes.card}>
          <CardContent className={classes.cardContent}>
            <Box display="flex" className={classes.counterStatus}>
              <Box component="span" flex={2}>
                {translate('activity.serverUptime')}:
              </Box>
              <Box
                component="span"
                flex={1}
                className={!up ? classes.error : null}
              >
                {up ? <Uptime /> : translate('activity.serverDown')}
              </Box>
            </Box>
          </CardContent>
          <Divider />
          <CardContent className={classes.cardContent}>
            <Box display="flex" className={classes.counterStatus}>
              <Box component="span" flex={2}>
                {translate('activity.totalScanned')}:
              </Box>
              <Box component="span" flex={1}>
                {scanStatus.folderCount || '-'}
              </Box>
            </Box>

            <Box display="flex" className={classes.counterStatus} mt={2}>
              <Box component="span" flex={2}>
                {translate('activity.scanType')}:
              </Box>
              <Box component="span" flex={1}>
                {lastScanType}
              </Box>
            </Box>

            <Box display="flex" className={classes.counterStatus} mt={2}>
              <Box component="span" flex={2}>
                {translate('activity.elapsedTime')}:
              </Box>
              <Box component="span" flex={1}>
                {formatShortDuration(elapsed)}
              </Box>
            </Box>

            {scanStatus.error && (
              <Box
                display="flex"
                flexDirection="column"
                mt={2}
                className={classes.error}
              >
                <Typography variant="subtitle2">
                  {translate('activity.status')}:
                </Typography>
                <Typography variant="body2">{scanStatus.error}</Typography>
              </Box>
            )}
          </CardContent>
          {storage.length > 0 && (
            <>
              <Divider />
              <CardContent className={classes.cardContent}>
                {storage.map((lib, i) => {
                  const percent = usedPercent(lib)
                  return (
                    <Box
                      key={lib.id}
                      mt={i > 0 ? 2 : 0}
                      className={classes.counterStatus}
                    >
                      <Typography variant="subtitle2">
                        {storage.length > 1
                          ? lib.name
                          : translate('activity.storage')}
                      </Typography>
                      <LinearProgress
                        variant="determinate"
                        value={percent}
                        aria-label={lib.name}
                        classes={{
                          root: classes.storageBar,
                          bar:
                            percent >= STORAGE_FULL_PERCENT
                              ? classes.storageBarFull
                              : classes.storageBarFill,
                        }}
                      />
                      <Typography variant="caption" color="textSecondary">
                        {translate('activity.storageUsage', {
                          percent,
                          free: formatBytes(lib.free, 1),
                        })}
                      </Typography>
                    </Box>
                  )
                })}
              </CardContent>
            </>
          )}
          {djStatus && (
            <>
              <Divider />
              <CardContent className={classes.cardContent}>
                <Box className={classes.counterStatus}>
                  <Typography variant="subtitle2">
                    {translate('activity.djAnalysis')}
                  </Typography>
                  <LinearProgress
                    variant="determinate"
                    value={
                      djStatus.totalSongs > 0
                        ? Math.round(
                            (djStatus.analysedSongs / djStatus.totalSongs) *
                              100,
                          )
                        : 100
                    }
                    aria-label={translate('activity.djAnalysis')}
                    classes={{
                      root: classes.storageBar,
                      bar: classes.storageBarFill,
                    }}
                  />
                  <Typography variant="caption" color="textSecondary">
                    {djStatus.pendingSongs > 0
                      ? translate('activity.djAnalysisPending', {
                          analysed: djStatus.analysedSongs,
                          total: djStatus.totalSongs,
                          pending: djStatus.pendingSongs,
                        })
                      : translate('activity.djAnalysisCoverage', {
                          analysed: djStatus.analysedSongs,
                          total: djStatus.totalSongs,
                        })}
                  </Typography>
                  {(() => {
                    const worker = djStatus.worker
                    if (!worker) return null
                    const updatedTs = worker.updatedAt
                      ? Date.parse(worker.updatedAt)
                      : NaN
                    const isFresh =
                      !Number.isNaN(updatedTs) &&
                      nowMs - updatedTs < WORKER_STALE_MS
                    const activeRun =
                      (worker.state === 'running' ||
                        worker.state === 'uploading') &&
                      isFresh
                    const nextRunText = worker.nextRunAt
                      ? formatNextRun(worker.nextRunAt, nowMs)
                      : null

                    return (
                      <>
                        {activeRun && (
                          <>
                            <Typography
                              variant="caption"
                              color="primary"
                              className={classes.djMeta}
                              data-testid="dj-worker-active"
                            >
                              {worker.state === 'uploading'
                                ? `Uploading ${worker.current || 0} of ${worker.total || 0}...`
                                : `Analysing ${worker.current || 0} of ${worker.total || 0}`}
                            </Typography>
                            {worker.currentTrack && (
                              <Typography
                                variant="caption"
                                color="textSecondary"
                                className={classes.djTrack}
                                title={worker.currentTrack}
                              >
                                {worker.currentTrack}
                              </Typography>
                            )}
                          </>
                        )}
                        {worker.state === 'paused_game' && (
                          <Typography
                            variant="caption"
                            className={classes.djWarning}
                            data-testid="dj-worker-paused"
                          >
                            {`Skipped${worker.updatedAt ? ` at ${formatClockTime(worker.updatedAt)}` : ''} — game using GPU${worker.game ? ` (${worker.game})` : ''}`}
                          </Typography>
                        )}
                        {worker.state === 'error' && worker.lastResult && (
                          <Typography
                            variant="caption"
                            className={clsx(classes.djMeta, classes.error)}
                          >
                            {worker.lastResult}
                          </Typography>
                        )}
                        {!activeRun &&
                          worker.state !== 'paused_game' &&
                          worker.state !== 'error' &&
                          worker.lastResult && (
                            <Typography
                              variant="caption"
                              color="textSecondary"
                              className={classes.djMeta}
                            >
                              {`Last run: ${worker.lastResult}`}
                            </Typography>
                          )}
                        {nextRunText && (
                          <Typography
                            variant="caption"
                            color="textSecondary"
                            className={classes.djMeta}
                            data-testid="dj-next-run"
                          >
                            {nextRunText}
                          </Typography>
                        )}
                      </>
                    )
                  })()}
                </Box>
              </CardContent>
            </>
          )}
          <Divider />
          <CardActions>
            <Tooltip title={translate('activity.quickScan')}>
              <IconButton
                onClick={triggerScan(false)}
                disabled={scanStatus.scanning}
              >
                <VscSync />
              </IconButton>
            </Tooltip>
            <Tooltip title={translate('activity.fullScan')}>
              <IconButton
                onClick={triggerScan(true)}
                disabled={scanStatus.scanning}
              >
                <GiMagnifyingGlass />
              </IconButton>
            </Tooltip>
          </CardActions>
        </Card>
      </Popover>
    </div>
  )
}

export default ActivityPanel
