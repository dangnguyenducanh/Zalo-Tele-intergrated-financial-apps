import { FormControlLabel, FormHelperText, Paper, Switch, Typography } from '@mui/material';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppDispatch } from '@/app/hooks';
import { showSnackbar } from '@/app/uiSlice';
import { useAuth } from '@/auth/useAuth';
import { apiErrorMessage } from '@/features/categories/helpers';
import { useSaveProfile } from './useSaveProfile';

// The "Trợ lý" switch (docs/05 §5.10.4): `assistantOn`, on by default. Off closes the model for this user's questions only; the drawer and the bots still
// answer with templates. Like the reminder choice it saves at once (PATCH /users/me { assistantOn }): the switch shows the saved value, the choice
// being saved while a save runs, and the saved value again when it fails. Its privacy line is tied to the switch with aria-describedby.
export default function AssistantForm() {
  const { t } = useTranslation('settings');
  const dispatch = useAppDispatch();
  const { user } = useAuth();
  const [save, busy] = useSaveProfile();
  const [saving, setSaving] = useState<boolean | null>(null);
  const titleId = useId();
  const privacyId = useId();
  const checked = saving ?? user?.assistantOn ?? true; // a server that does not send the field yet: on

  async function choose(assistantOn: boolean) {
    setSaving(assistantOn);
    try {
      await save({ assistantOn });
      dispatch(showSnackbar({ message: t('assistant.saved'), severity: 'success' }));
    } catch (error) {
      dispatch(showSnackbar({ message: apiErrorMessage(error), severity: 'error' }));
    } finally {
      setSaving(null);
    }
  }

  return (
    <Paper component="section" variant="outlined" aria-labelledby={titleId} sx={{ p: 2 }}>
      <Typography id={titleId} variant="h6" component="h2">
        {t('assistant.title')}
      </Typography>
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>
        {t('assistant.intro')}
      </Typography>
      <FormControlLabel
        label={t('assistant.label')}
        sx={{ mt: 1, ml: 0 }}
        control={<Switch checked={checked} disabled={busy} onChange={(event) => void choose(event.target.checked)} slotProps={{ input: { 'aria-describedby': privacyId } }} />}
      />
      <FormHelperText id={privacyId} sx={{ mx: 0 }}>
        {t('assistant.privacy')}
      </FormHelperText>
    </Paper>
  );
}
