import { Box, FormControlLabel, FormHelperText, Switch } from '@mui/material';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppDispatch } from '@/app/hooks';
import { showSnackbar } from '@/app/uiSlice';
import { errorMessage } from '@/i18n/errors';
import { errorCodeOf, useGetAssistantSwitchQuery, useSetAssistantSwitchMutation } from './adminApi';
import { visuallyHidden } from './traceUtils';

// The runtime switch for the assistant's model (docs/05 §5.10.5), beside "Chạy nhắc nhở hằng ngày": on or off for everyone, with no redeploy. It closes only the model; the
// assistant keeps answering from templates. ASSISTANT_ENABLED false on the server stays above it, and the help line says so (shown then; otherwise it is the switch's
// description only). The label says the state in words ("…: bật"); the switch's name stays the label alone. A failed read shows nothing (the rest of the page does not need it);
// a failed change goes back to the saved value with the error.
export default function ModelSwitch() {
  const { t } = useTranslation('admin');
  const dispatch = useAppDispatch();
  const { data } = useGetAssistantSwitchQuery();
  const [setSwitch, { isLoading }] = useSetAssistantSwitchMutation();
  const [saving, setSaving] = useState<boolean | null>(null);
  const helpId = useId();
  if (!data) return null;
  const on = saving ?? data.assistantEnabled;

  async function change(assistantEnabled: boolean) {
    setSaving(assistantEnabled);
    try {
      await setSwitch({ assistantEnabled }).unwrap();
      dispatch(showSnackbar({ message: t(assistantEnabled ? 'users.assistant.on' : 'users.assistant.off'), severity: 'success' }));
    } catch (error) {
      dispatch(showSnackbar({ message: errorMessage(errorCodeOf(error)), severity: 'error' }));
    } finally {
      setSaving(null);
    }
  }

  return (
    <Box sx={{ maxWidth: 420 }}>
      <FormControlLabel
        label={
          <>
            {t('users.assistant.label')}
            <span aria-hidden>{`: ${t(on ? 'users.assistant.stateOn' : 'users.assistant.stateOff')}`}</span>
          </>
        }
        sx={{ m: 0, gap: 0.5, '& .MuiFormControlLabel-label': { fontSize: '0.90625rem', fontWeight: 500 } }}
        control={<Switch checked={on} disabled={isLoading} onChange={(event) => void change(event.target.checked)} slotProps={{ input: { 'aria-describedby': helpId } }} />}
      />
      <FormHelperText id={helpId} sx={data.envEnabled ? visuallyHidden : { mx: 0, color: 'warning.main' }}>
        {t('users.assistant.help')}
        {!data.envEnabled && ` ${t('users.assistant.envOff')}`}
      </FormHelperText>
    </Box>
  );
}
