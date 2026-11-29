import React from 'react'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { ThemeProvider, createTheme } from '@material-ui/core/styles'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import config from '../config'
import DeployStatusPanel from './DeployStatusPanel'

const theme = createTheme({ palette: { type: 'dark' } })

describe('<DeployStatusPanel />', () => {
  const originalVersion = config.version

  beforeEach(() => {
    vi.restoreAllMocks()
    config.version = '0.64.2 (1111111)'
  })

  afterEach(() => {
    cleanup()
    config.version = originalVersion
  })

  it('shows live progress pill and queued updates when a deployment is running', async () => {
    vi.spyOn(global, 'fetch')
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          workflow_runs: [
            {
              id: 20,
              status: 'queued',
              head_sha: '3333333',
              display_title: 'feat(ui): queued polish',
            },
            {
              id: 19,
              status: 'in_progress',
              head_sha: '2222222',
              display_title: 'feat(ui): new stage mode',
            },
          ],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          jobs: [
            {
              name: 'build',
              status: 'in_progress',
              steps: [
                { name: 'Run docker/build-push-action', status: 'in_progress' },
              ],
            },
          ],
        }),
      })

    render(
      <ThemeProvider theme={theme}>
        <DeployStatusPanel />
      </ThemeProvider>,
    )

    const trigger = await screen.findByText('Updating · 78%')
    fireEvent.click(trigger)

    expect(await screen.findByTestId('deploy-active-box')).toHaveTextContent(
      'Building update',
    )
    expect(screen.getByTestId('deploy-queued-list')).toHaveTextContent(
      'Waiting in queue (1)',
    )
  })

  it('prompts to refresh when a newer successful deployment is live', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        workflow_runs: [
          {
            id: 25,
            status: 'completed',
            conclusion: 'success',
            head_sha: '9999999',
            display_title: 'fix(ui): smooth playback',
            updated_at: new Date().toISOString(),
          },
        ],
      }),
    })

    render(
      <ThemeProvider theme={theme}>
        <DeployStatusPanel />
      </ThemeProvider>,
    )

    const pill = await screen.findByText('Update live')
    fireEvent.click(pill)

    await waitFor(() =>
      expect(screen.getByTestId('deploy-update-ready')).toBeInTheDocument(),
    )
  })
})
