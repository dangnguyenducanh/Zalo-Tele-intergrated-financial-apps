import { Box, ButtonBase, Typography } from '@mui/material';
import { useTranslation } from 'react-i18next';
import type { Span } from './adminApi';
import { Ms } from './traceParts';

const COLOR = { ok: 'success', degraded: 'warning', error: 'error' } as const; // palette keys: the block takes the colour and the text its contrast colour, so both themes read
const MARK = { ok: '', degraded: ' !', error: ' ✕' } as const; // a failed span is also marked with a sign under its block, not colour alone (the block's own name is the node, so it still starts with its visible text)

// One block per span in run order, wide in proportion to its ms (a tiny span keeps a minimum width), the node name on the block and its ms under it.
// Each block is a button named "<node>, <ms> ms, <status>" that opens that span's card. The bar scrolls inside its box on a phone, never the page.
export default function TraceTimeline({ spans, onPick }: { spans: Span[]; onPick: (index: number) => void }) {
  const { t, i18n } = useTranslation('monitoring');
  return (
    <Box role="group" aria-label={t('traces.detail.timeline')} sx={{ display: 'flex', gap: '2px', overflowX: 'auto', pb: 0.5 }}>
      {spans.map((span, index) => (
        <Box key={index} sx={{ flex: `${Math.max(span.ms, 1)} 0 84px`, minWidth: 84 }}>
          <ButtonBase
            onClick={() => onPick(index)}
            aria-label={`${span.node}, ${t('traces.ms', { ms: span.ms.toLocaleString(i18n.language) })}, ${t(`traces.detail.spanStatus.${span.status}`)}`}
            sx={{ width: '100%', height: 32, px: 0.5, bgcolor: `${COLOR[span.status]}.main`, color: `${COLOR[span.status]}.contrastText`, borderRadius: 0.5, overflow: 'hidden', justifyContent: 'flex-start', '&:focus-visible': { outline: '2px solid', outlineOffset: 1 } }}
          >
            <Typography variant="caption" noWrap sx={{ fontWeight: 600 }}>
              {span.node}
            </Typography>
          </ButtonBase>
          <Typography variant="caption" aria-hidden sx={{ display: 'block', color: 'text.secondary', whiteSpace: 'nowrap' }}>
            <Ms ms={span.ms} />
            {MARK[span.status]}
          </Typography>
        </Box>
      ))}
    </Box>
  );
}
