import { Box, Button, Chip, Stack, Typography } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { formatDate } from '@/i18n/format';
import type { Language } from '@/types/api';
import type { ConfigVersions } from './adminApi';

type Props = { data: ConfigVersions; viewed: number; busy: boolean; onView: (version: number) => void; onRollBack: (version: number) => void };

// The versions of a key (docs/05 §5.12.5), newest first, version 0 "từ code / from code" last: the number, the note, the author and the date, "Đang dùng / In use" on the one that is
// in use (version 0 when no saved version is), and per version View, Roll back (one click, no confirm) and, for version 0, "Đặt lại theo code / Reset to code". Nothing is ever deleted,
// so either is undone the same way.
export default function VersionList({ data, viewed, busy, onView, onRollBack }: Props) {
  const { t, i18n } = useTranslation('monitoring');
  const when = (iso: string) => formatDate(iso, i18n.language as Language, { dateStyle: 'short', timeStyle: 'short' });
  return (
    <Box component="ul" aria-label={t('config.versions.title')} sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 1 }}>
      {data.items.map((one) => {
        const inUse = one.version === data.activeVersion;
        const name = one.version === 0 ? t('config.versions.fromCodeLabel') : t('config.versions.number', { version: one.version });
        return (
          <Box component="li" key={one.version} aria-current={one.version === viewed ? 'true' : undefined} sx={{ border: 1, borderColor: one.version === viewed ? 'primary.main' : 'divider', borderRadius: 1, p: 1.5, minWidth: 0 }}>
            <Stack direction="row" useFlexGap spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
              <Typography component="span" sx={{ fontWeight: 600 }}>
                {name}
              </Typography>
              {inUse && <Chip size="small" color="success" label={t('config.versions.inUse')} />}
              <Typography component="span" variant="body2" sx={{ color: 'text.secondary' }}>
                {one.version === 0 ? t('config.versions.fromCodeNote') : [when(one.createdAt), one.authorName ?? t('config.versions.noAuthor')].join(' · ')}
              </Typography>
            </Stack>
            {one.note && (
              <Typography variant="body2" sx={{ mt: 0.5, overflowWrap: 'anywhere' }}>
                {one.note}
              </Typography>
            )}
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
