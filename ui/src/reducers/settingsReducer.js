import {
  SET_DEBUG_MODE,
  SET_DJ_MODE,
  SET_ENDLESS_PLAY,
  SET_GAPLESS_PLAYBACK,
  SET_NOTIFICATIONS_STATE,
  SET_OMITTED_FIELDS,
  SET_SIDEBAR_PLAYLISTS_FAVOURITES,
  SET_TOGGLEABLE_FIELDS,
} from '../actions'

const initialState = {
  notifications: false,
  toggleableFields: {},
  omittedFields: {},
  sidebarPlaylistsOnlyFavourites: false,
  endlessPlay: false,
  // Settings saved before this existed lack the key; read it as `!== false` so it defaults to on.
  gaplessPlayback: true,
  // Songs mix into each other, beatmatched, with the mixer choosing what comes next (audioplayer/dj).
  djMode: false,
  // Shows how the app reached its decisions, such as why the DJ picked each song (audioplayer/DjExplanation).
  debugMode: false,
}

export const settingsReducer = (previousState = initialState, payload) => {
  const { type, data } = payload
  switch (type) {
    case SET_NOTIFICATIONS_STATE:
      return {
        ...previousState,
        notifications: data,
      }
    case SET_TOGGLEABLE_FIELDS:
      return {
        ...previousState,
        toggleableFields: {
          ...previousState.toggleableFields,
          ...data,
        },
      }
    case SET_OMITTED_FIELDS:
      return {
        ...previousState,
        omittedFields: {
          ...previousState.omittedFields,
          ...data,
        },
      }
    case SET_SIDEBAR_PLAYLISTS_FAVOURITES:
      return {
        ...previousState,
        sidebarPlaylistsOnlyFavourites: data,
      }
    case SET_ENDLESS_PLAY:
      return {
        ...previousState,
        endlessPlay: data,
      }
    case SET_GAPLESS_PLAYBACK:
      return {
        ...previousState,
        gaplessPlayback: data,
      }
    case SET_DEBUG_MODE:
      return {
        ...previousState,
        debugMode: Boolean(data),
      }
    case SET_DJ_MODE:
      return {
        ...previousState,
        djMode: data,
      }
    default:
      return previousState
  }
}
