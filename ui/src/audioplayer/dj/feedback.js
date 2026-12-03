import { httpClient } from '../../dataProvider'
import { REST_URL } from '../../consts'

// What a rating is about: the DJ's choice of the next song, or how the mix into it sounded.
export const FEEDBACK_TARGETS = ['song', 'transition']

export const FEEDBACK_LABELS = {
  song: 'Song choice',
  transition: 'Transition',
}

// Quick tags offered under the comment box, per target and thumb. The listener can pick any number.
export const FEEDBACK_TAGS = {
  song: {
    up: ['great pick', 'right vibe', 'good energy lift', 'nice surprise'],
    down: [
      'wrong vibe',
      'killed energy',
      'too similar',
      'too slow',
      'too fast',
      "don't like song",
    ],
  },
  transition: {
    up: ['seamless', 'great vocals', 'nice build', 'good timing'],
    down: [
      'clashed',
      'weird timing',
      'too abrupt',
      'too long',
      'vocals overlapped',
      'off beat',
    ],
  },
}

export const tagsFor = (target, rating) =>
  FEEDBACK_TAGS[target]?.[rating > 0 ? 'up' : 'down'] || []

export const feedbackKey = (fromId, toId, target) =>
  `${fromId}>${toId}:${target}`

// Stores a new rating (POST /api/dj/feedback). Resolves to the stored rating, or null on failure.
export const postFeedback = async (payload) => {
  try {
    const { json } = await httpClient(`${REST_URL}/dj/feedback`, {
      method: 'POST',
      body: JSON.stringify(payload),
    })
    return json
  } catch {
    return null
  }
}

// Changes a stored rating's thumb, comment and tags. Resolves to the stored rating, or null on failure.
export const putFeedback = async (id, { rating, comment = '', tags = [] }) => {
  try {
    const { json } = await httpClient(
      `${REST_URL}/dj/feedback/${encodeURIComponent(id)}`,
      {
        method: 'PUT',
        body: JSON.stringify({ rating, comment, tags }),
      },
    )
    return json
  } catch {
    return null
  }
}

// The pair of songs the listener would be rating now, or null: while a mix is under way, the mix from the
// playing song into the next; otherwise the mix that brought the playing song in, from `prevItem` (the queue
// item before it). All three items are the player's queue items.
export const pairToRate = ({ current, nextItem, prevItem, isMixing }) => {
  if (!current?.trackId || current.isRadio) return null
  if (isMixing) {
    if (!nextItem?.trackId || nextItem.isRadio) return null
    return { fromId: current.trackId, toId: nextItem.trackId, during: 'mix' }
  }
  if (!prevItem?.trackId || prevItem.isRadio) return null
  return { fromId: prevItem.trackId, toId: current.trackId, during: 'after' }
}
