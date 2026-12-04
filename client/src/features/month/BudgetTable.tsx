import { Box, Button, ButtonBase, IconButton, InputAdornment, Link, TextField, Typography } from '@mui/material';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppDispatch, useAppSelector } from '@/app/hooks';
import { showSnackbar } from '@/app/uiSlice';
import ConfirmDialog from '@/components/ConfirmDialog';
import { CircleAlert, Trash2 } from '@/components/icons';
import { budgetLevel, useCreateBudgetMutation, useDeleteBudgetMutation, useUpdateBudgetMutation, type Budget } from '@/features/budgets/budgetsApi';
import { categoryName, useGetCategoriesQuery } from '@/features/categories/categoriesApi';
import { apiErrorMessage } from '@/features/categories/helpers';
import { sliceColors } from '@/features/dashboard/sliceColors';
import type { CategoryTotal } from '@/features/dashboard/statsApi';
import { formatNumber, isOverMax, MAX_MONEY, parseAmount } from '@/features/transactions/helpers';
import { formatMoney } from '@/i18n/format';
import { displaySx, moneySx, needsYouSx } from '@/theme/theme';

type Row = { key: string; categoryId: string | null; name: string; spent: number; budget?: Budget };

type Props = {
  month: string;
  paceAt: number | null; // today's fraction of the month (the tick on each bar), null outside the current month
  budgets: Budget[];
  byCategory: CategoryTotal[];
  totalSpent: number; // the month's spending (summary), for "Cả tháng" when it has no budget
};

// Desktop: one ruled row per budget, five columns. Phone: name and state, then the bar and "spent / limit".
const ROW = {
  display: 'grid',
  alignItems: 'center',
  columnGap: 2,
  rowGap: 1,
  py: 1.75,
  borderBottom: 1,
  borderColor: 'rule',
  gridTemplateColumns: { xs: 'minmax(0,1fr) auto auto', md: 'minmax(0,1fr) 132px 132px minmax(120px,240px) 196px' },
} as const;
const AREAS = { xs: '"name name state" "bar spent limit" "err err err"', md: '"name spent limit bar state" "err err err err err"' };
const EDIT_AREAS = { xs: '"name name name" "limit limit state" "err err err"', md: AREAS.md };

