import { Box, Button, InputAdornment, ListSubheader, Menu, MenuItem, Popover, Stack, TextField, type Theme } from '@mui/material';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import Search from 'lucide-react/icons/search';
import { useAppSelector } from '@/app/hooks';
import { ChevronDown } from '@/components/icons';
import { categoryName, useGetCategoriesQuery } from '@/features/categories/categoriesApi';
import { useGetWalletsQuery } from '@/features/wallets/walletsApi';
import { RADIUS } from '@/theme/theme';
import { shortDay, type Filters } from './helpers';
import type { Transaction, TransactionType } from './transactionsApi';

const TYPES: TransactionType[] = ['expense', 'income'];
const SOURCES: Transaction['source'][] = ['web', 'telegram', 'zalo', 'whatsapp', 'receipt'];
const MENU_KEYS = ['type', 'walletId', 'categoryId', 'source'] as const;
type MenuKey = (typeof MENU_KEYS)[number];
const CHIP_NAMES: Record<MenuKey, string> = { type: 'type', walletId: 'wallet', categoryId: 'category', source: 'source' };

type Option = { value: string; label: string };
// onChange gets the filters to change; '' removes one.
type Props = { filters: Filters; drafts?: number; onChange: (changes: Filters) => void; onClear: () => void };

// Pill chips: outlined; the active one gets the ink border plus a 1px inset ink line (draft 3, `.chips span.on`).
const chipSx = (on: boolean) => ({
  flex: 'none',
  height: 32,
  px: 1.5,
  gap: 0.25,
  borderRadius: `${RADIUS.pill}px`,
  border: 1,
  borderColor: on ? 'ink' : 'rule2',
  color: on ? 'ink' : 'text.secondary',
  bgcolor: 'background.paper',
  boxShadow: (theme: Theme) => (on ? `inset 0 0 0 1px ${theme.palette.ink}` : 'none'),
  fontSize: 14,
  fontWeight: 500,
  whiteSpace: 'nowrap',
  '& .MuiButton-endIcon': { ml: 0.25 },
  '&:hover': { borderColor: 'ink', bgcolor: 'background.paper' },
});

