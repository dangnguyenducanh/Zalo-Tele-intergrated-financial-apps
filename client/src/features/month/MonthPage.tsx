import { Alert, Box, Button, Skeleton, Stack, Typography } from '@mui/material';
import Plus from 'lucide-react/icons/plus';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppDispatch, useAppSelector } from '@/app/hooks';
import { showSnackbar } from '@/app/uiSlice';
import MonthPicker from '@/components/MonthPicker';
import BudgetDialog from '@/features/budgets/BudgetDialog';
import { useCopyBudgetsMutation, useGetBudgetsQuery } from '@/features/budgets/budgetsApi';
import { apiErrorMessage } from '@/features/categories/helpers';
import { sameDays, sumDays } from '@/features/dashboard/sameDays';
import { useGetByCategoryQuery, useGetDailyQuery, useGetSummaryQuery, type DayTotal } from '@/features/dashboard/statsApi';
import { previousMonth } from '@/features/dashboard/weekly';
import { signedMoney } from '@/features/transactions/helpers';
import { formatMoney } from '@/i18n/format';
import { displaySx, moneySx } from '@/theme/theme';
import { vnToday } from '@/utils/vnToday';
import BudgetTable from './BudgetTable';
import MonthChart from './MonthChart';
import { daysInMonth, monthParts } from './monthMath';

// The bots change transactions and budgets too: ask again when the page opens and when the tab comes back (BUG-004, BUG-046).
const FRESH = { refetchOnMountOrArgChange: true, refetchOnFocus: true } as const;

// /month "Tháng" (Highlighter ledger): the month in one sentence, its three figures, the running-total chart with the
// projection, and the limits by category edited in place. It replaces /budgets and the dashboard's charts.
export default function MonthPage() {
  const { t } = useTranslation('month');
  const dispatch = useAppDispatch();
  const month = useAppSelector((s) => s.ui.month);
  const language = useAppSelector((s) => s.ui.language);
  const before = previousMonth(month);
  // currentData, not data: data can still be the previous month's answer while this one loads.
  const summaryQuery = useGetSummaryQuery(month, FRESH);
  const dailyQuery = useGetDailyQuery(month, FRESH);
  const previousQuery = useGetDailyQuery(before, FRESH);
  const byCategoryQuery = useGetByCategoryQuery(month, FRESH);
  const budgetsQuery = useGetBudgetsQuery(month, FRESH);
  const queries = [summaryQuery, dailyQuery, previousQuery, byCategoryQuery, budgetsQuery];
  const { currentData: summary } = summaryQuery;
  const { currentData: daily } = dailyQuery;
  const { currentData: previousDaily } = previousQuery;
  const { currentData: byCategory } = byCategoryQuery;
  const { currentData: budgets } = budgetsQuery;
  const [copyBudgets, copying] = useCopyBudgetsMutation();
  const [adding, setAdding] = useState(false);
  const parts = monthParts(month, language);
  const today = vnToday();
  const money = (amount: number) => formatMoney(amount, language);

  async function copyLastMonth() {
    try {
      const { created } = await copyBudgets({ from: before, to: month }).unwrap();
      const message = created > 0 ? t('budgets:copied', { count: created }) : t('budgets:nothingToCopy');
      dispatch(showSnackbar({ message, severity: created > 0 ? 'success' : 'info' }));
    } catch (error) {
      dispatch(showSnackbar({ message: apiErrorMessage(error), severity: 'error' }));
    }
  }

  let body;
  if (queries.some((q) => q.isError)) {
    // One message for the page and never ₫0 for what did not load (BUG-022); Retry really asks again (BUG-015).
    body = (
      <Alert
        severity="error"
        sx={{ mt: 3 }}
        action={
          <Button color="inherit" onClick={() => queries.forEach((q) => void q.refetch())}>
            {t('retry')}
          </Button>
        }
      >
        {t('loadError')}
      </Alert>
    );
  } else if (!summary || !daily || !previousDaily || !byCategory || !budgets) {
    body = (
      <Box role="status" aria-label={t('common:loading')} sx={{ mt: 3.25 }}>
        <Skeleton variant="text" sx={{ fontSize: 32, maxWidth: 640 }} />
        <Skeleton variant="rectangular" height={64} sx={{ mt: 2.75, maxWidth: 760 }} />
        <Skeleton variant="rectangular" height={280} sx={{ mt: 5 }} />
      </Box>
    );
  } else {
    const empty = summary.income === 0 && summary.expense === 0;
    body = (
      <>
        <Lead month={month} today={today} parts={parts} empty={empty} days={daily} previousDays={previousDaily} money={money} />
        {!empty && (
          <>
            <Box component="dl" sx={{ display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, flexWrap: 'wrap', m: 0, mt: 2.75, maxWidth: 760, borderTop: 1, borderBottom: 1, borderColor: 'rule' }}>
              <Figure label={t('figures.income')} value={signedMoney('income', summary.income, language)} color="income" />
              <Figure label={t('figures.expense')} value={signedMoney('expense', summary.expense, language)} color="spend" />
              <Figure label={t('figures.net')} value={money(summary.net)} color={summary.net < 0 ? 'spend' : undefined} />
            </Box>
            <MonthChart month={month} today={today} days={daily} previousDays={previousDaily} limit={summary.budget?.limit ?? null} />
          </>
        )}
        <BudgetTable
          month={month}
          paceAt={today.startsWith(month) ? Number(today.slice(8, 10)) / daysInMonth(month) : null}
          budgets={budgets}
          byCategory={byCategory}
          totalSpent={summary.expense}
        />
      </>
    );
  }

  return (
    <>
      <title>{`${t('heading', parts)} · ${t('common:appName')}`}</title>
      <Stack direction="row" useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', gap: 1.75 }}>
        <Typography variant="h1" sx={{ ...displaySx, fontSize: { xs: 32, md: 40 }, lineHeight: 1.1 }}>
          {t('heading', parts)}
        </Typography>
        {/* the h1 already names the month: only the arrows show */}
        <MonthPicker label="hidden" />
        <Stack direction="row" useFlexGap sx={{ gap: 1.25, ml: { sm: 'auto' }, flexWrap: 'wrap' }}>
          <Button variant="outlined" loading={copying.isLoading} onClick={() => void copyLastMonth()}>
            {t('copy', monthParts(before, language))}
          </Button>
          <Button variant="contained" startIcon={<Plus size={16} strokeWidth={1.75} aria-hidden />} onClick={() => setAdding(true)}>
            {t('add')}
          </Button>
        </Stack>
      </Stack>
      {body}
      {adding && <BudgetDialog month={month} taken={budgets?.map((b) => b.categoryId) ?? []} onClose={() => setAdding(false)} />}
    </>
  );
}

