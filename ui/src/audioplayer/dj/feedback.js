import { httpClient } from '../../dataProvider'
import {
  clientUniqueId,
  clientUniqueIdHeader,
} from '../../dataProvider/httpClient'
import { REST_URL } from '../../consts'
import { baseUrl } from '../../utils'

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

// Downloads all the user's ratings as dj-feedback.jsonl (GET /api/dj/feedback, one rating per line). The
// request carries the login token the way the player's other requests do, so a plain link wouldn't work.
// Resolves to true when the file was handed to the browser.
export const downloadFeedback = async () => {
  try {
    const headers = new Headers()
    headers.set(clientUniqueIdHeader, clientUniqueId)
    const token = localStorage.getItem('token')
    if (token) headers.set('X-ND-Authorization', `Bearer ${token}`)
    const res = await fetch(baseUrl(`${REST_URL}/dj/feedback`), { headers })
    if (!res.ok) return false
    const url = URL.createObjectURL(await res.blob())
    const a = document.createElement('a')
    a.href = url
    a.download = 'dj-feedback.jsonl'
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    return true
  } catch {
    return false
  }
}
