import React from 'react'
import { useMediaQuery } from '@material-ui/core'
import { Link } from 'react-router-dom'
import clsx from 'clsx'
import { QualityInfo } from '../common'
import { SongUnanalysedBadge } from '../common/DjAnalysisBadge'
import config from '../config'
import { decisionService } from '../transcode'
import useStyle from './styles'
import { useDrag } from 'react-dnd'
import { DraggableTypes } from '../consts'
import { PLAYER_DESKTOP_MEDIA_QUERY } from './playerBreakpoints'

const getArtistLink = (artistId) => {
  if (!artistId) return null
  return config.devShowArtistPage && artistId !== config.variousArtistsId
    ? `/artist/${artistId}/show`
    : `/album?filter={"artist_id":"${artistId}"}&order=ASC&sort=max_year&displayedFilters={"compilation":true}&perPage=15`
}

const renderArtistLinks = (displayArtist, songData, linkClassName) => {
  if (!displayArtist) {
    return null
  }

  const participants = songData.participants?.artist?.length
    ? songData.participants.artist
    : songData.artists || []

  if (participants.length > 0) {
    const lowerDisplay = displayArtist.toLowerCase()
    const parts = []
    let lastIndex = 0

    participants.forEach((artist) => {
      if (!artist?.id || !artist?.name) {
        return
      }
      const index = lowerDisplay.indexOf(artist.name.toLowerCase(), lastIndex)
      if (index !== -1) {
        if (index > lastIndex) {
          parts.push(displayArtist.slice(lastIndex, index))
        }
        const matchedText = displayArtist.slice(
          index,
          index + artist.name.length,
        )
        parts.push(
          <Link
            key={`${artist.id}-${index}`}
            to={getArtistLink(artist.id)}
            className={linkClassName}
            title={artist.name}
          >
            {matchedText}
          </Link>,
        )
        lastIndex = index + artist.name.length
      }
    })

    if (lastIndex > 0) {
      if (lastIndex < displayArtist.length) {
        parts.push(displayArtist.slice(lastIndex))
      }
      return parts
    }
  }

  const fallbackArtistId =
    songData.artistId ||
    participants.find((artist) => artist?.id)?.id ||
    (songData.albumArtistId && songData.albumArtist === displayArtist
      ? songData.albumArtistId
      : null)

  if (!fallbackArtistId) {
    return displayArtist
  }

  return (
    <Link
      to={getArtistLink(fallbackArtistId)}
      className={linkClassName}
      title={displayArtist}
    >
      {displayArtist}
    </Link>
  )
}

const AudioTitle = React.memo(
  ({ audioInfo, songRecord, gainInfo, isMobile }) => {
    const classes = useStyle()
    const className = classes.audioTitle
    const isDesktop = useMediaQuery(PLAYER_DESKTOP_MEDIA_QUERY)

    const song = audioInfo.song
    const [, dragSongRef] = useDrag(
      () => ({
        type: DraggableTypes.SONG,
        item: { ids: [song?.id] },
        options: { dropEffect: 'copy' },
      }),
      [song],
    )

    if (!song) {
      return ''
    }

    const matchedRecord =
      songRecord && songRecord.id === (audioInfo.trackId || song.id)
        ? songRecord
        : null

    const artistSongData = matchedRecord
      ? {
          ...song,
          participants: song.participants?.artist?.length
            ? song.participants
            : matchedRecord.participants,
          artists: song.artists?.length ? song.artists : matchedRecord.artists,
          artistId: song.artistId || matchedRecord.artistId,
          albumArtist: song.albumArtist || matchedRecord.albumArtist,
          albumArtistId: song.albumArtistId || matchedRecord.albumArtistId,
        }
      : song

    const qi = {
      suffix: song.suffix,
      bitRate: song.bitRate,
      rgAlbumGain: song.rgAlbumGain,
      rgAlbumPeak: song.rgAlbumPeak,
      rgTrackGain: song.rgTrackGain,
      rgTrackPeak: song.rgTrackPeak,
    }

    const decision = decisionService.getCachedDecision(audioInfo.trackId)
    const transcodeProps = decision
      ? {
          transcodeStream: decision.transcodeStream || null,
          isDirectPlay: decision.canDirectPlay,
        }
      : {}

    const subtitle = song.tags?.['subtitle']
    const title = song.title + (subtitle ? ` (${subtitle})` : '')

    const linkTo = audioInfo.isRadio
      ? `/radio/${audioInfo.trackId}/show`
      : song.playlistId
        ? `/playlist/${song.playlistId}/show`
        : song.albumId
          ? `/album/${song.albumId}/show`
          : null

    const albumLinkTo =
      !audioInfo.isRadio && song.albumId ? `/album/${song.albumId}/show` : null

    const artistContent = audioInfo.isRadio
      ? song.artist
      : renderArtistLinks(song.artist, artistSongData, classes.metaLink)

    const albumContent = song.album ? (
      albumLinkTo ? (
        <Link
          to={albumLinkTo}
          className={clsx(classes.metaLink, 'songAlbum')}
          title={song.album}
        >
          {song.album}
        </Link>
      ) : (
        <span className={'songAlbum'}>{song.album}</span>
      )
    ) : null

    return (
      <div className={className} ref={dragSongRef}>
        <span className={classes.titleRow}>
          {linkTo ? (
            <Link
              to={linkTo}
              className={clsx(classes.songTitle, 'songTitle')}
              title={title}
            >
              {title}
            </Link>
          ) : (
            <span
              className={clsx(classes.songTitle, 'songTitle')}
              title={title}
            >
              {title}
            </span>
          )}
          {isDesktop && !audioInfo.isRadio && (
            <QualityInfo
              record={qi}
              className={classes.qualityInfo}
              {...gainInfo}
              {...transcodeProps}
            />
          )}
          {!audioInfo.isRadio && <SongUnanalysedBadge record={song} />}
        </span>
        {isMobile ? (
          <>
            <span className={classes.songInfo}>
              <span className={'songArtist'}>{artistContent}</span>
            </span>
            <span className={clsx(classes.songInfo, classes.songAlbum)}>
              {albumContent}
              {song.year ? ` · ${song.year}` : ''}
            </span>
          </>
        ) : (
          <span className={classes.songInfo}>
            <span className={'songArtist'}>{artistContent}</span>
            {albumContent ? (
              <>
                {' · '}
                {albumContent}
              </>
            ) : null}
            {song.year ? ` · ${song.year}` : ''}
          </span>
        )}
      </div>
    )
  },
)

AudioTitle.displayName = 'AudioTitle'

export default AudioTitle
