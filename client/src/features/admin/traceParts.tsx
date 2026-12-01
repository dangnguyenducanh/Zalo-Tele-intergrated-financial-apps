import { Box, Chip } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { SLOW_MS, visuallyHidden } from './traceUtils';

// Small pieces the traces pages share (docs/05 §5.12.2). Status is never colour alone: every chip, slow time and failed span carries text.

// ok, `partial` (the request answered but a part failed: status ok with degraded parts) or the error code the request ended with.
export function StatusChip({ status, degradedCount }: { status: string; degradedCount: number }) {
  const { t } = useTranslation('monitoring');
  if (status !== 'ok') return <Chip size="small" color="error" label={status} />;
  return degradedCount > 0 ? <Chip size="small" color="warning" label={t('traces.status.partial')} /> : <Chip size="small" color="success" label={t('traces.status.ok')} />;
}

// "1.240 ms", red and bold over 10 s with the word "chậm / slow" for a screen reader.
export function Ms({ ms }: { ms: number }) {
  const { t, i18n } = useTranslation('monitoring');
  const text = t('traces.ms', { ms: ms.toLocaleString(i18n.language) });
  if (ms <= SLOW_MS) return <>{text}</>;
  return (
    <Box component="span" sx={{ color: 'error.main', fontWeight: 700 }}>
      {text}
      <Box component="span" sx={visuallyHidden}>
        {' '}
        {t('traces.slow')}
      </Box>
    </Box>
  );
}
