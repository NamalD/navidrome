import { useTranslate } from 'react-admin'
import { useDispatch, useSelector } from 'react-redux'
import {
  FormControl,
  FormControlLabel,
  FormHelperText,
  Switch,
} from '@material-ui/core'
import { setDebugMode } from '../actions'

// The app-wide Debug mode switch: while on, parts of the app explain their decisions (settings.debugMode).
export const DebugModeToggle = () => {
  const translate = useTranslate()
  const dispatch = useDispatch()
  const enabled = useSelector((state) => Boolean(state.settings.debugMode))
  return (
    <FormControl>
      <FormControlLabel
        control={
          <Switch
            id={'debugMode'}
            color="primary"
            checked={enabled}
            onChange={(event) => dispatch(setDebugMode(event.target.checked))}
          />
        }
        label={<span>{translate('menu.personal.options.debugMode')}</span>}
      />
      <FormHelperText>
        {translate('menu.personal.options.debugModeHelp')}
      </FormHelperText>
    </FormControl>
  )
}
