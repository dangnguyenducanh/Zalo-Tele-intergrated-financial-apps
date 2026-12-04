import { Alert, Box, Button, Link, Skeleton, Stack, Typography, useMediaQuery, useTheme } from '@mui/material';
import { useId, useRef, type ReactNode, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Link as RouterLink } from 'react-router';
import { useAppSelector } from '@/app/hooks';
import MoneyText from '@/components/MoneyText';
import QuickAdd from '@/components/QuickAdd';
import { useGetDraftsQuery } from '@/features/bot/botApi';
import DraftList from '@/features/bot/DraftList';
import { useGetBudgetsQuery, type Budget } from '@/features/budgets/budgetsApi';
import { categoryName, useGetCategoriesQuery } from '@/features/categories/categoriesApi';
import { formatNumber } from '@/features/transactions/helpers';
import { useGetTransactionsQuery, type Transaction } from '@/features/transactions/transactionsApi';
import { useGetWalletsQuery, type Wallet } from '@/features/wallets/walletsApi';
import { formatDate } from '@/i18n/format';
import { FONT_DISPLAY, moneySx } from '@/theme/theme';
import { vnToday } from '@/utils/vnToday';
import { Dot, SignedMoney, SourceMark } from './bits';
import DayStrip from './DayStrip';
import NoticeBanner from './NoticeBanner';
import { useGetDailyQuery, useGetSummaryQuery, type DayTotal } from './statsApi';
import { clock, dayMonth, plan as makePlan, visuallyHidden, type Plan } from './today';

// "/" = "Hôm nay" (docs/design/highlighter-ledger): what is left to spend this month and per day, a strip of the month's
// days against an even plan, the composer, the drafts waiting for OK, today's entries and Copilot's latest note; on a
// desktop a side column with the month's category limits and the wallets.
// A chat or another device changes the same data and no web mutation tag covers it (BUG-046), so every query the page
// shows also asks again each time the page opens and when the tab regains focus. The cached numbers stay on screen
// until the new ones arrive. One options object for all of them: a new query cannot be left out by mistake.
const FRESH = { refetchOnMountOrArgChange: true, refetchOnFocus: true } as const;

export default function DashboardPage() {
  const { t } = useTranslation('dashboard');
  const theme = useTheme();
  const wide = useMediaQuery(theme.breakpoints.up('md'), { noSsr: true }); // the side column
  const phone = !useMediaQuery(theme.breakpoints.up('sm'), { noSsr: true });
  const today = vnToday();
  const month = today.slice(0, 7);
  const summary = useGetSummaryQuery(month, FRESH);
  const daily = useGetDailyQuery(month, FRESH);
  const budgets = useGetBudgetsQuery(month, FRESH);
  const wallets = useGetWalletsQuery({ includeArchived: true }, FRESH); // the same cached request as QuickAdd and the drafts
  const todays = useGetTransactionsQuery({ status: 'confirmed', from: today, to: today, limit: 100 }, FRESH); // newest first; the API's largest page
  const drafts = useGetDraftsQuery(undefined, FRESH);
  // Every query whose numbers the page shows: one failure shows the error and Retry reloads them all, so a failed
  // request never reads as a real 0 ₫ or an empty list.
  const queries = [summary, daily, budgets, wallets, todays, drafts];
  const failed = queries.some((query) => query.isError);
  const todayHeading = useRef<HTMLHeadingElement>(null);

  const overall = budgets.currentData?.find((budget) => budget.categoryId === null);
  const plan = summary.currentData && budgets.currentData ? makePlan(today, overall?.limit ?? null, summary.currentData.expense) : null;

  return (
    <>
      <title>{`${t('title')} · ${t('common:appName')}`}</title>
      <Box component="h1" sx={visuallyHidden}>
        {t('title')}
      </Box>
      {failed && (
        <Alert severity="error" action={<Button onClick={() => queries.forEach((query) => void query.refetch())}>{t('retry')}</Button>} sx={{ mb: 3 }}>
          {t('loadError')}
        </Alert>
      )}
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'minmax(0, 1fr) 316px' }, columnGap: 8, alignItems: 'start' }}>
        <Box sx={{ minWidth: 0 }}>
          {plan ? (
            <Hero plan={plan} today={today} days={daily.currentData} phone={phone} />
          ) : (
            !failed && <Skeleton variant="rounded" height={phone ? 330 : 360} aria-label={t('common:loading')} />
          )}
          <QuickAdd />
          <DraftList onEmpty={() => todayHeading.current?.focus()} />
          <TodayList headingRef={todayHeading} transactions={todays.currentData?.items} count={todays.currentData?.total} total={daily.currentData?.find((row) => row.date === today)?.expense} wide={wide} />
          <NoticeBanner />
        </Box>
        {wide && (
          <Box component="aside" sx={{ pt: 0.75, minWidth: 0 }}>
            <MonthBudgets budgets={budgets.currentData} plan={plan} month={month} />
            <Wallets wallets={wallets.currentData} />
          </Box>
        )}
      </Box>
    </>
  );
}

