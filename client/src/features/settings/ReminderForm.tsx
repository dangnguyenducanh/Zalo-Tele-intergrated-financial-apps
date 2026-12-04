import { Box, FormControlLabel, FormHelperText, Radio, RadioGroup } from '@mui/material';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppDispatch } from '@/app/hooks';
import { showSnackbar } from '@/app/uiSlice';
import { useAuth } from '@/auth/useAuth';
import { apiErrorMessage } from '@/features/categories/helpers';
import type { Reminder } from '@/types/api';
import { rowSx } from './rowSx';
import Section from './Section';
import { useSaveProfile } from './useSaveProfile';

const CHOICES: Reminder[] = ['off', 'daily', 'weekly'];

// Nhắc nhở (docs/05 §5.10.4): off, every evening or weekly, one ruled row each. It saves at once
// (PATCH /users/me { notify }), so there is no Save button. The radios show the saved value; while a save runs
// they show the choice being saved, and when it fails they go back to the saved one.
export default function ReminderForm() {
  const { t } = useTranslation('settings');
  const dispatch = useAppDispatch();
  const { user } = useAuth();
  const [save, busy] = useSaveProfile();
  const [saving, setSaving] = useState<Reminder | null>(null);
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
    <Section id="reminders" title={t('reminder.title')} description={<span id={whereId}>{t('reminder.where')}</span>}>
      <RadioGroup name="notify" value={value} aria-label={t('reminder.title')} aria-describedby={whereId} onChange={(event) => void choose(event.target.value as Reminder)}>
        {CHOICES.map((choice) => (
          <Box key={choice} sx={{ ...rowSx, py: 1.25 }}>
            <FormControlLabel
              value={choice}
              disabled={busy}
              label={t(`reminder.choices.${choice}.label`)}
              sx={{ '& .MuiFormControlLabel-label': { fontWeight: 500 } }}
              control={<Radio slotProps={{ input: { 'aria-describedby': `${optionId}-${choice}` } }} />}
            />
            <FormHelperText id={`${optionId}-${choice}`} sx={{ mt: -0.5, ml: 4, maxWidth: '40em', fontSize: '0.875rem' }}>
              {t(`reminder.choices.${choice}.help`)}
            </FormHelperText>
          </Box>
        ))}
      </RadioGroup>
    </Section>
  );
}
