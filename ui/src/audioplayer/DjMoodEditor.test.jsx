import React from 'react'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { ThemeProvider, createTheme } from '@material-ui/core/styles'
import { afterEach, describe, expect, it, vi } from 'vitest'
import DjMoodEditor from './DjMoodEditor'
import {
  getActiveMoodTags,
  getEffectiveMood,
  toggleMoodKey,
} from './djMoodUtils'

const theme = createTheme({ palette: { type: 'dark' } })

describe('djMoodUtils', () => {
  it('prefers mood_override over automatic mood tags and sorts active tags by score', () => {
    const auto = {
      sad: 0.82,
      happy: 0.1,
      relaxed: 0.65,
      aggressive: 0.05,
      party: 0.1,
      danceable: 0.3,
    }
    const eff = getEffectiveMood({ mood: auto })
    expect(eff.isOverride).toBe(false)
    expect(getActiveMoodTags(eff.mood).map((t) => t.label)).toEqual([
      'Melancholy',
      'Chill',
    ])

    const override = { ...auto, sad: 0, happy: 1 }
    const eff2 = getEffectiveMood({ mood: auto, mood_override: override })
    expect(eff2.isOverride).toBe(true)
    expect(getActiveMoodTags(eff2.mood).map((t) => t.label)).toEqual([
      'Upbeat',
      'Chill',
    ])
  })

  it('toggles individual mood keys cleanly', () => {
    const m = {
      sad: 0.8,
      happy: 0.1,
      relaxed: 0.6,
      aggressive: 0,
      party: 0,
      danceable: 0.2,
    }
    expect(toggleMoodKey(m, 'sad').sad).toBe(0)
    expect(toggleMoodKey(m, 'happy').happy).toBe(1)
  })
})

describe('<DjMoodEditor />', () => {
  afterEach(cleanup)

  it('displays mood pill, toggles a tag, and resets custom overrides', async () => {
    const onUpdateMood = vi.fn().mockResolvedValue({})
    const moodInfo = {
      mood: {
        sad: 0.85,
        happy: 0.1,
        relaxed: 0.6,
        aggressive: 0.05,
        party: 0.1,
        danceable: 0.3,
      },
      autoMood: {
        sad: 0.85,
        happy: 0.1,
        relaxed: 0.6,
        aggressive: 0.05,
        party: 0.1,
        danceable: 0.3,
      },
      isOverride: true,
    }

    render(
      <ThemeProvider theme={theme}>
        <DjMoodEditor
          trackId="song-1"
          moodInfo={moodInfo}
          onUpdateMood={onUpdateMood}
        />
      </ThemeProvider>,
    )

    const pill = screen.getByTestId('dj-mood-pill-song-1')
    expect(pill).toHaveTextContent('Melancholy · Chill')

    fireEvent.click(pill)
    fireEvent.click(screen.getByTestId('dj-mood-chip-happy'))
    await waitFor(() =>
      expect(onUpdateMood).toHaveBeenCalledWith(
        'song-1',
        expect.objectContaining({ happy: 1, sad: 0.85 }),
      ),
    )

    await waitFor(() =>
      expect(screen.getByTestId('dj-mood-reset')).not.toBeDisabled(),
    )
    fireEvent.click(screen.getByTestId('dj-mood-reset'))
    await waitFor(() =>
      expect(onUpdateMood).toHaveBeenCalledWith('song-1', { reset: true }),
    )
  })
})