// Section heading: Bricolage, with a 1.5px ink rule under it and an aside on the right.
function SectionHead({ id, children, aside, level = 2, headingRef }: { id: string; children: ReactNode; aside?: ReactNode; level?: 2 | 3; headingRef?: RefObject<HTMLHeadingElement | null> }) {
  return (
    <Stack direction="row" sx={{ alignItems: 'baseline', justifyContent: 'space-between', gap: 1.5, pb: level === 2 ? 1.375 : 1.25, borderBottom: '1.5px solid', borderColor: 'ink' }}>
      <Typography
        id={id}
        ref={headingRef}
        component={level === 2 ? 'h2' : 'h3'}
        tabIndex={headingRef ? -1 : undefined}
        sx={{ fontFamily: FONT_DISPLAY, fontWeight: 600, letterSpacing: '-0.015em', lineHeight: 1.2, fontSize: level === 2 ? { xs: '1.25rem', sm: '1.375rem' } : '1.125rem', outline: 'none' }}
      >
        {children}
      </Typography>
      {aside}
    </Stack>
  );
}

// The hero: "Còn được tiêu" and the big figure, the per-day allowance beside it, the day strip and the status line.
// Over the limit it says by how much (never a negative "còn"); without a limit it shows the month's spending and a link
// to set one.
function Hero({ plan, today, days, phone }: { plan: Plan; today: string; days?: DayTotal[]; phone: boolean }) {
  const { t } = useTranslation('dashboard');
  const language = useAppSelector((s) => s.ui.language);
  const { left, limit, perDay, spent, planToDate } = plan;
  const over = left !== null && left < 0;
  const figure = left === null ? spent : Math.abs(left);
  const digits = formatNumber(figure, language);
  const date = formatDate(`${today}T12:00:00+07:00`, language, { weekday: 'long', day: '2-digit', month: '2-digit' });
  const longMonth = formatDate(`${today}T12:00:00+07:00`, language, { month: 'long' });
  const monthName = language === 'vi' ? longMonth.toLocaleLowerCase('vi') : longMonth; // mid-sentence: "tháng 11"
  const end = dayMonth(`${today.slice(0, 8)}${plan.daysInMonth}T12:00:00+07:00`, language);
  const label = left === null ? t('hero.spent') : over ? t('hero.over') : t('hero.left');
  // A 14-digit figure still fits one line: the font shrinks with the column (a digit is about 0.55 em of Bricolage).
  const fit = `${(170 / (digits.length + 1)).toFixed(2)}cqi`;

  return (
    <Box component="section" aria-label={label}>
      <Typography sx={{ fontSize: { xs: '0.875rem', sm: '0.90625rem' }, color: 'text.secondary', mb: { xs: 1.25, sm: 1.75 } }}>
        {plan.daysAfter > 0 ? t('eyebrow', { date, month: monthName, count: plan.daysAfter }) : t('eyebrowLast', { date, month: monthName })}
      </Typography>
      <Box sx={{ containerType: 'inline-size' }}>
        <Stack direction={{ xs: 'column', sm: 'row' }} sx={{ alignItems: { xs: 'flex-start', sm: 'flex-end' }, columnGap: 6, rowGap: 1.5, flexWrap: 'wrap' }}>
          <Box sx={{ minWidth: 0, maxWidth: '100%' }}>
            <Typography sx={{ fontSize: '0.9375rem', color: 'text.secondary', fontWeight: 500 }}>{label}</Typography>
            <Typography
              component="p"
              sx={{
                fontFamily: FONT_DISPLAY,
                fontWeight: 500,
                lineHeight: 1,
                letterSpacing: '-0.045em',
                whiteSpace: 'nowrap',
                mt: 0.75,
                fontSize: { xs: `min(60px, ${fit})`, sm: `min(88px, ${fit})` },
                color: over ? 'spend' : 'ink',
              }}
            >
              {digits}
              <Box component="span" sx={{ fontSize: '0.5em', letterSpacing: 0, ml: '0.12em', verticalAlign: '0.62em', color: over ? 'spend' : 'text.secondary' }}>
                ₫
              </Box>
            </Typography>
          </Box>
          {perDay !== null && (
            <Box sx={{ pb: { sm: 1.25 } }}>
              <Box sx={{ ...moneySx, display: 'block', fontSize: { xs: '1.5rem', sm: '1.875rem' }, lineHeight: 1.1, letterSpacing: '-0.04em' }}>
                <MoneyText amount={perDay} />
              </Box>
              <Typography component="span" sx={{ fontSize: '0.875rem', color: 'text.secondary' }}>
                {plan.daysAfter > 0 ? t('hero.perDay', { end }) : t('hero.forToday')}
              </Typography>
            </Box>
          )}
          {limit === null && (
            <Link component={RouterLink} to="/month" sx={{ pb: { sm: 1.25 } }}>
              {t('hero.setLimit')}
            </Link>
          )}
        </Stack>
      </Box>
      {days && <DayStrip days={days} plan={plan} phone={phone} />}
      {limit !== null && planToDate !== null && (
        <Typography
          component="p"
          sx={{ mt: 2.5, pt: 1.75, borderTop: 1, borderColor: 'rule', fontSize: { xs: '0.875rem', sm: '0.9375rem' }, color: 'text.secondary', display: 'flex', flexWrap: 'wrap', columnGap: 2.25, '& b': { color: 'ink', fontWeight: 600 } }}
        >
          <span>
            {t('status.spent')}{' '}
            <b>
              <MoneyText amount={spent} />
            </b>{' '}
            / <MoneyText amount={limit} />
          </span>
          <span>
            {t(spent > planToDate ? 'status.overPlan' : 'status.underPlan')}{' '}
            <b>
              <MoneyText amount={Math.abs(spent - planToDate)} />
            </b>
          </span>
        </Typography>
      )}
    </Box>
  );
}

