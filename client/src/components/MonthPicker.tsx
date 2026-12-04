import { IconButton, Stack, Typography } from '@mui/material';
import { ChevronLeft, ChevronRight } from '@/components/icons';
import { useTranslation } from 'react-i18next';
import { useAppDispatch, useAppSelector } from '@/app/hooks';
import { monthChanged } from '@/app/uiSlice';
import { visuallyHidden } from '@/features/dashboard/today';
import { formatDate } from '@/i18n/format';

// Two 36px square outlined buttons around the month's name.
const arrowSx = { width: 36, height: 36, border: 1, borderColor: 'rule2', bgcolor: 'background.paper', color: 'ink' } as const;

// "YYYY-MM" plus or minus some months.
function shiftMonth(month: string, delta: number): string {
  const [year = 0, mon = 1] = month.split('-').map(Number);
  const date = new Date(Date.UTC(year, mon - 1 + delta, 1));
  return date.toISOString().slice(0, 7);
}

// ‹ Tháng 11, 2026 › — the month shared by the Today, Month and Ledger pages (uiSlice.month).
// label="hidden": only the arrows show (a page whose heading already names the month); the label stays for screen readers,
// which still hear the new month after a press.
export default function MonthPicker({ label: labelMode = 'shown' }: { label?: 'shown' | 'hidden' }) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const month = useAppSelector((s) => s.ui.month);
  const language = useAppSelector((s) => s.ui.language);
  const label = formatDate(`${month}-15T00:00:00+07:00`, language, { month: 'long', year: 'numeric' });

  return (
    <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
      <IconButton aria-label={t('month.previous')} onClick={() => dispatch(monthChanged(shiftMonth(month, -1)))} sx={arrowSx}>
        <ChevronLeft size={18} strokeWidth={1.75} aria-hidden />
      </IconButton>
      <Typography
        component="output"
        aria-live="polite"
        sx={labelMode === 'hidden' ? visuallyHidden : { minWidth: 128, textAlign: 'center', fontWeight: 600, fontSize: '0.9375rem', whiteSpace: 'nowrap' }}
      >
        {label}
      </Typography>
      <IconButton aria-label={t('month.next')} onClick={() => dispatch(monthChanged(shiftMonth(month, 1)))} sx={arrowSx}>
        <ChevronRight size={18} strokeWidth={1.75} aria-hidden />
      </IconButton>
    </Stack>
  );
}