// The filter bar (docs/05 §5.7): search, then chips for type, wallet, category, source, a custom date range and drafts.
// The page keeps the values in the URL query string, so a filtered list can be bookmarked, shared, or reached with Back.
export default function TransactionFilters({ filters, drafts, onChange, onClear }: Props) {
  const { t } = useTranslation('transactions');
  const language = useAppSelector((s) => s.ui.language);
  const { data: categories = [] } = useGetCategoriesQuery();
  const { data: wallets = [] } = useGetWalletsQuery({ includeArchived: true }); // old transactions may use archived ones
  const [open, setOpen] = useState<{ key: MenuKey | 'dates'; anchor: HTMLElement } | null>(null);

  const pick = (key: MenuKey, list: Option[]) =>
    list.map((option) => (
      <MenuItem
        key={option.value || 'all'}
        role="menuitemradio"
        aria-checked={(filters[key] ?? '') === option.value}
        selected={(filters[key] ?? '') === option.value}
        onClick={() => {
          onChange({ [key]: option.value });
          setOpen(null);
        }}
      >
        {option.label}
      </MenuItem>
    ));
  const all: Option = { value: '', label: t('filters.all') };
  const walletOptions = wallets.map((wallet) => ({ value: wallet.id, label: wallet.name }));
  const categoryOptions = categories.map((category) => ({ value: category.id, label: categoryName(category, language), type: category.type }));
  const menus: Record<MenuKey, () => ReactNode> = {
    type: () => pick('type', [all, ...TYPES.map((type) => ({ value: type, label: t(`types.${type}`) }))]),
    walletId: () => pick('walletId', [all, ...walletOptions]),
    source: () => pick('source', [all, ...SOURCES.map((source) => ({ value: source, label: t(`sources.${source}`) }))]),
    categoryId: () => [
      ...pick('categoryId', [all]),
      ...TYPES.filter((type) => !filters.type || filters.type === type).flatMap((type) => [
        <ListSubheader key={type}>{t(`types.${type}`)}</ListSubheader>,
        ...pick(
          'categoryId',
          categoryOptions.filter((option) => option.type === type),
        ),
      ]),
    ],
  };

  // What each chip says: its name, or the chosen value once one is set.
  const labels: Record<MenuKey, string | undefined> = {
    type: filters.type && t(`types.${filters.type}`),
    walletId: walletOptions.find((option) => option.value === filters.walletId)?.label,
    categoryId: categoryOptions.find((option) => option.value === filters.categoryId)?.label,
    source: filters.source && t(`sources.${filters.source}`),
  };
  const day = (value: string) => shortDay(value, language);
  const range = filters.from || filters.to ? `${filters.from ? day(filters.from) : '…'} – ${filters.to ? day(filters.to) : '…'}` : null;
  const chevron = <ChevronDown size={16} strokeWidth={1.75} aria-hidden />;

  return (
    <Box role="search" aria-label={t('filters.label')} sx={{ mt: 2 }}>
      <TextField
        name="q"
        type="search"
        placeholder={t('filters.q')}
        value={filters.q ?? ''}
        onChange={(event) => onChange({ q: event.target.value })}
        fullWidth
        slotProps={{
          htmlInput: { 'aria-label': t('filters.q'), enterKeyHint: 'search', spellCheck: false },
          input: {
            startAdornment: (
              <InputAdornment position="start">
                <Search size={18} strokeWidth={1.75} aria-hidden />
              </InputAdornment>
            ),
          },
        }}
        sx={{ '& .MuiInputBase-root': { height: 46, bgcolor: 'background.paper', fontSize: 15.5 } }}
      />
      {/* The chips scroll sideways by themselves on a phone; the page never does. */}
      <Stack direction="row" spacing={0.75} sx={{ mt: 1.75, py: 0.25, overflowX: 'auto', scrollbarWidth: 'none', alignItems: 'center' }}>
        {MENU_KEYS.map((key) => (
          <Button
            key={key}
            aria-haspopup="menu"
            aria-expanded={open?.key === key}
            endIcon={chevron}
            onClick={(event) => setOpen({ key, anchor: event.currentTarget })}
            sx={chipSx(!!filters[key])}
          >
            {labels[key] || t(`filters.${CHIP_NAMES[key]}`)}
          </Button>
        ))}
        <Button
          aria-haspopup="dialog"
          aria-expanded={open?.key === 'dates'}
          endIcon={chevron}
          onClick={(event) => setOpen({ key: 'dates', anchor: event.currentTarget })}
          sx={chipSx(!!range)}
        >
          {range ?? t('filters.dates')}
        </Button>
        <Button aria-pressed={filters.status === 'draft'} onClick={() => onChange({ status: filters.status === 'draft' ? '' : 'draft' })} sx={chipSx(filters.status === 'draft')}>
          {t('filters.drafts', { count: drafts ?? 0 })}
        </Button>
        {Object.keys(filters).length > 0 && (
          <Button onClick={onClear} sx={{ flex: 'none', whiteSpace: 'nowrap' }}>
            {t('filters.clear')}
          </Button>
        )}
      </Stack>

      <Menu anchorEl={open?.anchor} open={!!open && open.key !== 'dates'} onClose={() => setOpen(null)} slotProps={{ paper: { sx: { maxHeight: 360 } } }}>
        {open && open.key !== 'dates' ? menus[open.key]() : null}
      </Menu>
      <Popover anchorEl={open?.anchor} open={open?.key === 'dates'} onClose={() => setOpen(null)} anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}>
        <Stack spacing={1.5} sx={{ p: 2, width: 260 }}>
          {(['from', 'to'] as const).map((key) => (
            <TextField
              key={key}
              name={key}
              type="date"
              size="small"
              label={t(`filters.${key}`)}
              value={filters[key] ?? ''}
              onChange={(event) => onChange({ [key]: event.target.value })}
              slotProps={{ inputLabel: { shrink: true } }}
            />
          ))}
          <Button
            onClick={() => {
              onChange({ from: '', to: '' });
              setOpen(null);
            }}
            sx={{ alignSelf: 'flex-start' }}
          >
            {t('filters.byMonth')}
          </Button>
        </Stack>
      </Popover>
    </Box>
  );
}