// Today's confirmed entries: time | note | category · wallet | source | amount on a desktop, two lines on a phone.
// `transactions` is undefined until it loads (or when the request failed: the page shows the error and Retry).
function TodayList({ headingRef, transactions, count, total, wide }: { headingRef: RefObject<HTMLHeadingElement | null>; transactions?: Transaction[]; count?: number; total?: number; wide: boolean }) {
  const { t } = useTranslation('dashboard');
  const language = useAppSelector((s) => s.ui.language);
  const { data: categories = [] } = useGetCategoriesQuery();
  const { data: wallets = [] } = useGetWalletsQuery({ includeArchived: true });
  const titleId = useId();

  return (
    <Box component="section" aria-labelledby={titleId} sx={{ mt: { xs: 5, md: 6.5 } }}>
      <SectionHead
        id={titleId}
        headingRef={headingRef}
        aside={
          total !== undefined && (
            <Box sx={{ fontSize: '0.90625rem' }}>
              <Box component="span" sx={visuallyHidden}>
                {t('today.total')}{' '}
              </Box>
              <MoneyText amount={-total} flow="out" />
            </Box>
          )
        }
      >
        {t('today.title')}
      </SectionHead>
      {transactions?.length === 0 && <Typography sx={{ color: 'text.secondary', py: 1.75 }}>{t('today.empty')}</Typography>}
      {transactions && transactions.length > 0 && (
        <Box component="ul" aria-labelledby={titleId} sx={{ listStyle: 'none', m: 0, p: 0 }}>
          {transactions.map((transaction) => {
            const category = categories.find((c) => c.id === transaction.categoryId);
            const categoryLabel = category ? categoryName(category, language) : '';
            const wallet = wallets.find((w) => w.id === transaction.walletId)?.name ?? '';
            const meta = [categoryLabel, wallet].filter(Boolean).join(' · ');
            const note = transaction.note || categoryLabel;
            const time = clock(transaction.occurredAt, language);
            const amount = (
              <Box sx={{ textAlign: 'right', fontSize: '0.96875rem' }}>
                <SignedMoney type={transaction.type} amount={transaction.amount} />
              </Box>
            );
            return wide ? (
              <Box
                component="li"
                key={transaction.id}
                sx={{ display: 'grid', gridTemplateColumns: '46px minmax(0, 1fr) minmax(0, 170px) 96px auto', alignItems: 'center', columnGap: 2, py: 1.625, borderBottom: 1, borderColor: 'rule' }}
              >
                <Box component="span" sx={{ ...moneySx, fontSize: '0.8125rem', color: 'ink3' }}>
                  {time}
                </Box>
                <Box component="span" sx={{ fontWeight: 600, overflowWrap: 'anywhere', minWidth: 0 }}>
                  {note}
                </Box>
                <Stack component="span" direction="row" sx={{ alignItems: 'center', gap: 1, fontSize: '0.875rem', color: 'text.secondary', minWidth: 0 }}>
                  <Dot color={category?.color} />
                  <Box component="span" sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {meta}
                  </Box>
                </Stack>
                <SourceMark source={transaction.source} named />
                {amount}
              </Box>
            ) : (
              <Box
                component="li"
                key={transaction.id}
                sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', columnGap: 1.5, rowGap: 0.5, py: 1.5, borderBottom: 1, borderColor: 'rule' }}
              >
                <Box component="span" sx={{ fontWeight: 600, fontSize: '0.96875rem', overflowWrap: 'anywhere' }}>
                  {note}
                </Box>
                {amount}
                <Stack component="span" direction="row" sx={{ gridColumn: 1, alignItems: 'center', gap: 0.75, flexWrap: 'wrap', fontSize: '0.84375rem', color: 'text.secondary' }}>
                  <Dot color={category?.color} />
                  <span>{[meta, time].filter(Boolean).join(' · ')} ·</span>
                  <SourceMark source={transaction.source} />
                </Stack>
              </Box>
            );
          })}
        </Box>
      )}
      {transactions && count !== undefined && count > transactions.length && (
        <Link component={RouterLink} to={`/transactions?from=${vnToday()}&to=${vnToday()}`} sx={{ display: 'inline-block', mt: 1.5 }}>
          {t('today.seeAll', { count })}
        </Link>
      )}
    </Box>
  );
}

