import { Box, Button, Stack, Typography } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { useAppDispatch } from '@/app/hooks';
import { showSnackbar } from '@/app/uiSlice';
import { FONT_MONO } from '@/theme/theme';
import { Tag } from './ledger';
import { hasTruncated, pretty } from './traceUtils';

type Props = { part: string; node: string; value: unknown };

// One part of a trace (a span's input, a prompt, a request) as text, with Copy (docs/05 §5.12.2, §5.12.8). A focusable region named by its content ("Input của decide");
// Copy has the full label ("Sao chép Input của decide") and says "Đã sao chép" once. Long text wraps (a question can be one long word) and scrolls inside its box, never the page.
export default function JsonBox({ part, node, value }: Props) {
  const { t } = useTranslation('monitoring');
  const dispatch = useAppDispatch();
  const text = pretty(value);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      dispatch(showSnackbar({ message: t('copied'), severity: 'success' }));
    } catch {
      dispatch(showSnackbar({ message: t('copyFailed'), severity: 'error' }));
    }
  }

  return (
    <Box sx={{ mb: 1.5 }}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
        <Typography variant="caption" sx={{ color: 'text.secondary', fontWeight: 600 }}>
          {part}
          {hasTruncated(value) && (
            <Box component="span" sx={{ ml: 1 }}>
              <Tag tone="warn" label={t('traces.box.truncated')} />
            </Box>
          )}
        </Typography>
        <Button size="small" aria-label={t('traces.box.copy', { part, node })} onClick={() => void copy()}>
          {t('copy')}
        </Button>
      </Stack>
      <Box
        component="pre"
        role="region"
        tabIndex={0}
        aria-label={t('traces.box.label', { part, node })}
        sx={{ m: 0, px: 1.75, py: 1.5, bgcolor: 'background.paper', border: 1, borderColor: 'rule', borderRadius: '6px', maxHeight: 360, overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontFamily: FONT_MONO, fontSize: '0.78125rem', lineHeight: 1.6 }}
      >
        {text || t('traces.box.empty')}
      </Box>
    </Box>
  );
}
