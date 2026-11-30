import { FormControlLabel, FormHelperText, Paper, Radio, RadioGroup, Typography } from '@mui/material';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppDispatch } from '@/app/hooks';
import { showSnackbar } from '@/app/uiSlice';
import { useAuth } from '@/auth/useAuth';
import { apiErrorMessage } from '@/features/categories/helpers';
import type { Reminder } from '@/types/api';
import { useSaveProfile } from './useSaveProfile';

const CHOICES: Reminder[] = ['off', 'daily', 'weekly'];

// The reminder choice (docs/05 §5.10.4): off, every evening or weekly. Unlike Preferences it saves at once
// (PATCH /users/me { notify }), so there is no Save button. The radios show the saved value; while a save runs
// they show the choice being saved, and when it fails they go back to the saved one.
export default function ReminderForm() {
  const { t } = useTranslation('settings');
  const dispatch = useAppDispatch();
  const { user } = useAuth();
  const [save, busy] = useSaveProfile();
  const [saving, setSaving] = useState<Reminder | null>(null);
  const titleId = useId();
  const whereId = useId();
  const optionId = useId();
  const value = saving ?? user?.notify ?? 'off';

  async function choose(notify: Reminder) {
    setSaving(notify);
    try {
      await save({ notify });
      dispatch(showSnackbar({ message: t('reminder.saved'), severity: 'success' }));
    } catch (error) {
      dispatch(showSnackbar({ message: apiErrorMessage(error), severity: 'error' }));
    } finally {
      setSaving(null);
    }
  }

  return (
    <Paper component="section" variant="outlined" aria-labelledby={titleId} sx={{ p: 2 }}>
      <Typography id={titleId} variant="h6" component="h2">
        {t('reminder.title')}
      </Typography>
      <Typography id={whereId} variant="body2" sx={{ color: 'text.secondary' }}>
        {t('reminder.where')}
      </Typography>
      <RadioGroup name="notify" value={value} aria-labelledby={titleId} aria-describedby={whereId} sx={{ mt: 1 }} onChange={(event) => void choose(event.target.value as Reminder)}>
        {CHOICES.map((choice) => (
          <div key={choice}>
            <FormControlLabel value={choice} disabled={busy} label={t(`reminder.choices.${choice}.label`)} control={<Radio slotProps={{ input: { 'aria-describedby': `${optionId}-${choice}` } }} />} />
            <FormHelperText id={`${optionId}-${choice}`} sx={{ mt: -0.5, ml: 4.5, mb: 1 }}>
              {t(`reminder.choices.${choice}.help`)}
            </FormHelperText>
          </div>
        ))}
      </RadioGroup>
    </Paper>
  );
}