// "Tháng 11": the month's four category limits closest to (or past) their end, each with a 5px bar and a tick where an
// even pace would be today.
function MonthBudgets({ budgets, plan, month }: { budgets?: Budget[]; plan: Plan | null; month: string }) {
  const { t } = useTranslation('dashboard');
  const language = useAppSelector((s) => s.ui.language);
  const { data: categories = [] } = useGetCategoriesQuery();
  const titleId = useId();
  if (!budgets) return null;
  const rows = budgets
    .filter((budget) => budget.categoryId)
    .sort((a, b) => b.spent / b.limit - a.spent / a.limit)
    .slice(0, 4);
  const title = formatDate(`${month}-15T12:00:00+07:00`, language, { month: 'long' });
  const pace = plan ? (plan.day / plan.daysInMonth) * 100 : null;

  return (
    <Box component="section" aria-labelledby={titleId}>
      <SectionHead
        id={titleId}
        level={3}
        aside={
          <Link component={RouterLink} to="/month" sx={{ fontSize: '0.875rem' }}>
            {t('side.seeMonth')}
          </Link>
        }
      >
        {title.charAt(0).toUpperCase() + title.slice(1)}
      </SectionHead>
      {rows.length === 0 && <Typography sx={{ color: 'text.secondary', py: 1.5, fontSize: '0.875rem' }}>{t('side.noBudgets')}</Typography>}
      <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
        {rows.map((budget) => {
          const category = categories.find((c) => c.id === budget.categoryId);
          const over = budget.spent > budget.limit;
          return (
            <Box component="li" key={budget.id} sx={{ py: 1.5, borderBottom: 1, borderColor: 'rule' }}>
              <Stack direction="row" sx={{ justifyContent: 'space-between', alignItems: 'baseline', gap: 1.25, fontSize: '0.90625rem' }}>
                <Stack component="span" direction="row" sx={{ alignItems: 'center', gap: 1, fontWeight: 500, minWidth: 0, overflowWrap: 'anywhere' }}>
                  <Dot color={category?.color} />
                  {category ? categoryName(category, language) : ''}
                </Stack>
                <Box component="span" sx={{ fontSize: '0.875rem', whiteSpace: 'nowrap', color: over ? 'spend' : 'text.secondary', fontWeight: over ? 700 : 400 }}>
                  {over ? t('side.over') : t('side.left')} <MoneyText amount={Math.abs(budget.limit - budget.spent)} />
                </Box>
              </Stack>
              <Box aria-hidden sx={{ position: 'relative', height: 5, bgcolor: 'track', mt: 1.125, borderRadius: '1px' }}>
                <Box sx={{ position: 'absolute', inset: '0 auto 0 0', width: `${Math.min(100, (budget.spent / budget.limit) * 100)}%`, bgcolor: over ? 'spend' : 'ink', borderRadius: '1px' }} />
                {pace !== null && !over && <Box sx={{ position: 'absolute', top: -3, bottom: -3, width: '1.5px', left: `${pace}%`, bgcolor: 'ink3' }} />}
              </Box>
            </Box>
          );
        })}
      </Box>
    </Box>
  );
}

