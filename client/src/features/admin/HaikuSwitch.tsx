import { Box, FormControlLabel, FormHelperText, Switch } from '@mui/material';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppDispatch } from '@/app/hooks';
import { showSnackbar } from '@/app/uiSlice';
import { errorMessage } from '@/i18n/errors';
import { errorCodeOf, useGetAssistantSwitchQuery, useSetAssistantSwitchMutation } from './adminApi';

// "Cho phép Haiku 5.5" (docs/05 §5.10.5, §5.10.12), next to the switch for the local model: while it is off nobody can choose Tự động or Haiku 5.5 and every question goes to Qwen only, with no redeploy.
// Like ModelSwitch it saves at once, goes back to the saved value with the error when the change fails, and shows nothing when its read fails (the rest of the page does not need it).
export default function HaikuSwitch() {
  const { t } = useTranslation('admin');
  const dispatch = useAppDispatch();
  const { data } = useGetAssistantSwitchQuery();
  const [setSwitch, { isLoading }] = useSetAssistantSwitchMutation();
  const [saving, setSaving] = useState<boolean | null>(null);
  const helpId = useId();
  if (!data) return null;

  async function change(haikuEnabled: boolean) {
    setSaving(haikuEnabled);
    try {
      await setSwitch({ haikuEnabled }).unwrap();
      dispatch(showSnackbar({ message: t(haikuEnabled ? 'users.haiku.on' : 'users.haiku.off'), severity: 'success' }));
    } catch (error) {
      dispatch(showSnackbar({ message: errorMessage(errorCodeOf(error)), severity: 'error' }));
    } finally {
      setSaving(null);
    }
  }

  return (
    <Box>
      <FormControlLabel
        label={t('users.haiku.label')}
        sx={{ ml: 0 }}
        control={<Switch checked={saving ?? data.haikuEnabled ?? false} disabled={isLoading} onChange={(event) => void change(event.target.checked)} slotProps={{ input: { 'aria-describedby': helpId } }} />}
      />
      <FormHelperText id={helpId} sx={{ mx: 0 }}>
        {t('users.haiku.help')}
      </FormHelperText>
    </Box>
  );
}
