import { alpha, makeStyles } from '@material-ui/core/styles'

const useStyle = makeStyles(
  (theme) => ({
    audioTitle: {
      display: 'flex',
      flexDirection: 'column',
      minWidth: 0,
      textDecoration: 'none',
      color: theme.palette.text.primary,
      '&:hover $qualityInfo': {
        opacity: 1,
      },
    },
    titleRow: {
      display: 'flex',
      alignItems: 'center',
      gap: 6,
      minWidth: 0,
    },
    songTitle: {
      fontSize: '0.88rem',
      fontWeight: 600,
      lineHeight: 1.3,
      letterSpacing: '-0.01em',
      color: theme.palette.text.primary,
      textDecoration: 'none',
      minWidth: 0,
      whiteSpace: 'nowrap',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      '&:hover': {
        textDecoration: 'underline',
      },
      '&:focus-visible': {
        textDecoration: 'underline',
      },
    },
    songInfo: {
      display: 'block',
      marginTop: 2,
      fontSize: '0.76rem',
      lineHeight: 1.3,
      color: theme.palette.text.secondary,
      whiteSpace: 'nowrap',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
    },
    metaLink: {
      color: 'inherit',
      textDecoration: 'none',
      transition: 'color 120ms ease',
      '&:hover': {
        color: theme.palette.text.primary,
        textDecoration: 'underline',
      },
      '&:focus-visible': {
        color: theme.palette.text.primary,
        textDecoration: 'underline',
      },
    },
    songAlbum: {
      fontStyle: 'normal',
      opacity: 0.85,
    },
    qualityInfo: {
      flexShrink: 0,
      height: 18,
      fontSize: '0.62rem',
      fontWeight: 600,
      letterSpacing: '0.02em',
      opacity: 0.72,
      transform: 'none',
      borderColor: alpha(theme.palette.text.secondary, 0.3),
      color: theme.palette.text.secondary,
      transition: 'opacity 160ms ease-out',
      '& .MuiChip-label': {
        paddingLeft: 6,
        paddingRight: 6,
      },
    },
  }),
  { name: 'NDAudioPlayer' },
)

export default useStyle
