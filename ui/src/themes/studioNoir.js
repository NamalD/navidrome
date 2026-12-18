import stylesheet from './studioNoir.css.js'

const GROUND = '#19191b'
const RECESSED = '#131315'
const QUIET = '#212124'
const POPOVER = '#27272b'
const HAIRLINE = 'rgba(240, 240, 244, 0.085)'
const HAIRLINE_STRONG = 'rgba(240, 240, 244, 0.16)'
const INK_PRIMARY = '#eaeaed'
const INK_BODY = '#c3c3c9'
const INK_MUTED = '#9b9ba4'
const INK_LABEL = '#8e8e98'
const INK_FAINT = '#6a6a73'
const PERIWINKLE = '#98a2eb'
const JADE = '#6dc79e'
const OCHRE = '#e3ba69'
const CORAL = '#e58795'

export default {
  themeName: 'Studio Noir',
  studioNoir: true,
  palette: {
    type: 'dark',
    primary: {
      main: PERIWINKLE,
      dark: '#7f8be0',
      light: '#b4bcf2',
      contrastText: GROUND,
    },
    secondary: {
      main: JADE,
      dark: '#54b086',
      light: '#8fd7b5',
      contrastText: GROUND,
    },
    warning: {
      main: OCHRE,
    },
    error: {
      main: CORAL,
    },
    background: {
      default: GROUND,
      paper: QUIET,
    },
    text: {
      primary: INK_PRIMARY,
      secondary: INK_MUTED,
      disabled: INK_FAINT,
    },
    divider: HAIRLINE,
    action: {
      hover: 'rgba(255, 255, 255, 0.03)',
      selected: QUIET,
    },
  },
  typography: {
    fontFamily:
      "-apple-system, BlinkMacSystemFont, 'SF Pro Text', Inter, system-ui, sans-serif",
  },
  overrides: {
    MuiCssBaseline: {
      '@global': {
        body: {
          backgroundColor: GROUND,
          color: INK_BODY,
        },
      },
    },
    MuiPaper: {
      root: {
        backgroundColor: GROUND,
        color: INK_BODY,
        backgroundImage: 'none',
      },
      elevation1: {
        boxShadow: 'none',
        border: `1px solid ${HAIRLINE}`,
      },
      elevation2: {
        boxShadow: 'none',
        border: `1px solid ${HAIRLINE}`,
      },
      elevation4: {
        boxShadow: 'none',
      },
      elevation8: {
        boxShadow: 'none',
        backgroundColor: POPOVER,
        border: `1px solid ${HAIRLINE}`,
      },
    },
    MuiCard: {
      root: {
        backgroundColor: GROUND,
        boxShadow: 'none',
        border: 'none',
      },
    },
    MuiAppBar: {
      root: {
        boxShadow: 'none',
      },
      colorPrimary: {
        backgroundColor: GROUND,
        color: INK_PRIMARY,
      },
      colorSecondary: {
        backgroundColor: GROUND,
        color: INK_PRIMARY,
      },
    },
    MuiDrawer: {
      paper: {
        backgroundColor: GROUND,
        borderRight: `1px solid ${HAIRLINE}`,
      },
    },
    MuiPopover: {
      paper: {
        backgroundColor: POPOVER,
        border: `1px solid ${HAIRLINE}`,
        boxShadow: 'none',
      },
    },
    MuiDialog: {
      paper: {
        backgroundColor: POPOVER,
        border: `1px solid ${HAIRLINE}`,
        boxShadow: 'none',
      },
    },
    MuiButton: {
      root: {
        textTransform: 'none',
        fontWeight: 500,
        borderRadius: 4,
        boxShadow: 'none',
        '&:hover': {
          boxShadow: 'none',
        },
      },
      contained: {
        boxShadow: 'none',
        backgroundColor: QUIET,
        color: INK_PRIMARY,
        border: `1px solid ${HAIRLINE}`,
        '&:hover': {
          boxShadow: 'none',
          backgroundColor: '#2a2a2e',
        },
      },
      containedPrimary: {
        backgroundColor: QUIET,
        color: INK_PRIMARY,
        border: `1px solid ${HAIRLINE_STRONG}`,
        '&:hover': {
          backgroundColor: '#2a2a2e',
        },
      },
      outlined: {
        borderColor: HAIRLINE,
        color: INK_BODY,
        '&:hover': {
          borderColor: HAIRLINE_STRONG,
          backgroundColor: QUIET,
          color: INK_PRIMARY,
        },
      },
      textPrimary: {
        color: PERIWINKLE,
      },
    },
    MuiOutlinedInput: {
      root: {
        backgroundColor: RECESSED,
        borderRadius: 4,
        '& $notchedOutline': {
          borderColor: HAIRLINE,
        },
        '&:hover $notchedOutline': {
          borderColor: HAIRLINE_STRONG,
        },
        '&.Mui-focused $notchedOutline': {
          borderColor: PERIWINKLE,
          borderWidth: 1,
        },
      },
    },
    MuiTableCell: {
      root: {
        borderBottom: `1px solid ${HAIRLINE}`,
        color: INK_BODY,
      },
      head: {
        color: INK_LABEL,
        fontSize: '0.72rem',
        fontWeight: 500,
        textTransform: 'uppercase',
        letterSpacing: '0.05em',
        backgroundColor: GROUND,
      },
    },
    MuiTableRow: {
      hover: {
        '&:hover': {
          backgroundColor: 'rgba(255, 255, 255, 0.02) !important',
        },
      },
    },
    MuiDivider: {
      root: {
        backgroundColor: HAIRLINE,
      },
    },
    MuiFormGroup: {
      root: {
        color: INK_PRIMARY,
      },
    },
    RaLayout: {
      root: {
        backgroundColor: GROUND,
      },
      content: {
        backgroundColor: GROUND,
      },
    },
    RaSidebar: {
      fixed: {
        backgroundColor: GROUND,
        borderRight: `1px solid ${HAIRLINE}`,
      },
      drawerPaper: {
        backgroundColor: GROUND,
        borderRight: `1px solid ${HAIRLINE}`,
      },
    },
    RaMenuItemLink: {
      root: {
        color: INK_MUTED,
        borderRadius: 0,
        '&:hover': {
          color: INK_PRIMARY,
          backgroundColor: 'rgba(255, 255, 255, 0.025)',
        },
      },
      active: {
        color: INK_PRIMARY,
        backgroundColor: QUIET,
        fontWeight: 500,
      },
      icon: {
        color: 'inherit',
      },
    },
    RaList: {
      content: {
        backgroundColor: GROUND,
        boxShadow: 'none',
        border: 'none',
      },
    },
    RaDatagrid: {
      headerCell: {
        backgroundColor: GROUND,
        color: INK_LABEL,
        borderBottom: `1px solid ${HAIRLINE}`,
      },
    },
    NDAlbumDetails: {
      cardContents: {
        backgroundColor: GROUND,
        backgroundImage: 'none',
      },
    },
    NDMobileArtistDetails: {
      bgContainer: {
        background: `${GROUND} !important`,
      },
    },
    NDLogin: {
      systemNameLink: {
        color: PERIWINKLE,
      },
      icon: {},
      welcome: {
        color: INK_PRIMARY,
      },
      card: {
        minWidth: 300,
        backgroundColor: QUIET,
        border: `1px solid ${HAIRLINE}`,
        boxShadow: 'none',
      },
      avatar: {},
      button: {
        boxShadow: 'none',
      },
    },
  },
  player: {
    theme: 'dark',
    stylesheet,
  },
}
