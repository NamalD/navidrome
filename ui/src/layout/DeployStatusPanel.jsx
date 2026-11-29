import React, { useCallback, useEffect, useState } from 'react'
import {
  Button,
  Card,
  CardContent,
  CircularProgress,
  Divider,
  IconButton,
  LinearProgress,
  Popover,
  Tooltip,
  Typography,
  makeStyles,
} from '@material-ui/core'
import { alpha } from '@material-ui/core/styles'
import clsx from 'clsx'
import {
  RiCheckboxCircleLine,
  RiCloseCircleLine,
  RiRefreshLine,
  RiRocketLine,
  RiTimeLine,
} from 'react-icons/ri'
import config from '../config'
import { useInterval } from '../common'
import {
  DEPLOY_RUNS_URL,
  deployJobsUrl,
  formatRelativeTime,
  humanizeCommitTitle,
  summarizeDeployState,
} from './deployStatus'

const IDLE_POLL_MS = 180000
const ACTIVE_POLL_MS = 20000

const useStyles = makeStyles(
  (theme) => {
    const isDark = theme.palette.type === 'dark'
    return {
      triggerPill: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        height: 30,
        padding: '0 10px',
        marginRight: 4,
        borderRadius: 999,
        border: `1px solid ${alpha(theme.palette.primary.main, 0.35)}`,
        backgroundColor: alpha(
          theme.palette.primary.main,
          isDark ? 0.18 : 0.12,
        ),
        color: theme.palette.text.primary,
        fontSize: '0.72rem',
        fontWeight: 600,
        fontVariantNumeric: 'tabular-nums',
        cursor: 'pointer',
        transition: 'background-color 160ms ease, border-color 160ms ease',
        '&:hover': {
          backgroundColor: alpha(
            theme.palette.primary.main,
            isDark ? 0.28 : 0.2,
          ),
        },
      },
      triggerReady: {
        borderColor: alpha(theme.palette.success.main, 0.45),
        backgroundColor: alpha(
          theme.palette.success.main,
          isDark ? 0.18 : 0.14,
        ),
      },
      triggerFailed: {
        borderColor: alpha(theme.palette.error.main, 0.45),
        backgroundColor: alpha(theme.palette.error.main, isDark ? 0.18 : 0.14),
      },
      iconBtn: {
        color: 'inherit',
      },
      card: {
        width: 340,
        maxWidth: 'calc(100vw - 24px)',
      },
      cardContent: {
        padding: `${theme.spacing(2)}px !important`,
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
      },
      headerRow: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
      },
      headerTitle: {
        fontSize: '0.92rem',
        fontWeight: 700,
      },
      activeBox: {
        padding: 12,
        borderRadius: 10,
        backgroundColor: alpha(
          theme.palette.primary.main,
          isDark ? 0.12 : 0.08,
        ),
        border: `1px solid ${alpha(theme.palette.primary.main, 0.22)}`,
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
      },
      activeTitle: {
        fontSize: '0.84rem',
        fontWeight: 600,
        lineHeight: 1.3,
      },
      stageRow: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        fontSize: '0.74rem',
        color: theme.palette.text.secondary,
        fontVariantNumeric: 'tabular-nums',
      },
      progressBar: {
        height: 6,
        borderRadius: 999,
      },
      updateBanner: {
        padding: 12,
        borderRadius: 10,
        backgroundColor: alpha(theme.palette.success.main, isDark ? 0.14 : 0.1),
        border: `1px solid ${alpha(theme.palette.success.main, 0.3)}`,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 10,
      },
      queuedList: {
        display: 'flex',
        flexDirection: 'column',
        gap: 4,
      },
      sectionLabel: {
        fontSize: '0.68rem',
        fontWeight: 700,
        letterSpacing: '0.06em',
        textTransform: 'uppercase',
        color: theme.palette.text.secondary,
      },
      recentRow: {
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        fontSize: '0.78rem',
        padding: '3px 0',
      },
      recentTitle: {
        flex: 1,
        minWidth: 0,
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
      },
      recentTime: {
        fontSize: '0.7rem',
        color: theme.palette.text.secondary,
        fontVariantNumeric: 'tabular-nums',
        flexShrink: 0,
      },
      successIcon: { color: theme.palette.success.main, flexShrink: 0 },
      errorIcon: { color: theme.palette.error.main, flexShrink: 0 },
      mutedIcon: { color: theme.palette.text.secondary, flexShrink: 0 },
    }
  },
  { name: 'NDDeployStatusPanel' },
)

