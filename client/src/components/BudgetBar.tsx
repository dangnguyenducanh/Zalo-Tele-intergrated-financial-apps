import { Box, useTheme } from '@mui/material';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppSelector } from '@/app/hooks';
import { budgetLevel, type BudgetLevel } from '@/features/budgets/budgetsApi';
import { formatMoney } from '@/i18n/format';
import { visuallyHidden } from './a11y';
import MoneyText from './MoneyText';
import { expectedByToday, monthPace } from './monthPace';

type Props = {
  label: string; // the bar's accessible name: the category or "all spending"
  spent: number; // whole VND
  limit: number; // whole VND, at least 1
  month?: string; // "YYYY-MM": with it the bar carries the pace tick, the share of that month already gone (today in Vietnam)
  today?: string; // "YYYY-MM-DD", for a test or a preview; pages leave it out
  thin?: boolean; // 4 px instead of 8, for a row in a list
  showScale?: boolean; // the line under the bar: "Đã dùng 80%", the pace label under the tick, the limit
};

// A budget bar (docs/02 §2.16, docs/05 §5.5): an 8 px bar (4 px thin) on the track. The fill is the accent below 80 %, amber from
// 80 % up to the limit, red above it; the level is the one rule of budgetLevel(), so the bar, the Budgets page, the dashboard and the
// bot agree. The fill stops at the end of the track however far over the limit the spending is.
// The value is always also text: a screen reader hears the percent and the amounts (aria-valuetext), the pace tick is described in
// words, and `showScale` writes the same for everybody else. Pages that do not use the scale show the amounts themselves.
//
//   <BudgetBar label="Ăn uống" spent={4_820_000} limit={6_000_000} month="2026-11" showScale />
export default function BudgetBar({ label, spent, limit, month, today, thin = false, showScale = false }: Props) {
  const { t } = useTranslation();
  const theme = useTheme();
  const language = useAppSelector((s) => s.ui.language);
  const paceId = useId();
  const level = budgetLevel({ spent, limit });
  const percent = limit > 0 ? (spent / limit) * 100 : 0;
  const rounded = Math.round(percent);
  const pace = month ? monthPace(month, today) : null;
  const tone: Record<BudgetLevel, string> = { ok: theme.palette.primary.main, warn: theme.palette.warnBar, over: theme.palette.error.main };
  const money = (amount: number) => formatMoney(amount, language);
  const trim = (value: number) => `${+value.toFixed(2)}%`; // 66.666… → "66.67%", 80 → "80%"

  return (
    <Box>
      <Box
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.min(rounded, 100)}
        aria-valuetext={t(`budgetBar.${level}`, { percent: rounded, spent: money(spent), limit: money(limit), over: money(Math.max(spent - limit, 0)) })}
        aria-describedby={pace ? paceId : undefined}
        data-level={level}
        sx={{ position: 'relative', height: thin ? 4 : 8, borderRadius: thin ? '2px' : '4px', bgcolor: 'track' }}
      >
        <Box data-part="fill" style={{ width: trim(Math.min(percent, 100)) }} sx={{ position: 'absolute', top: 0, bottom: 0, left: 0, borderRadius: 'inherit', bgcolor: tone[level] }} />
        {pace && <Box data-part="pace" aria-hidden style={{ left: trim(pace.share * 100) }} sx={{ position: 'absolute', top: -5, bottom: -5, width: 2, ml: '-1px', borderRadius: '1px', bgcolor: 'text.primary' }} />}
      </Box>
      {pace && month && (
        <Box id={paceId} sx={visuallyHidden}>
          {t('budgetBar.pace', { day: pace.elapsedDays, days: pace.daysInMonth, amount: money(expectedByToday(limit, month, today)) })}
        </Box>
      )}
      {showScale && (
        <Box sx={{ mt: 1, color: 'ink3', fontSize: '0.75rem', lineHeight: '1rem' }}>
          <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 1.5 }}>
            <span>{t('budgetBar.used', { percent: rounded })}</span>
            <MoneyText amount={limit} />
          </Box>
          {pace && (
            // Under the tick; anchored by its own width, so at either end of the month it stays inside the bar.
            <Box aria-hidden sx={{ position: 'relative', height: 16, mt: 0.25 }}>
              <Box component="span" style={{ left: trim(pace.share * 100), transform: `translateX(-${trim(pace.share * 100)})` }} sx={{ position: 'absolute', whiteSpace: 'nowrap' }}>
                {t('budgetBar.paceLabel')}
              </Box>
            </Box>
          )}
        </Box>
      )}
    </Box>
  );
}
