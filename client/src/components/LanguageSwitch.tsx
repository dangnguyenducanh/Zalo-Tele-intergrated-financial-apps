import { Button } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { useAppDispatch, useAppSelector } from '@/app/hooks';
import { applyLanguage, showSnackbar } from '@/app/uiSlice';
import { useAuth } from '@/auth/useAuth';
import { useUpdateMeMutation } from '@/auth/usersApi';

// Switches between Vietnamese and English. When logged in, the choice is also saved to the profile,
// which changes the language the bots reply in.
export default function LanguageSwitch() {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const language = useAppSelector((s) => s.ui.language);
  const { user } = useAuth();
  const [updateMe] = useUpdateMeMutation();
  const next = language === 'vi' ? 'en' : 'vi';

  function change() {
    dispatch(applyLanguage(next));
    if (user) {
      updateMe({ language: next })
        .unwrap()
        .catch(() => dispatch(showSnackbar({ message: t('preferenceNotSaved', { lng: next }), severity: 'warning' })));
    }
  }

  const label = next.toUpperCase();
  // WCAG 2.5.3 Label in Name: the accessible name starts with the visible text, so "click EN" works by voice.
  return (
    <Button aria-label={`${label} – ${t('language.switch')}`} onClick={change} sx={{ minWidth: 36, width: 36, height: 36, px: 0, fontSize: '0.8125rem', fontWeight: 600 }}>
      {label}
    </Button>
  );
}
