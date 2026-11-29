import React from 'react'
import { makeStyles } from '@material-ui/core/styles'
import clsx from 'clsx'

const useStyles = makeStyles(
  (theme) => ({
    root: {
      display: 'inline-flex',
      alignItems: 'flex-end',
      justifyContent: 'center',
      gap: 2,
      height: 14,
      width: 14,
    },
    bar: {
      width: 3,
      borderRadius: 2,
      backgroundColor: 'currentColor',
      transformOrigin: 'bottom',
      height: '100%',
      animation: '$eqPulse 950ms ease-in-out infinite',
      '@media (prefers-reduced-motion: reduce)': {
        animation: 'none',
      },
    },
    bar1: {
      animationDelay: '0ms',
      height: '60%',
    },
    bar2: {
      animationDelay: '220ms',
      height: '100%',
    },
    bar3: {
      animationDelay: '440ms',
      height: '45%',
    },
    paused: {
      '& $bar': {
        animationPlayState: 'paused',
        transform: 'scaleY(0.35)',
        transition: 'transform 160ms ease',
      },
    },
    '@keyframes eqPulse': {
      '0%, 100%': {
        transform: 'scaleY(0.32)',
      },
      '50%': {
        transform: 'scaleY(1)',
      },
    },
  }),
  { name: 'NDEqualizerBars' },
)

const EqualizerBars = ({ playing = true, className }) => {
  const classes = useStyles()
  return (
    <span
      className={clsx(classes.root, !playing && classes.paused, className)}
      aria-hidden="true"
      data-testid="equalizer-bars"
    >
      <span className={clsx(classes.bar, classes.bar1)} />
      <span className={clsx(classes.bar, classes.bar2)} />
      <span className={clsx(classes.bar, classes.bar3)} />
    </span>
  )
}

export default EqualizerBars
