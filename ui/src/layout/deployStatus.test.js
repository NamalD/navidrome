import { describe, expect, it } from 'vitest'
import {
  computeDeployProgress,
  humanizeCommitTitle,
  parseVersionSha,
  summarizeDeployState,
} from './deployStatus'

describe('deployStatus', () => {
  it('extracts the running commit SHA from Navidrome version strings', () => {
    expect(parseVersionSha('0.64.2 (4f008182)')).toBe('4f008182')
    expect(parseVersionSha('v0.64.2-SNAPSHOT (abc1234)')).toBe('abc1234')
    expect(parseVersionSha('dev')).toBeNull()
  })

  it('strips conventional commit prefixes for readable titles', () => {
    expect(humanizeCommitTitle('feat(ui): add stage mode')).toBe(
      'Add stage mode',
    )
    expect(humanizeCommitTitle('fix: prevent crash')).toBe('Prevent crash')
  })

  it('computes progress and friendly stage names from active job steps', () => {
    const run = { id: 1, status: 'in_progress' }
    expect(
      computeDeployProgress(run, [
        {
          name: 'build',
          status: 'in_progress',
          steps: [
            { name: 'Check the web UI', status: 'in_progress' },
            { name: 'Test the Go code', status: 'pending' },
          ],
        },
      ]),
    ).toEqual({ percent: 25, stage: 'Checking web player' })

    expect(
      computeDeployProgress(run, [
        { name: 'build', status: 'completed', steps: [] },
        { name: 'deploy', status: 'in_progress', steps: [] },
      ]),
    ).toEqual({ percent: 92, stage: 'Deploying to server' })
  })

  it('detects queued updates and flags when a newer deployment is live', () => {
    const runs = [
      {
        id: 3,
        status: 'queued',
        head_sha: 'ccccccc3',
        display_title: 'feat(ui): third',
      },
      {
        id: 2,
        status: 'in_progress',
        head_sha: 'bbbbbbb2',
        display_title: 'feat(ui): second',
      },
      {
        id: 1,
        status: 'completed',
        conclusion: 'success',
        head_sha: 'aaaaaaa1',
        display_title: 'feat(ui): first',
      },
    ]

    const state = summarizeDeployState(runs, [], '0.64.2 (0000000)')
    expect(state.activeRun.id).toBe(2)
    expect(state.waitingRuns).toHaveLength(1)
    expect(state.waitingRuns[0].id).toBe(3)
    expect(state.updateAvailable).toBe(true)

    const upToDate = summarizeDeployState(runs, [], '0.64.2 (aaaaaaa1)')
    expect(upToDate.updateAvailable).toBe(false)
  })
})
