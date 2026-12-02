import { FormControl, InputLabel, MenuItem, Select, Typography } from '@mui/material';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppDispatch } from '@/app/hooks';
import { showSnackbar } from '@/app/uiSlice';
import { useAuth } from '@/auth/useAuth';
import { errorCodeOf } from '@/features/admin/adminApi';
import { useSaveProfile } from '@/features/settings/useSaveProfile';
import { errorMessage } from '@/i18n/errors';
import type { AssistantModel } from '@/types/api';
import HaikuConsentDialog from './HaikuConsentDialog';
import { useGetModelsQuery } from './assistantApi';

const CHOICES: AssistantModel[] = ['qwen', 'auto', 'haiku'];

// The model picker in the drawer's chat bar (docs/05 §5.10.12, docs/02 §2.14.2): Qwen (our server), Tự động / Auto (Qwen first, Haiku 5.5 when Qwen fails) or Haiku 5.5. It reads the user's choice and
// whether Haiku can be used (GET /assistant/models) when the drawer opens; while Haiku is off or not set up the other two are disabled and say "Chưa bật". A change saves at once (PATCH /users/me), and the
// FIRST one away from Qwen asks first (the dialog): nothing is sent until the user agrees. A refused change (409 MODEL_UNAVAILABLE) goes back to the saved value, says why and reads the state again.
export default function ModelPicker() {
  const { t } = useTranslation('assistant');
  const dispatch = useAppDispatch();
  const { user } = useAuth();
  const { data, isLoading, isError, refetch } = useGetModelsQuery(undefined, { refetchOnMountOrArgChange: true });
  const [save] = useSaveProfile();
  const [saving, setSaving] = useState<AssistantModel | null>(null);
  const [asking, setAsking] = useState<AssistantModel | null>(null); // a choice waiting for the dialog's answer
  const labelId = useId();
  const saved: AssistantModel = data?.assistantModel ?? user?.assistantModel ?? 'qwen';
  const available = data?.haiku === 'ok'; // a failed read leaves only Qwen enabled

  async function apply(choice: AssistantModel) {
    setSaving(choice);
    try {
      await save({ assistantModel: choice });
      dispatch(showSnackbar({ message: t('picker.saved', { name: t(`picker.short.${choice}`) }), severity: 'success' }));
    } catch (error) {
      dispatch(showSnackbar({ message: errorMessage(errorCodeOf(error)), severity: 'error' }));
      void refetch(); // the options that cannot be used now grey out
    } finally {
      setSaving(null);
    }
  }

  function choose(choice: AssistantModel) {
    if (choice === saved || saving) return;
    if (choice !== 'qwen' && !user?.haikuConsentAt) setAsking(choice); // the first switch away from Qwen
    else void apply(choice);
  }

  return (
    <>
      <FormControl size="small" sx={{ width: { xs: 118, sm: 150 }, flexShrink: 0, mt: 1 }} disabled={isLoading || Boolean(saving)}>
        <InputLabel id={labelId}>{t('picker.label')}</InputLabel>
        <Select
          labelId={labelId}
          label={t('picker.label')}
          value={saving ?? saved}
          onChange={(event) => choose(event.target.value as AssistantModel)}
          renderValue={(value) => t(`picker.short.${value as AssistantModel}`)}
          MenuProps={{ slotProps: { paper: { sx: { maxWidth: '90vw' } } } }}
        >
          {CHOICES.map((choice) => {
            const off = choice !== 'qwen' && !available;
            return (
              <MenuItem key={choice} value={choice} disabled={off} sx={{ display: 'block', whiteSpace: 'normal' }}>
                {t(`picker.option.${choice}`)}
                {off && (
                  <Typography component="span" variant="caption" sx={{ display: 'block', color: 'text.secondary' }}>
                    {t('picker.notEnabled')}
                  </Typography>
                )}
              </MenuItem>
            );
          })}
        </Select>
        {isError && (
          <Typography component="span" variant="caption" role="status" sx={{ color: 'text.secondary' }}>
            {t('picker.readFailed')}
          </Typography>
        )}
      </FormControl>
      <HaikuConsentDialog
        open={asking !== null}
        onCancel={() => setAsking(null)}
        onAgree={() => {
          const choice = asking;
          setAsking(null);
          if (choice) void apply(choice);
        }}
      />
    </>
  );
}