const DeployStatusPanel = () => {
  const classes = useStyles()
  const [anchorEl, setAnchorEl] = useState(null)
  const [runs, setRuns] = useState([])
  const [activeJobs, setActiveJobs] = useState([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(false)
  const open = Boolean(anchorEl)

  const state = summarizeDeployState(runs, activeJobs, config.version)
  const hasActiveDeploy = Boolean(state.activeRun)

  const fetchStatus = useCallback(async () => {
    setLoading(true)
    try {
      const resp = await fetch(DEPLOY_RUNS_URL, {
        headers: { Accept: 'application/vnd.github+json' },
      })
      if (!resp.ok) {
        setError(true)
        return
      }
      const data = await resp.json()
      const nextRuns = Array.isArray(data?.workflow_runs)
        ? data.workflow_runs
        : []
      setRuns(nextRuns)
      setError(false)

      const inProgress = nextRuns.find(
        (r) => r.status === 'in_progress' || r.status === 'requested',
      )
      if (inProgress?.id) {
        const jobsResp = await fetch(deployJobsUrl(inProgress.id), {
          headers: { Accept: 'application/vnd.github+json' },
        })
        if (jobsResp.ok) {
          const jobsData = await jobsResp.json()
          setActiveJobs(Array.isArray(jobsData?.jobs) ? jobsData.jobs : [])
        }
      } else {
        setActiveJobs([])
      }
    } catch {
      setError(true)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchStatus()
  }, [fetchStatus])

  useEffect(() => {
    if (open) fetchStatus()
  }, [open, fetchStatus])

  useInterval(
    fetchStatus,
    open || hasActiveDeploy ? ACTIVE_POLL_MS : IDLE_POLL_MS,
  )

  const latestFailed =
    !hasActiveDeploy && state.latestCompleted?.conclusion === 'failure'

  const renderTrigger = () => {
    if (hasActiveDeploy) {
      const label =
        state.activeRun.status === 'queued'
          ? 'Update queued'
          : `Updating · ${state.progress.percent}%`
      return (
        <Tooltip title={`${state.progress.stage} — click for details`}>
          <button
            type="button"
            className={classes.triggerPill}
            onClick={(e) => setAnchorEl(e.currentTarget)}
            data-testid="deploy-status-button"
          >
            <CircularProgress size={12} color="inherit" thickness={5} />
            <span>{label}</span>
          </button>
        </Tooltip>
      )
    }

    if (state.updateAvailable) {
      return (
        <Tooltip title="A newer update is live — click to refresh">
          <button
            type="button"
            className={clsx(classes.triggerPill, classes.triggerReady)}
            onClick={(e) => setAnchorEl(e.currentTarget)}
            data-testid="deploy-status-button"
          >
            <RiRefreshLine size={14} />
            <span>Update live</span>
          </button>
        </Tooltip>
      )
    }

    if (latestFailed) {
      return (
        <Tooltip title="Latest update failed — click for details">
          <button
            type="button"
            className={clsx(classes.triggerPill, classes.triggerFailed)}
            onClick={(e) => setAnchorEl(e.currentTarget)}
            data-testid="deploy-status-button"
          >
            <RiCloseCircleLine size={14} />
            <span>Update failed</span>
          </button>
        </Tooltip>
      )
    }

    return (
      <Tooltip title="Deployment status">
        <IconButton
          className={classes.iconBtn}
          onClick={(e) => setAnchorEl(e.currentTarget)}
          aria-label="Deployment status"
          data-testid="deploy-status-button"
        >
          <RiRocketLine size={19} />
        </IconButton>
      </Tooltip>
    )
  }

  return (
    <>
      {renderTrigger()}
      <Popover
        open={open}
        anchorEl={anchorEl}
        onClose={() => setAnchorEl(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
      >
        <Card className={classes.card} data-testid="deploy-status-popover">
          <CardContent className={classes.cardContent}>
            <div className={classes.headerRow}>
              <Typography className={classes.headerTitle}>Updates</Typography>
              <Tooltip title="Check now">
                <span>
                  <IconButton
                    size="small"
                    onClick={fetchStatus}
                    disabled={loading}
                    aria-label="Check deployment status"
                  >
                    <RiRefreshLine size={16} />
                  </IconButton>
                </span>
              </Tooltip>
            </div>

            {state.updateAvailable && (
              <div
                className={classes.updateBanner}
                data-testid="deploy-update-ready"
              >
                <Typography variant="body2">New update is live!</Typography>
                <Button
                  size="small"
                  variant="contained"
                  color="primary"
                  onClick={() => window.location.reload()}
                >
                  Refresh
                </Button>
              </div>
            )}

            {state.activeRun ? (
              <div
                className={classes.activeBox}
                data-testid="deploy-active-box"
              >
                <span className={classes.sectionLabel}>
                  {state.activeRun.status === 'queued'
                    ? 'Queued'
                    : 'In progress'}
                </span>
                <span className={classes.activeTitle}>
                  {humanizeCommitTitle(state.activeRun.display_title)}
                </span>
                <LinearProgress
                  variant="determinate"
                  value={state.progress.percent}
                  className={classes.progressBar}
                />
                <div className={classes.stageRow}>
                  <span>{state.progress.stage}</span>
                  <span>{state.progress.percent}%</span>
                </div>
              </div>
            ) : !state.updateAvailable && !error ? (
              <Typography variant="body2" color="textSecondary">
                Everything is up to date.
              </Typography>
            ) : null}

            {state.waitingRuns.length > 0 && (
              <div
                className={classes.queuedList}
                data-testid="deploy-queued-list"
              >
                <span className={classes.sectionLabel}>
                  Waiting in queue ({state.waitingRuns.length})
                </span>
                {state.waitingRuns.map((run) => (
                  <div key={run.id} className={classes.recentRow}>
                    <RiTimeLine size={15} className={classes.mutedIcon} />
                    <span className={classes.recentTitle}>
                      {humanizeCommitTitle(run.display_title)}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {error && (
              <Typography variant="body2" color="textSecondary">
                Unable to check update status right now.
              </Typography>
            )}

            {state.recentRuns.length > 0 && (
              <>
                <Divider />
                <div>
                  <span className={classes.sectionLabel}>Recent updates</span>
                  {state.recentRuns.map((run) => {
                    const isDone = run.status === 'completed'
                    const ok = run.conclusion === 'success'
                    const fail = run.conclusion === 'failure'
                    return (
                      <div key={run.id} className={classes.recentRow}>
                        {isDone ? (
                          ok ? (
                            <RiCheckboxCircleLine
                              size={15}
                              className={classes.successIcon}
                            />
                          ) : fail ? (
                            <RiCloseCircleLine
                              size={15}
                              className={classes.errorIcon}
                            />
                          ) : (
                            <RiTimeLine
                              size={15}
                              className={classes.mutedIcon}
                            />
                          )
                        ) : (
                          <CircularProgress size={13} thickness={5} />
                        )}
                        <span
                          className={classes.recentTitle}
                          title={humanizeCommitTitle(run.display_title)}
                        >
                          {humanizeCommitTitle(run.display_title)}
                        </span>
                        <span className={classes.recentTime}>
                          {formatRelativeTime(run.updated_at || run.created_at)}
                        </span>
                      </div>
                    )
                  })}
                </div>
              </>
            )}
          </CardContent>
        </Card>
      </Popover>
    </>
  )
}

export default DeployStatusPanel