// One figure of the strip: label above, the amount in mono below. Cells are split by hairlines, not boxed; on a phone
// they stack as label-left / amount-right lines so a 14-digit amount still fits at 360 px.
function Figure({ label, value, color }: { label: string; value: string; color?: 'income' | 'spend' }) {
  return (
    <Box
      sx={{
        flex: '1 0 auto',
        display: { xs: 'flex', sm: 'block' },
        justifyContent: 'space-between',
        alignItems: 'baseline',
        gap: 2,
        py: 1.5,
        px: { sm: 2.25 },
        '&:first-of-type': { pl: 0 },
        '& + &': { borderTop: { xs: 1, sm: 0 }, borderLeft: { xs: 0, sm: 1 }, borderColor: 'rule' },
      }}
    >
      <Typography component="dt" sx={{ fontSize: 13.5, color: 'ink3' }}>
        {label}
      </Typography>
      <Typography component="dd" sx={{ ...moneySx, m: 0, fontSize: { xs: 18, sm: 22 }, lineHeight: 1.3, letterSpacing: '-0.03em', whiteSpace: 'nowrap', color }}>
        {value}
      </Typography>
    </Box>
  );
}

type LeadProps = {
  month: string;
  today: string;
  parts: ReturnType<typeof monthParts>;
  empty: boolean;
  days: DayTotal[];
  previousDays: DayTotal[];
  money: (amount: number) => string;
};

// "Đến hôm nay bạn đã chi 4.820.000 ₫, nhiều hơn cùng kỳ tháng trước 270.000 ₫ (6%)." The current month compares the
// same days (sameDays, the rule the assistant uses too), any other month whole against whole.
function Lead({ month, today, parts, empty, days, previousDays, money }: LeadProps) {
  const { t } = useTranslation('month');
  const range = sameDays(month, today);
  const now = sumDays(days, 'expense', range.current);
  const then = sumDays(previousDays, 'expense', range.previous);
  const diff = now - then;
  const kind = today.startsWith(month) ? 'SameDays' : 'Whole';
  const sentence = empty
    ? t('lead.empty', parts)
    : t('lead.sentence', {
        start: t(kind === 'SameDays' ? 'lead.soFar' : 'lead.whole', { ...parts, amount: money(now) }),
        compare: t(`lead.${diff > 0 ? 'more' : diff < 0 ? 'less' : 'same'}${kind}`, { diff: money(Math.abs(diff)) }),
        percent: diff !== 0 && then > 0 ? t('lead.percent', { percent: Math.round((Math.abs(diff) * 100) / then) }) : '',
      });
  return (
    <Typography sx={{ ...displaySx, fontWeight: 500, fontSize: { xs: 24, md: 32 }, lineHeight: 1.18, letterSpacing: '-0.025em', maxWidth: '24em', mt: 3.25 }}>
      {sentence}
    </Typography>
  );
}
