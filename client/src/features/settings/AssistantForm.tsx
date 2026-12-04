import { Box, FormControlLabel, Switch, Typography } from '@mui/material';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppDispatch } from '@/app/hooks';
import { showSnackbar } from '@/app/uiSlice';
import { useAuth } from '@/auth/useAuth';
import { apiErrorMessage } from '@/features/categories/helpers';
import { rowSx } from './rowSx';
import Section from './Section';
import { useSaveProfile } from './useSaveProfile';

// Copilot (docs/05 §5.10.4, was "Trợ lý"): `assistantOn`, on by default. Off closes the model for this user's questions only;
// the drawer and the bots still answer with templates. Like the reminder choice it saves at once (PATCH /users/me
// { assistantOn }): the switch shows the saved value, the choice being saved while a save runs, and the saved value again
// when it fails. Its Claude line is tied to the switch with aria-describedby.
export default function AssistantForm() {
  const { t } = useTranslation('settings');
  const dispatch = useAppDispatch();
  const { user } = useAuth();
  const [save, busy] = useSaveProfile();
  const [saving, setSaving] = useState<boolean | null>(null);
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
    <Section id="copilot" title={t('assistant.title')} description={t('assistant.intro')}>
      <Box sx={rowSx}>
        <FormControlLabel
          label={t('assistant.label')}
          labelPlacement="start"
          sx={{ mx: 0, display: 'flex', justifyContent: 'space-between', '& .MuiFormControlLabel-label': { fontWeight: 500 } }}
          control={<Switch checked={checked} disabled={busy} onChange={(event) => void choose(event.target.checked)} slotProps={{ input: { 'aria-describedby': privacyId } }} />}
        />
        <Typography id={privacyId} variant="body2" sx={{ color: 'ink3', mt: 0.5, maxWidth: '44em' }}>
          {t('assistant.privacy')}
        </Typography>
      </Box>
    </Section>
  );
}
