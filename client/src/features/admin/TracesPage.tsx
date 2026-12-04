import { Alert, Box, Button, Skeleton, Typography, useMediaQuery, useTheme } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { errorMessage } from '@/i18n/errors';
import { formatDate } from '@/i18n/format';
import { ChevronLeft } from '@/components/icons';
import type { Language } from '@/types/api';
import { TRACE_FILTER_KEYS, useGetTracesQuery, type TraceFilters as Filters, type TraceStorage } from './adminApi';
import { PageHeader } from './ledger';
import TraceDetail from './TraceDetail';
import TraceFilters from './TraceFilters';
import TraceList from './TraceList';

// /admin/traces (docs/05 §5.12.2): the filters, then the list (440px, newest first, 20 a page) and the open trace's detail side by side under one ink rule from `md` up; below `md`
// the detail takes the list's place. Filters, page and the open trace are in the URL query string (`id`), so "Xem trace" on /admin/errors is a plain link and a page can be shared
// with another admin.
export default function TracesPage() {
  const { t } = useTranslation('monitoring');
  const [params, setParams] = useSearchParams();
  const wide = useMediaQuery(useTheme().breakpoints.up('md'), { noSsr: true });
  const filters: Filters = Object.fromEntries(TRACE_FILTER_KEYS.flatMap((key) => (params.get(key) ? [[key, params.get(key) as string]] : [])));
  const page = Number(params.get('page')) || 1;
  const id = params.get('id');
  const { data, isError, isFetching, refetch } = useGetTracesQuery({ ...api(filters), page });

  const update = (change: (next: URLSearchParams) => void, replace = false) =>
    setParams(
      (old) => {
        const next = new URLSearchParams(old);
        change(next);
        return next;
      },
      { replace },
    );
  function apply(next: Filters) {
    // The same search again: RTK Query sees the same arguments and would not ask again, so ask explicitly (BUG-015).
    if (page === 1 && JSON.stringify(next) === JSON.stringify(filters)) void refetch();
    update((query) => {
      for (const key of TRACE_FILTER_KEYS) query.delete(key);
      for (const [key, value] of Object.entries(next)) query.set(key, value);
      query.delete('page');
      query.delete('id');
    });
  }

  const showList = wide || !id;
  const showDetail = id !== null;
  return (
    <>
      <title>{`${t('traces.title')} · ${t('common:appName')}`}</title>
      <PageHeader title={t('traces.title')} intro={t('traces.intro')}>
        {data && <StorageLine storage={data.storage} />}
      </PageHeader>
      <TraceFilters key={JSON.stringify(filters)} filters={filters} onApply={apply} onClear={() => setParams({})} />
      <Box sx={{ display: 'grid', alignItems: 'start', borderTop: '1.5px solid', borderColor: 'ink', gridTemplateColumns: wide ? '440px minmax(0, 1fr)' : 'minmax(0, 1fr)' }}>
        {showList && (
          <Box sx={{ minWidth: 0, ...(wide && { borderRight: 1, borderColor: 'rule', alignSelf: 'stretch' }) }}>
            {isError ? (
              <Alert
                severity="error"
                sx={{ mt: 2, mr: wide ? 2 : 0 }}
                action={
                  <Button color="inherit" size="small" loading={isFetching} onClick={() => void refetch()}>
                    {t('retry')}
                  </Button>
                }
              >
                {errorMessage('GENERIC')}
              </Alert>
            ) : data ? (
              <TraceList
                data={data}
                selectedId={id}
                page={page}
                onOpen={(open) => update((query) => query.set('id', open))}
                onPage={(next) => update((query) => (next === 1 ? query.delete('page') : query.set('page', String(next))))}
              />
            ) : (
              <Skeleton variant="rounded" height={320} aria-label={t('common:loading')} sx={{ mt: 2, mr: wide ? 2 : 0 }} />
            )}
          </Box>
        )}
        {(showDetail || wide) && (
          <Box sx={{ minWidth: 0, pt: { xs: 1.5, md: 2.75 }, pl: { md: 4 } }}>
            {!wide && (
              <Button startIcon={<ChevronLeft size={18} aria-hidden />} onClick={() => update((query) => query.delete('id'))} sx={{ mb: 1, ml: -1 }}>
                {t('traces.back')}
              </Button>
            )}
            {id ? (
              <TraceDetail id={id} />
            ) : (
              <Typography sx={{ color: 'text.secondary' }}>{t('traces.pick')}</Typography>
            )}
          </Box>
        )}
      </Box>
    </>
  );
}

// "Đang dùng 63,2 / 150 MB · cũ nhất 21/10": how much of the trace cap is used, on the right of the title.
function StorageLine({ storage }: { storage: TraceStorage }) {
  const { t, i18n } = useTranslation('monitoring');
  const { usedMb, maxMb, oldestAt } = storage;
  const numbers = { used: usedMb.toLocaleString(i18n.language), max: maxMb.toLocaleString(i18n.language) };
  return (
    <Typography variant="body2" sx={{ color: 'ink3' }}>
      {oldestAt ? t('traces.storage', { ...numbers, oldest: formatDate(oldestAt, i18n.language as Language, { dateStyle: 'short' }) }) : t('traces.storageEmpty', numbers)}
    </Typography>
  );
}

// The list's filters as the API takes them: a date is a day in Vietnam time (from its first moment, to its last), whatever the browser's time zone.
function api(filters: Filters): Filters {
  const { from, to, ...rest } = filters;
  return { ...rest, ...(from && { from: `${from}T00:00:00+07:00` }), ...(to && { to: `${to}T23:59:59.999+07:00` }) };
}
