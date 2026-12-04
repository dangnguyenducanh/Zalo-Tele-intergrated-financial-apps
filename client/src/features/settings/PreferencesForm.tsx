import { Box, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
import { useId, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppDispatch, useAppSelector } from '@/app/hooks';
import { applyLanguage, applyThemeMode, showSnackbar } from '@/app/uiSlice';
import { LANGUAGES } from '@/i18n';
import type { Language, ThemeMode } from '@/types/api';
import { rowSx } from './rowSx';
import Section from './Section';
import { useSaveProfile } from './useSaveProfile';

const THEMES: ThemeMode[] = ['light', 'dark', 'system'];
const LANGUAGE_NAMES: Record<Language, string> = { vi: 'Tiếng Việt', en: 'English' }; // each in its own language

// Giao diện: language and colours as segmented controls. A choice applies on this device at once (uiSlice +
// localStorage) and is saved to the profile with the other one, so it follows the user and the bots reply in the new
// language. If the profile cannot be saved the choice still applies, with a warning that a reload resets it.
// The controls show the current setting, so a change made with the app bar buttons shows up here too.
export default function PreferencesForm() {
  const { t } = useTranslation('settings');
  const dispatch = useAppDispatch();
  const [save] = useSaveProfile();
  const { language, themeMode } = useAppSelector((s) => s.ui);
  const languageHelpId = useId();

  async function choose(next: { language: Language; theme: ThemeMode }) {
    dispatch(applyThemeMode(next.theme));
    dispatch(applyLanguage(next.language));
    try {
      await save(next);
      dispatch(showSnackbar({ message: t('preferences.saved', { lng: next.language }), severity: 'success' }));
    } catch {
      dispatch(showSnackbar({ message: t('common:preferenceNotSaved', { lng: next.language }), severity: 'warning' }));
    }
  }

  return (
    <Section id="appearance" title={t('preferences.title')}>
      <Row label={t('preferences.language')} help={<span id={languageHelpId}>{t('preferences.languageHelp')}</span>}>
        {(labelId) => (
          <ToggleButtonGroup
            exclusive
            size="small"
            value={language}
            aria-labelledby={labelId}
            aria-describedby={languageHelpId}
            onChange={(_, value: Language | null) => value && value !== language && void choose({ language: value, theme: themeMode })}
          >
            {LANGUAGES.map((value) => (
              <ToggleButton key={value} value={value}>
                <span lang={value}>{LANGUAGE_NAMES[value]}</span>
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
        )}
      </Row>
      <Row label={t('preferences.theme')}>
        {(labelId) => (
          <ToggleButtonGroup
            exclusive
            size="small"
            value={themeMode}
            aria-labelledby={labelId}
            onChange={(_, value: ThemeMode | null) => value && value !== themeMode && void choose({ language, theme: value })}
          >
            {THEMES.map((value) => (
              <ToggleButton key={value} value={value}>
                {t(`preferences.themes.${value}`)}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
        )}
      </Row>
    </Section>
  );
}

// A ruled row: the setting's name on the left (200px on wide screens), its control on the right, a hint under both.
function Row({ label, help, children }: { label: string; help?: ReactNode; children: (labelId: string) => ReactNode }) {
  const labelId = useId();
  return (
    <Box sx={{ ...rowSx, py: 1.5, display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: '200px auto' }, justifyContent: 'start', alignItems: 'center', gap: 1 }}>
      <Typography id={labelId} component="span" sx={{ fontWeight: 500 }}>
        {label}
      </Typography>
      <div>{children(labelId)}</div>
      {help && (
        <Typography component="div" variant="body2" sx={{ color: 'ink3', gridColumn: { sm: '2' } }}>
          {help}
        </Typography>
      )}
    </Box>
  );
}
