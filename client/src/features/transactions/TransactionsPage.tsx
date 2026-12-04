import { Alert, Box, Button, CircularProgress, Pagination, Snackbar, Stack, Typography } from '@mui/material';
import Plus from 'lucide-react/icons/plus';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { useAppDispatch, useAppSelector } from '@/app/hooks';
import { showSnackbar } from '@/app/uiSlice';
import MonthPicker from '@/components/MonthPicker';
import { apiErrorMessage } from '@/features/categories/helpers';
import { useGetDailyQuery, useGetSummaryQuery } from '@/features/dashboard/statsApi';
import { formatMoney } from '@/i18n/format';
import { displaySx } from '@/theme/theme';
import { FILTER_KEYS, fitFontSize, monthRange, type Filters } from './helpers';
import TransactionDialog from './TransactionDialog';
import TransactionFilters from './TransactionFilters';
import TransactionList, { SignedMoney } from './TransactionList';
import {
  useCreateTransactionMutation,
  useDeleteTransactionMutation,
  useGetTransactionsQuery,
  useRestoreTransactionMutation,
  useUpdateTransactionMutation,
  type Transaction,
  type TransactionInput,
} from './transactionsApi';
import { useDebounced } from './useDebounced';

// Bots and other devices change transactions too (drafts, quick adds), so this screen asks again when it opens (BUG-004).
const FRESH = { refetchOnMountOrArgChange: true, refetchOnFocus: true } as const;

