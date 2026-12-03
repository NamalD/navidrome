export const SET_NOTIFICATIONS_STATE = 'SET_NOTIFICATIONS_STATE'
export const SET_TOGGLEABLE_FIELDS = 'SET_TOGGLEABLE_FIELDS'
export const SET_OMITTED_FIELDS = 'SET_OMITTED_FIELDS'
export const SET_SIDEBAR_PLAYLISTS_FAVOURITES =
  'SET_SIDEBAR_PLAYLISTS_FAVOURITES'

export const SET_ENDLESS_PLAY = 'SET_ENDLESS_PLAY'
export const SET_GAPLESS_PLAYBACK = 'SET_GAPLESS_PLAYBACK'
export const SET_DJ_MODE = 'SET_DJ_MODE'
export const SET_DEBUG_MODE = 'SET_DEBUG_MODE'

export const setNotificationsState = (enabled) => ({
  type: SET_NOTIFICATIONS_STATE,
  data: enabled,
})

export const setToggleableFields = (obj) => ({
  type: SET_TOGGLEABLE_FIELDS,
  data: obj,
})

export const setOmittedFields = (obj) => ({
  type: SET_OMITTED_FIELDS,
  data: obj,
})

export const setSidebarPlaylistsOnlyFavourites = (enabled) => ({
  type: SET_SIDEBAR_PLAYLISTS_FAVOURITES,
  data: enabled,
})

export const setEndlessPlay = (enabled) => ({
  type: SET_ENDLESS_PLAY,
  data: enabled,
})

export const setGaplessPlayback = (enabled) => ({
  type: SET_GAPLESS_PLAYBACK,
  data: enabled,
})

export const setDjMode = (enabled) => ({
  type: SET_DJ_MODE,
  data: enabled,
})

export const setDebugMode = (enabled) => ({
  type: SET_DEBUG_MODE,
  data: enabled,
})
