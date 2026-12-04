import { Alert, Box, Button, InputAdornment, Link, Skeleton, Stack, Table, TableBody, TableCell, TableHead, TableRow, TextField, Typography } from '@mui/material';
import RefreshCw from 'lucide-react/icons/refresh-cw';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link as RouterLink } from 'react-router';
import { errorMessage } from '@/i18n/errors';
import { formatDate } from '@/i18n/format';
import type { Language } from '@/types/api';
import { FONT_MONO } from '@/theme/theme';
import { useGetErrorsQuery, type ErrorGroup } from './adminApi';
import { Figures, PageHeader, SectionHeading } from './ledger';
import { tableWrapperSx } from './tableSx';

// /admin/errors (docs/05 §5.12.3): failed requests grouped by status + reason, and degraded spans (the request answered, a part failed) by node + reason, over a time range
// (default the last 24 h). Three figures on top as a ruled strip. Each group links to the traces list with its filter in the URL.
const RANGES = { '24h': 24, '7d': 7 * 24, '30d': 30 * 24 } as const; // hours
type Range = keyof typeof RANGES;

// 24 h is the API's own default (nothing sent); a longer range is sent as `from`, worked out when it is picked or refreshed so the query argument stays the same between renders.
const fromOf = (range: Range): string | undefined => (range === '24h' ? undefined : new Date(Date.now() - RANGES[range] * 3_600_000).toISOString());

// 2026-12-01: the Vietnam day of a moment, the form the traces filter takes for `from` and `to`.
const vnDay = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));

export default function ErrorsPage() {
  const { t, i18n } = useTranslation('monitoring');
  const [pick, setPick] = useState<{ range: Range; from: string | undefined }>({ range: '24h', from: undefined });
  const { data, isError, isFetching, refetch } = useGetErrorsQuery(pick.from ? { from: pick.from } : {}, { refetchOnMountOrArgChange: true }); // new traces arrive all the time: opening the page, or going back to a range seen before, asks again
  const language = i18n.language as Language;

  function choose(range: Range) {
    setPick({ range, from: fromOf(range) });
  }
  function refresh() {
    const next = { range: pick.range, from: fromOf(pick.range) };
    setPick(next);
    if (!next.from) void refetch(); // the same argument again would not ask again (BUG-015)
  }

  return (
    <>
      <title>{`${t('errors.title')} · ${t('common:appName')}`}</title>
      <PageHeader title={t('errors.title')} intro={t('errors.intro')}>
        <TextField
          select
          size="small"
          value={pick.range}
          onChange={(event) => choose(event.target.value as Range)}
          slotProps={{
            select: { native: true },
            htmlInput: { 'aria-label': t('errors.range.label') },
            input: {
              startAdornment: (
                <InputAdornment position="start" sx={{ mr: 0.5, '&, & p': { color: 'text.primary', whiteSpace: 'nowrap' } }}>
                  {`${t('errors.range.label')}:`}
                </InputAdornment>
              ),
            },
          }}
          sx={{ '& select': { fontWeight: 600 } }}
        >
          {(Object.keys(RANGES) as Range[]).map((key) => (
            <option key={key} value={key}>
              {t(`errors.range.${key}`)}
            </option>
          ))}
        </TextField>
        <Button variant="outlined" loading={isFetching && !!data} loadingPosition="start" startIcon={<RefreshCw size={16} aria-hidden />} onClick={refresh}>
          {t('refresh')}
        </Button>
      </PageHeader>

      {isError ? (
        <Alert
          severity="error"
          action={
            <Button color="inherit" size="small" loading={isFetching} onClick={() => void refetch()}>
              {t('retry')}
            </Button>
          }
        >
          {errorMessage('GENERIC')}
        </Alert>
      ) : !data ? (
        <Skeleton variant="rounded" height={320} aria-label={t('common:loading')} />
      ) : (
        <Stack spacing={5}>
          <Figures
            items={[
              { label: t('errors.cards.errors'), value: data.summary.errors.toLocaleString(language) },
              { label: t('errors.cards.rate'), value: data.summary.errorRate.toLocaleString(language, { style: 'percent', maximumFractionDigits: 1 }) },
              {
                label: t('errors.cards.top'),
                value: data.summary.top ? [data.summary.top.status, data.summary.top.reason].filter(Boolean).join(' · ') : t('errors.cards.topNone'),
                detail: data.summary.top ? t('errors.cards.topCount', { count: data.summary.top.count }) : undefined,
              },
            ]}
          />
          {data.failed.length === 0 && data.degraded.length === 0 ? (
            <Alert severity="success">{t('errors.none')}</Alert>
          ) : (
            <>
              <Groups kind="failed" groups={data.failed} from={data.from} to={data.to} language={language} />
              <Groups kind="degraded" groups={data.degraded} from={data.from} to={data.to} language={language} />
            </>
          )}
        </Stack>
      )}
    </>
  );
}