// "Hạn mức theo danh mục": the overall budget ("Cả tháng") first, then every expense category with a budget or spending
// this month, biggest spending first. A limit is edited in place; the amount is checked by the same parseAmount / MAX_MONEY
// as BudgetDialog and the API.
export default function BudgetTable({ month, paceAt, budgets, byCategory, totalSpent }: Props) {
  const { t } = useTranslation('month');
  const dispatch = useAppDispatch();
  const language = useAppSelector((s) => s.ui.language);
  const { data: categories = [] } = useGetCategoriesQuery();
  const [createBudget] = useCreateBudgetMutation();
  const [updateBudget] = useUpdateBudgetMutation();
  const [deleteBudget] = useDeleteBudgetMutation();
  const [editing, setEditing] = useState<string | null>(null); // the key of the row being edited
  const [text, setText] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<Row | null>(null);
  const lastEdited = useRef<string | null>(null);

  // Focus goes back to the row's limit (or "Đặt hạn mức") when the editor closes.
  useEffect(() => {
    if (editing === null && lastEdited.current) document.getElementById(`limit-${lastEdited.current}`)?.focus();
  }, [editing]);

  const overall = budgets.find((b) => !b.categoryId);
  const ids = [...new Set([...budgets.flatMap((b) => (b.categoryId ? [b.categoryId] : [])), ...byCategory.filter((c) => c.total > 0).map((c) => c.categoryId)])];
  const rows: Row[] = ids
    .map((id) => {
      const category = categories.find((c) => c.id === id);
      const budget = budgets.find((b) => b.categoryId === id);
      const total = byCategory.find((c) => c.categoryId === id);
      return { key: id, categoryId: id, name: category ? categoryName(category, language) : (total?.name ?? ''), spent: budget?.spent ?? total?.total ?? 0, budget };
    })
    .sort((a, b) => b.spent - a.spent || a.name.localeCompare(b.name));
  const colors = sliceColors(
    rows.map((r) => ({ categoryId: r.key, name: r.name, total: r.spent, percent: 0 })),
    (id) => categories.find((c) => c.id === id)?.color || undefined,
  );
  const all: Row[] = [{ key: 'overall', categoryId: null, name: t('budgets.overall'), spent: overall?.spent ?? totalSpent, budget: overall }, ...rows];

  const limit = parseAmount(text);
  const error = serverError ?? (submitted && limit === null ? (isOverMax(text) ? t('budgets:validation.limitMax', { max: formatMoney(MAX_MONEY, language) }) : t('budgets:validation.limit')) : null);

  function open(row: Row) {
    setEditing(row.key);
    lastEdited.current = row.key;
    setText(row.budget ? formatNumber(row.budget.limit, language) : '');
    setSubmitted(false);
    setServerError(null);
  }

  async function save(event: FormEvent<HTMLFormElement>, row: Row) {
    event.preventDefault();
    setSubmitted(true);
    setServerError(null);
    if (limit === null) return;
    setSaving(true);
    try {
      if (row.budget) await updateBudget({ id: row.budget.id, limit }).unwrap();
      else await createBudget({ month, categoryId: row.categoryId, limit }).unwrap();
      dispatch(showSnackbar({ message: t('budgets:saved'), severity: 'success' }));
      setEditing(null);
    } catch (e) {
      setServerError(apiErrorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  async function remove(row: Row) {
    if (!row.budget) return;
    try {
      await deleteBudget(row.budget.id).unwrap();
      dispatch(showSnackbar({ message: t('budgets:deleted'), severity: 'success' }));
      setEditing(null);
    } catch (e) {
      dispatch(showSnackbar({ message: apiErrorMessage(e), severity: 'error' }));
    }
  }

  return (
    <Box component="section" aria-labelledby="month-budgets" sx={{ mt: { xs: 5, md: 6.5 } }}>
      <Box sx={{ display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', columnGap: 1.5, pb: 1.375, borderBottom: 1.5, borderColor: 'ink' }}>
        <Typography id="month-budgets" component="h2" sx={{ ...displaySx, fontSize: 22, lineHeight: 1.2, letterSpacing: '-0.015em' }}>
          {t('budgets.title')}
        </Typography>
        {paceAt !== null && <Typography sx={{ ml: 'auto', fontSize: 14.5, color: 'text.secondary' }}>{t('budgets.paceHint')}</Typography>}
      </Box>
      <Box role="table" aria-labelledby="month-budgets">
        <Box role="row" sx={{ ...ROW, gridTemplateAreas: AREAS, display: { xs: 'none', md: 'grid' }, py: 1.25, fontSize: 13, color: 'ink3' }}>
          <Box role="columnheader" sx={{ gridArea: 'name' }}>{t('budgets.head.category')}</Box>
          <Box role="columnheader" sx={{ gridArea: 'spent', textAlign: 'right' }}>{t('budgets.head.spent')}</Box>
          <Box role="columnheader" sx={{ gridArea: 'limit', textAlign: 'right' }}>{t('budgets.head.limit')}</Box>
          <Box role="columnheader" sx={{ gridArea: 'state', textAlign: 'right' }}>{t('budgets.head.left')}</Box>
        </Box>
        {all.map((row) => {
          const isOverall = row.key === 'overall';
          const color = isOverall ? null : colors[rows.indexOf(row)];
          const isEditing = editing === row.key;
          const { budget } = row;
          const level = budget ? budgetLevel({ spent: row.spent, limit: budget.limit }) : null;
          const left = budget ? budget.limit - row.spent : 0;
          const errorId = `limit-error-${row.key}`;
          return (
            <Box
              key={row.key}
              role="row"
              component={isEditing ? 'form' : 'div'}
              noValidate={isEditing || undefined}
              onSubmit={isEditing ? (e: FormEvent<HTMLFormElement>) => void save(e, row) : undefined}
              sx={{
                ...ROW,
                gridTemplateAreas: isEditing ? EDIT_AREAS : AREAS,
                fontWeight: isOverall ? 600 : 400,
                ...(isEditing && { ...needsYouSx, bgcolor: 'background.paper', pl: 2, ml: -2, pr: 1.5, mr: -1.5 }),
              }}
            >
              <Box role="rowheader" sx={{ gridArea: 'name', display: 'flex', alignItems: 'center', gap: 1, minWidth: 0, fontSize: 15, overflowWrap: 'anywhere' }}>
                {color && <Box aria-hidden sx={{ width: 8, height: 8, borderRadius: '50%', bgcolor: color, flex: 'none' }} />}
                {row.name}
              </Box>
              <Box role="cell" sx={{ gridArea: 'spent', textAlign: 'right', ...moneySx, fontWeight: 'inherit', fontSize: { xs: 13, md: 15 }, whiteSpace: 'nowrap', display: { xs: isEditing ? 'none' : 'block', md: 'block' } }}>
                {formatNumber(row.spent, language)}
              </Box>
              <Box role="cell" sx={{ gridArea: 'limit', textAlign: 'right', fontSize: { xs: 13, md: 15 }, whiteSpace: 'nowrap' }}>
                {isEditing ? (
                  <TextField
                    name="limit"
                    size="small"
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    onKeyDown={(e) => e.key === 'Escape' && setEditing(null)}
                    autoFocus
                    fullWidth
                    error={Boolean(error)}
                    slotProps={{
                      htmlInput: { 'aria-label': t('budgets.limitInput', { name: row.name }), 'aria-describedby': error ? errorId : undefined, autoComplete: 'off', enterKeyHint: 'done', inputMode: 'text', style: { textAlign: 'right' } },
                      input: { endAdornment: <InputAdornment position="end">₫</InputAdornment>, sx: { ...moneySx, fontSize: 15, bgcolor: 'background.paper' } },
                    }}
                  />
                ) : budget ? (
                  <ButtonBase
                    id={`limit-${row.key}`}
                    onClick={() => open(row)}
                    aria-label={t('budgets.editLimit', { amount: formatNumber(budget.limit, language), name: row.name })}
                    sx={{ ...moneySx, fontWeight: 'inherit', fontSize: 'inherit', borderRadius: '4px', px: 0.5, mr: -0.5, '&:hover': { bgcolor: 'panel2' }, '&::before': { xs: { content: '"/ "', whiteSpace: 'pre' }, md: { content: 'none' } } }}
                  >
                    {formatNumber(budget.limit, language)}
                  </ButtonBase>
                ) : (
                  <Box component="span" sx={{ color: 'ink3', '&::before': { xs: { content: '"/ "', whiteSpace: 'pre' }, md: { content: 'none' } } }}>
                    {t('budgets.noLimit')}
                  </Box>
                )}
              </Box>
              <Box aria-hidden sx={{ gridArea: 'bar', display: { xs: isEditing ? 'none' : 'block', md: 'block' }, position: 'relative', height: 5, bgcolor: budget ? 'track' : 'transparent', borderRadius: '1px' }}>
                {budget && (
                  <>
                    <Box sx={{ position: 'absolute', inset: '0 auto 0 0', width: `${Math.min(100, (row.spent * 100) / budget.limit)}%`, bgcolor: level === 'over' ? 'error.main' : 'ink', borderRadius: '1px' }} />
                    {paceAt !== null && <Box sx={{ position: 'absolute', top: -3, bottom: -3, left: `${paceAt * 100}%`, width: '1.5px', bgcolor: 'ink3' }} />}
                  </>
                )}
              </Box>
              <Box role="cell" sx={{ gridArea: 'state', textAlign: 'right', fontSize: 14.5, fontWeight: 400, whiteSpace: { xs: 'normal', md: 'nowrap' } }}>
                {isEditing ? (
                  <Box sx={{ display: 'flex', gap: 0.75, justifyContent: 'flex-end', alignItems: 'center' }}>
                    <Button type="submit" variant="contained" size="small" loading={saving}>
                      {t('budgets.save')}
                    </Button>
                    <Button type="button" size="small" onClick={() => setEditing(null)}>
                      {t('budgets.cancel')}
                    </Button>
                    {budget && (
                      <IconButton size="small" aria-label={t('budgets.delete', { name: row.name })} onClick={() => setDeleting(row)}>
                        <Trash2 size={18} strokeWidth={1.75} aria-hidden />
                      </IconButton>
                    )}
                  </Box>
                ) : !budget ? (
                  <Link
                    id={`limit-${row.key}`}
                    component="button"
                    type="button"
                    onClick={() => open(row)}
                    aria-label={t('budgets.setLimitFor', { name: row.name })}
                    sx={{ fontWeight: 600, fontSize: 'inherit' }}
                  >
                    {t('budgets.setLimit')}
                  </Link>
                ) : level === 'over' ? (
                  <Box component="span" sx={{ display: 'inline-flex', gap: 0.75, alignItems: 'center', color: 'error.main', fontWeight: 600 }}>
                    <CircleAlert size={16} strokeWidth={1.75} aria-hidden style={{ flex: 'none' }} />
                    <span>{t('budgets.over', { amount: formatMoney(-left, language) })}</span>
                  </Box>
                ) : (
                  <span>{t(level === 'warn' ? 'budgets.nearlyGone' : 'budgets.left', { amount: formatMoney(left, language) })}</span>
                )}
              </Box>
              {isEditing && error && (
                <Typography id={errorId} role="alert" sx={{ gridArea: 'err', color: 'error.main', fontSize: 13.5, textAlign: { md: 'right' } }}>
                  {error}
                </Typography>
              )}
            </Box>
          );
        })}
      </Box>
      <ConfirmDialog
        open={deleting !== null}
        title={t('budgets:deleteConfirm.title')}
        message={t('budgets:deleteConfirm.message', { name: deleting?.name ?? '' })}
        confirmLabel={t('budgets:deleteConfirm.confirm')}
        destructive
        onConfirm={() => {
          const row = deleting;
          setDeleting(null);
          if (row) void remove(row);
        }}
        onCancel={() => setDeleting(null)}
      />
    </Box>
  );
}
