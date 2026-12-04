import { Box } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { FONT_MONO } from '@/theme/theme';
import { Tag } from './ledger';
import { SLOW_MS } from './traceUtils';

// Small pieces the traces pages share (docs/05 §5.12.2). Status is never colour alone: every chip, slow time and failed span carries text.

// ok, `partial` (the request answered but a part failed: status ok with degraded parts) or the error code the request ended with.
export function StatusChip({ status, degradedCount }: { status: string; degradedCount: number }) {
  const { t } = useTranslation('monitoring');
  if (status !== 'ok') return <Tag tone="bad" label={status} />;
  return degradedCount > 0 ? <Tag tone="warn" label={t('traces.status.partial')} /> : <Tag tone="ok" label={t('traces.status.ok')} />;
}

// "1.240 ms" in mono; over 10 s red with the word "chậm / slow" after it.
export function Ms({ ms }: { ms: number }) {
  const { t, i18n } = useTranslation('monitoring');
  const text = t('traces.ms', { ms: ms.toLocaleString(i18n.language) });
  const slow = ms > SLOW_MS;
  return (
    <Box component="span" sx={{ fontFamily: FONT_MONO, fontWeight: 500, whiteSpace: 'nowrap', ...(slow && { color: 'error.main' }) }}>
      {text}
      {slow && (
        <>
          {' · '}
          <span>{t('traces.slow')}</span>
        </>
      )}
    </Box>
  );
}