// /transactions, "Giao dịch" (docs/05 §5.7, Highlighter ledger): the month picker sets the list's date range, a ruled row of
// figures, search and filter chips synced to the URL query string, the list grouped by day, an add/edit dialog, and
// delete (from the dialog) with an Undo snackbar (POST /transactions/:id/restore).
export default function TransactionsPage() {
  const { t } = useTranslation('transactions');
  const dispatch = useAppDispatch();
  const language = useAppSelector((s) => s.ui.language);
  const month = useAppSelector((s) => s.ui.month);
  const [params, setParams] = useSearchParams();
  const filters: Filters = Object.fromEntries(FILTER_KEYS.flatMap((key) => (params.get(key) ? [[key, params.get(key)]] : [])));
  const page = Number(params.get('page')) || 1;
  const q = useDebounced(filters.q, 300); // search after a typing pause, not on every key
  // A custom range (the date chip) wins; otherwise the list is the picked month.
  const range = filters.from || filters.to ? { from: filters.from, to: filters.to } : monthRange(month);
  const filtered = Object.keys(filters).length > 0;
  const list = useGetTransactionsQuery({ ...filters, ...range, q, page }, FRESH);
  const { currentData, isLoading, isError, refetch } = list;
  const data = isError ? undefined : list.data; // after a failed load, an error with Retry, not the last answer (BUG-022)
  const drafts = useGetTransactionsQuery({ ...range, status: 'draft', limit: 1 }, FRESH);
  // The month's totals exist only for the whole month: with any filter they would not be the list's, so they are not asked for.
  const summary = useGetSummaryQuery(month, { ...FRESH, skip: filtered });
  const daily = useGetDailyQuery(month, { ...FRESH, skip: filtered });
  const [createTransaction] = useCreateTransactionMutation();
  const [updateTransaction] = useUpdateTransactionMutation();
  const [deleteTransaction] = useDeleteTransactionMutation();
  const [restoreTransaction] = useRestoreTransactionMutation();
  const [editing, setEditing] = useState<Transaction | 'new' | null>(null); // which dialog is open
  const [undoable, setUndoable] = useState<Transaction | null>(null); // the last deleted one, while Undo is offered
  const heading = useRef<HTMLHeadingElement>(null);
  const undoButton = useRef<HTMLButtonElement>(null);

  // Deleting the last rows of the last page (or an old link) leaves a page past the end: go to the last one.
  // currentData, not data: data can still be the previous filter's answer while this one loads.
  const lastPage = currentData ? Math.max(1, Math.ceil(currentData.total / currentData.limit)) : page;
  useEffect(() => {
    if (page > lastPage) setParams((old) => new URLSearchParams({ ...Object.fromEntries(old), page: String(lastPage) }), { replace: true });
  }, [page, lastPage, setParams]);

  // Picking another month leaves a custom range and the page number behind.
  const shownMonth = useRef(month);
  useEffect(() => {
    if (shownMonth.current === month) return;
    shownMonth.current = month;
    setParams(
      (old) => {
        const next = new URLSearchParams(old);
        for (const key of ['from', 'to', 'page']) next.delete(key);
        return next;
      },
      { replace: true },
    );
  }, [month, setParams]);

  // The delete button leaves with its dialog, so focus goes to Undo (the only way back) instead of <body>.
  // While focused, the snackbar does not hide itself (MUI), so keyboard users have all the time they need.
  useEffect(() => {
    if (undoable) undoButton.current?.focus();
  }, [undoable]);

  // Closing the snackbar removes Undo; if it had focus, put it on the page heading rather than lose it.
  function closeUndo() {
    if (document.activeElement === undoButton.current) heading.current?.focus();
    setUndoable(null);
  }

  // A filter change replaces the history entry (typing in search must not add one per key) and goes back to page 1.
  function setFilters(changes: Filters) {
    setParams(
      (old) => {
        const next = new URLSearchParams(old);
        for (const [key, value] of Object.entries(changes)) {
          if (value) next.set(key, value);
          else next.delete(key);
        }
        next.delete('page');
        return next;
      },
      { replace: true },
    );
  }

  function setPage(value: number) {
    setParams((old) => {
      const next = new URLSearchParams(old);
      next.set('page', String(value));
      return next;
    });
  }

  const fail = (error: unknown) => dispatch(showSnackbar({ message: apiErrorMessage(error), severity: 'error' }));

  async function save(fields: TransactionInput) {
    if (editing && editing !== 'new') await updateTransaction({ id: editing.id, ...fields }).unwrap();
    else await createTransaction(fields).unwrap();
    dispatch(showSnackbar({ message: t('saved'), severity: 'success' }));
  }

  async function remove(transaction: Transaction) {
    try {
      await deleteTransaction(transaction.id).unwrap(); // soft delete, so it can come back
      setUndoable(transaction);
    } catch (error) {
      fail(error);
    }
  }

  async function undo() {
    const transaction = undoable;
    closeUndo();
    if (!transaction) return;
    try {
      await restoreTransaction(transaction.id).unwrap();
      dispatch(showSnackbar({ message: t('restored'), severity: 'success' }));
    } catch (error) {
      fail(error);
    }
  }

  const pages = data ? Math.ceil(data.total / data.limit) : 0;
  const dayNets = daily.currentData && new Map(daily.currentData.filter((d) => d.income || d.expense).map((d) => [d.date, d.income - d.expense]));
  const addButton = (
    <Button variant="contained" size="small" startIcon={<Plus size={18} strokeWidth={1.75} aria-hidden />} onClick={() => setEditing('new')} aria-label={t('add')}>
      {t('addShort')}
    </Button>
  );

  // One cell of the figures row; the figure shrinks to fit a 14-digit amount at 360 px.
  const figure = (label: string, value: ReactNode, text: string) => (
    <Box sx={{ py: 1.25, pl: 1.5, borderLeft: 1, borderColor: 'rule', containerType: 'inline-size', minWidth: 0, '&:first-of-type': { pl: 0, borderLeft: 0 } }}>
      <Typography component="dt" sx={{ fontSize: 12.5, color: 'ink3' }}>
        {label}
      </Typography>
      <Box component="dd" sx={{ m: 0, fontSize: fitFontSize(text, 17), lineHeight: 1.3, whiteSpace: 'nowrap' }}>
        {value}
      </Box>
    </Box>
  );
  // currentData, not data: data keeps the last month's answer while another month loads or after it fails (BUG-022).
  const totals = !filtered && summary.currentData;
  const totalsFailed = !filtered && (summary.isError || daily.isError);

  return (
    <Box sx={{ maxWidth: 960 }}>
      <title>{`${t('title')} · ${t('common:appName')}`}</title>
      <Stack direction="row" sx={{ alignItems: 'flex-start', justifyContent: 'space-between', gap: 1.5 }}>
        <Typography ref={heading} tabIndex={-1} component="h1" sx={{ ...displaySx, fontSize: { xs: 36, md: 40 }, lineHeight: 1.05, letterSpacing: '-0.035em', outline: 'none' }}>
          {t('title')}
        </Typography>
        <Box sx={{ mt: 0.5 }}>{addButton}</Box>
      </Stack>
      <Box sx={{ mt: 1.5, display: 'flex' }}>
        <MonthPicker />
      </Box>

      {data && (
        <Box
          component="dl"
          aria-label={t('figures.label')}
          sx={{ m: 0, mt: 2, display: 'grid', gridTemplateColumns: totals ? '1fr 1.25fr 0.6fr' : '1fr', borderTop: '1.5px solid', borderColor: 'ink', borderBottom: 1, borderBottomColor: 'rule' }}
        >
          {totals && figure(t('figures.expense'), <SignedMoney type="expense" amount={totals.expense} />, `−${formatMoney(totals.expense, language)}`)}
          {totals && figure(t('figures.income'), <SignedMoney type="income" amount={totals.income} />, `+${formatMoney(totals.income, language)}`)}
          {figure(t('figures.count'), <Box component="span" sx={{ fontFamily: 'inherit', fontVariantNumeric: 'tabular-nums' }}>{data.total}</Box>, String(data.total))}
        </Box>
      )}

      <TransactionFilters filters={filters} drafts={drafts.data?.total} onChange={setFilters} onClear={() => setParams({}, { replace: true })} />

      {isLoading && <CircularProgress aria-label={t('common:loading')} sx={{ display: 'block', mx: 'auto', my: 4 }} />}
      {totalsFailed && !isError && (
        <Alert
          severity="error"
          sx={{ mt: 2 }}
          action={
            <Button
              onClick={() => {
                void summary.refetch();
                void daily.refetch();
              }}
            >
              {t('retry')}
            </Button>
          }
        >
          {t('figures.loadError')}
        </Alert>
      )}
      {isError && (
        <Alert severity="error" sx={{ mt: 3 }} action={<Button onClick={() => void refetch()}>{t('retry')}</Button>}>
          {t('loadError')}
        </Alert>
      )}
      {data && data.total === 0 && (
        <Stack spacing={1.5} sx={{ alignItems: 'flex-start', py: 4 }}>
          <Typography sx={{ color: 'text.secondary' }}>{t(filtered ? 'noMatch' : 'emptyMonth')}</Typography>
          {addButton}
        </Stack>
      )}
      {data && data.items.length > 0 && <TransactionList items={data.items} dayNets={filtered ? undefined : dayNets} onEdit={setEditing} />}
      {pages > 1 && (
        <Pagination
          count={pages}
          page={page}
          shape="rounded"
          onChange={(_event, value) => setPage(value)}
          aria-label={t('pagination')}
          getItemAriaLabel={(type, number) => t(`pages.${type}`, { page: number })}
          sx={{ mt: 3, display: 'flex', justifyContent: 'center' }}
        />
      )}

      {editing && (
        <TransactionDialog
          title={t(editing === 'new' ? 'dialog.addTitle' : 'dialog.editTitle')}
          submitLabel={t('dialog.save')}
          initial={editing === 'new' ? undefined : editing}
          onSubmit={save}
          onDelete={
            editing === 'new'
              ? undefined
              : () => {
                  setEditing(null);
                  void remove(editing);
                }
          }
          onClose={() => setEditing(null)}
        />
      )}
      <Snackbar
        key={undoable?.id}
        open={undoable !== null}
        autoHideDuration={8000}
        onClose={(_event, reason) => reason !== 'clickaway' && closeUndo()}
        message={undoable?.note ? t('deletedNamed', { name: undoable.note }) : t('deleted')}
        action={
          <Button ref={undoButton} color="inherit" size="small" onClick={() => void undo()}>
            {t('undo')}
          </Button>
        }
        sx={{ bottom: { xs: 80, md: 24 } }}
      />
    </Box>
  );
}
