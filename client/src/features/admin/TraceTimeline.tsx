import { Box, ButtonBase } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { FONT_MONO, MARK } from '@/theme/theme';
import type { Span } from './adminApi';
import { Ms } from './traceParts';

const SIGN = { ok: '', degraded: ' !', error: ' ✕' } as const; // a failed span is also marked with a sign beside its ms, not colour alone
const NAME_COLUMN = { xs: '112px', sm: '150px' };

// The waterfall (docs/05 §5.12.2): one row per span in run order, the node's name, then a track with quarter gridlines and the span's bar placed at its start and as long as
// its ms (a tiny span keeps 3px). A span that asked the model is hatched; a degraded one is the highlighter, a failed one red; a bar whose card is open is outlined in yellow.
// The ms sits right of the bar, or left of it when the bar ends near the right edge. Each bar is a button named "<node>, <ms> ms, <status>" that opens that span's card.
export default function TraceTimeline({ spans, open, onPick }: { spans: Span[]; open: Set<number>; onPick: (index: number) => void }) {
  const { t, i18n } = useTranslation('monitoring');
  const total = Math.max(1, ...spans.map((span) => span.startMs + span.ms));
  const axis = [0, 0.25, 0.5, 0.75, 1].map((part) => Math.round(total * part).toLocaleString(i18n.language));
  const percent = (value: number) => `${Math.min(100, (value / total) * 100)}%`;
  return (
    <Box>
      <Box aria-hidden sx={{ display: 'grid', gridTemplateColumns: { xs: `${NAME_COLUMN.xs} minmax(0, 1fr)`, sm: `${NAME_COLUMN.sm} minmax(0, 1fr)` }, fontFamily: FONT_MONO, fontSize: '0.71875rem', color: 'ink3', mb: 0.5 }}>
        <span />
        <Box sx={{ display: 'flex', justifyContent: 'space-between' }}>
          {axis.map((label, index) => (
            <span key={index}>{index === axis.length - 1 ? t('traces.ms', { ms: label }) : label}</span>
          ))}
        </Box>
      </Box>
      <Box role="group" aria-label={t('traces.detail.timeline')} sx={{ borderTop: 1, borderColor: 'rule' }}>
        {spans.map((span, index) => {
          const end = (span.startMs + span.ms) / total;
          const model = (span.prompt?.length ?? 0) > 0;
          const fill = span.status === 'error' ? 'error.main' : span.status === 'degraded' ? 'mark' : 'ink';
          return (
            <Box key={index} sx={{ display: 'grid', gridTemplateColumns: { xs: `${NAME_COLUMN.xs} minmax(0, 1fr)`, sm: `${NAME_COLUMN.sm} minmax(0, 1fr)` }, alignItems: 'center', height: 30, borderBottom: 1, borderColor: 'rule' }}>
              <Box component="span" aria-hidden sx={{ fontFamily: FONT_MONO, fontSize: '0.8125rem', fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', pr: 1 }}>
                {span.node}
              </Box>
              <Box
                sx={(theme) => ({
                  position: 'relative',
                  height: '100%',
                  backgroundImage: `repeating-linear-gradient(90deg, transparent 0 calc(25% - 1px), ${theme.palette.rule} calc(25% - 1px) 25%)`,
                })}
              >
                <ButtonBase
                  onClick={() => onPick(index)}
                  aria-label={`${span.node}, ${t('traces.ms', { ms: span.ms.toLocaleString(i18n.language) })}, ${t(`traces.detail.spanStatus.${span.status}`)}`}
                  sx={(theme) => ({
                    position: 'absolute',
                    top: 8,
                    height: 14,
                    left: percent(span.startMs),
                    width: percent(span.ms),
                    minWidth: 3,
                    borderRadius: '2px',
                    bgcolor: fill,
                    ...(span.status === 'degraded' && { border: `1px solid ${theme.palette.ink}` }),
                    ...(model && span.status === 'ok' && {
                      backgroundImage: `repeating-linear-gradient(-45deg, ${theme.palette.ink} 0 2px, ${theme.palette.background.default} 2px 4px)`,
                    }),
                    ...(open.has(index) && { outline: `2px solid ${MARK}`, outlineOffset: 2 }),
                    '&.Mui-focusVisible': { outline: `2px solid ${theme.palette.ink}`, outlineOffset: 2 },
                  })}
                />
                <Box
                  component="span"
                  aria-hidden
                  sx={{
                    position: 'absolute',
                    top: '50%',
                    transform: 'translateY(-50%)',
                    fontSize: '0.71875rem',
                    color: 'text.secondary',
                    whiteSpace: 'nowrap',
                    pointerEvents: 'none',
                    ...(end <= 0.75
                      ? { left: `calc(${end * 100}% + 6px)` }
                      : span.startMs / total > 0.2
                        ? { right: `calc(${100 - (span.startMs / total) * 100}% + 6px)` }
                        : { right: `calc(${100 - end * 100}% + 6px)`, px: 0.5, bgcolor: 'background.paper', borderRadius: '2px' }), // a bar across nearly the whole track: on its end
                  }}
                >
                  <Ms ms={span.ms} />
                  {SIGN[span.status]}
                </Box>
              </Box>
            </Box>
          );
        })}
      </Box>
    </Box>
  );
}