// One table: a group a row, the cause, how often, first and last seen, the channels, and "Xem trace / See traces". A failed group sends `status` + `reason` to the traces list, a degraded
// group `node` + `reason`, both with the range as days (Vietnam time): the list takes days.
function Groups({ kind, groups, from, to, language }: { kind: 'failed' | 'degraded'; groups: ErrorGroup[]; from: string; to: string; language: Language }) {
  const { t } = useTranslation('monitoring');
  const captionId = useId();
  const when = (iso: string) => formatDate(iso, language, { dateStyle: 'short', timeStyle: 'medium' });
  const cause = (group: ErrorGroup) => [kind === 'failed' ? group.status : group.node, group.reason].filter(Boolean).join(' · ');
  function link(group: ErrorGroup) {
    const query = new URLSearchParams(kind === 'failed' ? { status: group.status ?? '' } : { node: group.node ?? '' });
    if (group.reason) query.set('reason', group.reason);
    query.set('from', vnDay(from));
    query.set('to', vnDay(to));
    return `/admin/traces?${query}`;
  }
  return (
    <Box>
      <SectionHeading>{t(`errors.${kind}.title`)}</SectionHeading>
      <Typography variant="body2" sx={{ color: 'text.secondary', mt: 1 }}>
        {t(`errors.${kind}.intro`)}
      </Typography>
      <Box role="region" aria-labelledby={captionId} tabIndex={0} sx={tableWrapperSx}>
        <Table size="small">
          <caption id={captionId} style={{ captionSide: 'top', textAlign: 'start', padding: '8px 0', fontSize: '0.8125rem' }}>
            {t(`errors.${kind}.caption`, { count: groups.length })}
          </caption>
          <TableHead>
            <TableRow>
              <TableCell>{t('errors.columns.cause')}</TableCell>
              <TableCell align="right">{t('errors.columns.count')}</TableCell>
              <TableCell>{t('errors.columns.firstSeen')}</TableCell>
              <TableCell>{t('errors.columns.lastSeen')}</TableCell>
              <TableCell>{t('errors.columns.channels')}</TableCell>
              <TableCell>{t('errors.columns.traces')}</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {groups.length === 0 && (
              <TableRow>
                <TableCell colSpan={6}>{t(`errors.${kind}.empty`)}</TableCell>
              </TableRow>
            )}
            {groups.map((group) => (
              <TableRow key={cause(group)}>
                <TableCell component="th" scope="row" sx={{ overflowWrap: 'anywhere', maxWidth: 360, fontFamily: FONT_MONO, fontSize: '0.8125rem', fontWeight: 500 }}>
                  {cause(group)}
                </TableCell>
                <TableCell data-label={t('errors.columns.count')} align="right" sx={{ fontFamily: FONT_MONO, fontWeight: 500 }}>
                  {group.count.toLocaleString(language)}
                </TableCell>
                <TableCell data-label={t('errors.columns.firstSeen')} sx={{ whiteSpace: 'nowrap', color: 'text.secondary' }}>
                  {when(group.firstSeen)}
                </TableCell>
                <TableCell data-label={t('errors.columns.lastSeen')} sx={{ whiteSpace: 'nowrap', color: 'text.secondary' }}>
                  {when(group.lastSeen)}
                </TableCell>
                <TableCell data-label={t('errors.columns.channels')}>{group.channels.map((channel) => t(`traces.channels.${channel}`, { defaultValue: channel })).join(', ') || t('traces.none')}</TableCell>
                <TableCell sx={{ whiteSpace: 'nowrap' }}>
                  <Link component={RouterLink} to={link(group)} aria-label={`${t('errors.seeTraces')}: ${cause(group)}`}>
                    {t('errors.seeTraces')}
                  </Link>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Box>
    </Box>
  );
}
