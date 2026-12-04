import { Box, Button, Stack, Typography } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { formatDate } from '@/i18n/format';
import { FONT_MONO, needsYouSx } from '@/theme/theme';
import type { Language } from '@/types/api';
import type { ConfigVersions } from './adminApi';
import { Tag } from './ledger';

type Props = { data: ConfigVersions; viewed: number; busy: boolean; onView: (version: number) => void; onRollBack: (version: number) => void };

// The versions of a key (docs/05 §5.12.5), newest first, version 0 "từ code / from code" last, as ruled rows: the number, "Đang dùng / In use" (the highlighter) on the one that is
// in use (version 0 when no saved version is), the note · author · date, and per version View, Roll back (one click, no confirm) and, for version 0, "Đặt lại theo code / Reset to
// code". An older version opened with View gets the yellow marker. Nothing is ever deleted, so either is undone the same way.
export default function VersionList({ data, viewed, busy, onView, onRollBack }: Props) {
  const { t, i18n } = useTranslation('monitoring');
  const when = (iso: string) => formatDate(iso, i18n.language as Language, { dateStyle: 'short', timeStyle: 'short' });
  return (
    <Box component="ul" aria-label={t('config.versions.title')} sx={{ listStyle: 'none', m: 0, p: 0 }}>
      {data.items.map((one) => {
        const inUse = one.version === data.activeVersion;
        const looking = one.version === viewed && !inUse;
        const name = one.version === 0 ? t('config.versions.fromCodeLabel') : t('config.versions.number', { version: one.version });
        return (
          <Box
            component="li"
            key={one.version}
            aria-current={one.version === viewed ? 'true' : undefined}
            sx={{ py: 1.5, borderBottom: 1, borderColor: 'rule', minWidth: 0, ...(looking && { ...needsYouSx, bgcolor: 'background.paper', px: 1.5 }) }}
          >
            <Stack direction="row" useFlexGap spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
              <Typography component="span" sx={{ fontFamily: FONT_MONO, fontWeight: 600, fontSize: '0.875rem' }}>
                {name}
              </Typography>
              {inUse && <Tag tone="warn" label={t('config.versions.inUse')} />}
            </Stack>
            <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.375, fontSize: '0.84375rem', overflowWrap: 'anywhere' }}>
              {one.version === 0 ? t('config.versions.fromCodeNote') : [one.note, one.authorName ?? t('config.versions.noAuthor'), when(one.createdAt)].filter(Boolean).join(' · ')}
            </Typography>
            <Stack direction="row" useFlexGap spacing={1} sx={{ mt: 1, flexWrap: 'wrap' }}>
              <Button size="small" variant="outlined" aria-label={`${t('config.versions.view')} ${name}`} onClick={() => onView(one.version)} disabled={one.version === viewed}>
                {t('config.versions.view')}
              </Button>
              {!inUse && (
                <Button size="small" variant="outlined" disabled={busy} aria-label={one.version === 0 ? undefined : `${t('config.versions.rollBack')} ${name}`} onClick={() => onRollBack(one.version)}>
                  {t(one.version === 0 ? 'config.versions.reset' : 'config.versions.rollBack')}
                </Button>
              )}
            </Stack>
          </Box>
        );
      })}
    </Box>
  );
}
