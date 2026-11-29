export const DEPLOY_REPO = 'NamalD/navidrome'
export const DEPLOY_WORKFLOW = 'fork-deploy.yml'
export const DEPLOY_BRANCH = 'main'

export const DEPLOY_RUNS_URL = `https://api.github.com/repos/${DEPLOY_REPO}/actions/workflows/${DEPLOY_WORKFLOW}/runs?branch=${DEPLOY_BRANCH}&per_page=8`
export const deployJobsUrl = (runId) =>
  `https://api.github.com/repos/${DEPLOY_REPO}/actions/runs/${runId}/jobs`

const STEP_STAGE_MAP = [
  { match: /check the web ui/i, label: 'Checking web player', weight: 25 },
  { match: /test the go code/i, label: 'Running server checks', weight: 45 },
  {
    match: /test (the download|nowplaylist|djanalysis)/i,
    label: 'Running companion checks',
    weight: 58,
  },
  { match: /docker\/build-push/i, label: 'Building update', weight: 78 },
  {
    match: /deploy to the (vps|server)/i,
    label: 'Deploying to server',
    weight: 92,
  },
]

/**
 * Extracts the commit SHA embedded in Navidrome's version string, e.g. "0.64.2 (4f008182)".
 */
export const parseVersionSha = (version) => {
  if (!version || typeof version !== 'string') return null
  const match = version.match(/\(([0-9a-f]{7,40})\)/i)
  return match ? match[1].toLowerCase() : null
}

/**
 * Strips conventional-commit prefixes ("feat(ui): ") so titles read cleanly for users.
 */
export const humanizeCommitTitle = (title) => {
  if (!title || typeof title !== 'string') return 'Update'
  const cleaned = title.replace(/^[a-z]+(\([^)]+\))?:\s*/i, '').trim()
  if (!cleaned) return 'Update'
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1)
}

export const shaMatches = (a, b) => {
  if (!a || !b) return false
  const la = a.toLowerCase()
  const lb = b.toLowerCase()
  return la.startsWith(lb) || lb.startsWith(la)
}

/**
 * Computes a friendly progress percentage and stage label from GitHub workflow jobs.
 */
export const computeDeployProgress = (run, jobs = []) => {
  if (!run) return { percent: 0, stage: '' }
  if (run.status === 'queued' || run.status === 'waiting') {
    return { percent: 6, stage: 'Waiting in queue' }
  }
  if (run.status === 'completed') {
    return {
      percent: 100,
      stage: run.conclusion === 'success' ? 'Live' : 'Failed',
    }
  }

  const allSteps = jobs.flatMap((job) =>
    (job.steps || []).map((step) => ({
      ...step,
      jobName: job.name,
    })),
  )

  const deployJob = jobs.find((j) => /deploy/i.test(j.name || ''))
  if (deployJob?.status === 'in_progress') {
    return { percent: 92, stage: 'Deploying to server' }
  }

  const runningStep = allSteps.find((s) => s.status === 'in_progress')
  if (runningStep) {
    const matched = STEP_STAGE_MAP.find((entry) =>
      entry.match.test(runningStep.name || ''),
    )
    if (matched) {
      return { percent: matched.weight, stage: matched.label }
    }
  }

  // Estimate from completed steps if no specific named stage matched yet.
  const total = allSteps.length
  const completed = allSteps.filter((s) => s.status === 'completed').length
  if (total > 0) {
    const ratio = completed / total
    const percent = Math.min(88, Math.max(12, Math.round(12 + ratio * 76)))
    return { percent, stage: 'Building update' }
  }

  return { percent: 15, stage: 'Starting build' }
}

/**
 * Summarizes raw GitHub Actions runs + active run jobs into UI-ready deployment state.
 */
export const summarizeDeployState = (
  runs = [],
  activeJobs = [],
  runningVersion = '',
) => {
  const runningSha = parseVersionSha(runningVersion)
  const validRuns = Array.isArray(runs) ? runs : []

  const inProgressRuns = validRuns.filter(
    (r) => r.status === 'in_progress' || r.status === 'requested',
  )
  const queuedRuns = validRuns.filter(
    (r) =>
      r.status === 'queued' || r.status === 'waiting' || r.status === 'pending',
  )
  const activeRun = inProgressRuns[0] || queuedRuns[0] || null
  const waitingRuns = activeRun
    ? [...inProgressRuns, ...queuedRuns].filter((r) => r.id !== activeRun.id)
    : []

  const latestCompleted =
    validRuns.find(
      (r) =>
        r.status === 'completed' &&
        (r.conclusion === 'success' || r.conclusion === 'failure'),
    ) || null

  const latestSuccess =
    validRuns.find(
      (r) => r.status === 'completed' && r.conclusion === 'success',
    ) || null

  const updateAvailable = Boolean(
    runningSha &&
    latestSuccess?.head_sha &&
    !shaMatches(latestSuccess.head_sha, runningSha),
  )

  const progress = activeRun
    ? computeDeployProgress(activeRun, activeJobs)
    : { percent: 100, stage: 'Up to date' }

  return {
    runningSha,
    activeRun,
    waitingRuns,
    latestCompleted,
    latestSuccess,
    updateAvailable,
    progress,
    recentRuns: validRuns.slice(0, 5),
  }
}

export const formatRelativeTime = (isoDate, nowMs = Date.now()) => {
  if (!isoDate) return ''
  const then = Date.parse(isoDate)
  if (!Number.isFinite(then)) return ''
  const diffSec = Math.max(0, Math.floor((nowMs - then) / 1000))
  if (diffSec < 60) return `${diffSec}s ago`
  const mins = Math.floor(diffSec / 60)
  if (mins < 60) return `${mins}m ago`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.floor(hours / 24)}d ago`
}
