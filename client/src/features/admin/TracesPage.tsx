import { Alert, Box, Button, Skeleton, Stack, Typography, useMediaQuery, useTheme } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { errorMessage } from '@/i18n/errors';
import { ChevronLeft } from '@/components/icons';
import { TRACE_FILTER_KEYS, useGetTracesQuery, type TraceFilters as Filters } from './adminApi';
import TraceDetail from './TraceDetail';
import TraceFilters from './TraceFilters';
import TraceList from './TraceList';

// /admin/traces (docs/05 §5.12.2): the filters, the list (newest first, 20 a page) and, when a trace is open, its detail beside the list from `md` up and in place of it below.
// Filters, page and the open trace are in the URL query string (`id`), so "Xem trace" on /admin/errors is a plain link and a page can be shared with another admin.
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
      <Typography variant="h4" component="h1" sx={{ mb: 0.5 }}>
        {t('traces.title')}
      </Typography>
      <Typography variant="body2" sx={{ color: 'text.secondary', mb: 2, maxWidth: 720 }}>
        {t('traces.intro')}
      </Typography>
      <TraceFilters key={JSON.stringify(filters)} filters={filters} onApply={apply} onClear={() => setParams({})} />
      <Box sx={{ display: 'grid', gap: 3, alignItems: 'start', gridTemplateColumns: wide && showDetail ? 'minmax(0, 5fr) minmax(0, 7fr)' : 'minmax(0, 1fr)' }}>
        {showList && (
          <Box sx={{ minWidth: 0 }}>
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
            ) : data ? (
              <TraceList
                data={data}
                selectedId={id}
                page={page}
                onOpen={(open) => update((query) => query.set('id', open))}
                onPage={(next) => update((query) => (next === 1 ? query.delete('page') : query.set('page', String(next))))}
              />
            ) : (
              <Skeleton variant="rounded" height={320} aria-label={t('traces.caption', { count: 0 })} />
            )}
          </Box>
        )}
        {showDetail && (
          <Box sx={{ minWidth: 0 }}>
            {!wide && (
              <Button startIcon={<ChevronLeft size={18} aria-hidden />} onClick={() => update((query) => query.delete('id'))} sx={{ mb: 1 }}>
                {t('traces.back')}
              </Button>
            )}
            <Stack spacing={2}>
              <TraceDetail id={id} />
            </Stack>
          </Box>
        )}
      </Box>
    </>
  );
}

// The list's filters as the API takes them: a date is a day in Vietnam time (from its first moment, to its last), whatever the browser's time zone.
function api(filters: Filters): Filters {
  const { from, to, ...rest } = filters;
  return { ...rest, ...(from && { from: `${from}T00:00:00+07:00` }), ...(to && { to: `${to}T23:59:59.999+07:00` }) };
}
