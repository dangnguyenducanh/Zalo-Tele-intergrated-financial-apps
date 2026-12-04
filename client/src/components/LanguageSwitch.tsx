import { Button } from '@mui/material';
import { Languages } from '@/components/icons';
import { useTranslation } from 'react-i18next';
import { useAppDispatch, useAppSelector } from '@/app/hooks';
import { applyLanguage, showSnackbar } from '@/app/uiSlice';
import { useAuth } from '@/auth/useAuth';
import { useUpdateMeMutation } from '@/auth/usersApi';
import type { Language } from '@/types/api';

// Switches between Vietnamese and English. When logged in, the choice is also saved to the profile,
// which changes the language the bots reply in.
export default function LanguageSwitch() {
  const { t } = useTranslation();
  const language = useAppSelector((s) => s.ui.language);
  const setLanguage = useSetLanguage();
  const next = language === 'vi' ? 'en' : 'vi';
  const change = () => setLanguage(next);

  const label = next.toUpperCase();
  // WCAG 2.5.3 Label in Name: the accessible name starts with the visible text, so "click EN" works by voice.
  return (
    <Button variant="outlined" aria-label={`${label} – ${t('language.switch')}`} onClick={change} sx={{ minWidth: 48, height: 34, gap: 0.75 }}>
      <Languages size={15} strokeWidth={1.75} aria-hidden />
      {label}
    </Button>
  );
}

// Applies a language now and, when logged in, saves it to the profile (the account menu uses it too).
// eslint-disable-next-line react-refresh/only-export-components
export function useSetLanguage() {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const { user } = useAuth();
  const [updateMe] = useUpdateMeMutation();
  return (next: Language) => {
    dispatch(applyLanguage(next));
    if (user) {
      updateMe({ language: next })
        .unwrap()
        .catch(() => dispatch(showSnackbar({ message: t('preferenceNotSaved', { lng: next }), severity: 'warning' })));
    }
  };
}
