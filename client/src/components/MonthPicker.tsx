import { IconButton, Stack, Typography } from '@mui/material';
import { ChevronLeft, ChevronRight } from '@/components/icons';
import { useTranslation } from 'react-i18next';
import { useAppDispatch, useAppSelector } from '@/app/hooks';
import { monthChanged } from '@/app/uiSlice';
import { formatDate } from '@/i18n/format';
import { vnThisMonth } from '@/utils/vnToday';

// "YYYY-MM" plus or minus some months.
function shiftMonth(month: string, delta: number): string {
  const [year = 0, mon = 1] = month.split('-').map(Number);
  const date = new Date(Date.UTC(year, mon - 1 + delta, 1));
  return date.toISOString().slice(0, 7);
}

// ‹ Tháng 11, 2026 › — the month shared by the dashboard and budgets (uiSlice.month), one bordered control: surface, the border token,
// 8 px corners, 36 px high. AppLayout puts it in the top bar of the pages that have a month. `compact` (the phone's 56 px bar) is 32 px
// high and says "thg 11"; it adds the year once the month is not in this year, so it never reads as the wrong month.
export default function MonthPicker({ compact = false }: { compact?: boolean }) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const month = useAppSelector((s) => s.ui.month);
  const language = useAppSelector((s) => s.ui.language);
  const date = `${month}-15T00:00:00+07:00`;
  const full = formatDate(date, language, { month: 'long', year: 'numeric' });
  const otherYear = month.slice(0, 4) !== vnThisMonth().slice(0, 4);
  const label = compact ? formatDate(date, language, { month: 'short', ...(otherYear && { year: 'numeric' }) }) : full;
  const side = compact ? 30 : 34;
  const segmentSx = { width: side, height: side, borderRadius: '6px', color: 'text.secondary' } as const;

  return (
    <Stack direction="row" sx={{ alignItems: 'center', flexShrink: 0, height: compact ? 32 : 36, border: 1, borderColor: 'border', borderRadius: '8px', bgcolor: 'background.paper' }}>
      <IconButton aria-label={t('month.previous')} onClick={() => dispatch(monthChanged(shiftMonth(month, -1)))} sx={segmentSx}>
        <ChevronLeft size={16} strokeWidth={1.75} aria-hidden />
      </IconButton>
      <Typography
        component="output"
        aria-live="polite"
        title={full}
        sx={{ minWidth: compact ? 0 : 116, px: compact ? 0.25 : 0.5, display: 'block', textAlign: 'center', fontWeight: 500, fontSize: compact ? '0.8125rem' : '0.875rem', whiteSpace: 'nowrap', '&::first-letter': { textTransform: 'uppercase' } }}
      >
        {label}
      </Typography>
      <IconButton aria-label={t('month.next')} onClick={() => dispatch(monthChanged(shiftMonth(month, 1)))} sx={segmentSx}>
        <ChevronRight size={16} strokeWidth={1.75} aria-hidden />
      </IconButton>
    </Stack>
  );
}