// "Trong ví": the total of the active wallets and one row each; a credit card says "dư nợ" and its debt shows in red.
function Wallets({ wallets }: { wallets?: Wallet[] }) {
  const { t } = useTranslation('dashboard');
  const titleId = useId();
  if (!wallets) return null; // no wallets loaded, no total: never a made-up 0 ₫
  const active = wallets.filter((wallet) => !wallet.archived);
  return (
    <Box component="section" aria-labelledby={titleId} sx={{ mt: 5 }}>
      <SectionHead
        id={titleId}
        level={3}
        aside={
          <Link component={RouterLink} to="/wallets" sx={{ fontSize: '0.875rem' }}>
            {t('side.walletsLink')}
          </Link>
        }
      >
        {t('side.wallets')}
      </SectionHead>
      <Box sx={{ ...moneySx, fontSize: '1.875rem', letterSpacing: '-0.04em', mt: 2, mb: 1 }}>
        <MoneyText amount={active.reduce((sum, wallet) => sum + wallet.balance, 0)} />
      </Box>
      <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
        {active.map((wallet) => (
          <Stack component="li" key={wallet.id} direction="row" sx={{ justifyContent: 'space-between', gap: 1.5, py: 1.25, borderBottom: 1, borderColor: 'rule', fontSize: '0.90625rem' }}>
            <Box component="span" sx={{ overflowWrap: 'anywhere', minWidth: 0 }}>
              {wallet.name}
              {wallet.type === 'credit' && (
                <Box component="span" sx={{ color: 'ink3' }}>
                  {' '}
                  · {t('side.debt')}
                </Box>
              )}
            </Box>
            <Box component="span" sx={{ color: wallet.type === 'credit' && wallet.balance < 0 ? 'spend' : 'ink' }}>
              <MoneyText amount={wallet.balance} />
            </Box>
          </Stack>
        ))}
      </Box>
    </Box>
  );
}
