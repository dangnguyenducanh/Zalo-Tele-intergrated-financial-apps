import { Box, Button, InputAdornment, TextField, type TextFieldProps } from '@mui/material';
import Search from 'lucide-react/icons/search';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { TRACE_FILTER_KEYS, type TraceFilterKey, type TraceFilters as Filters } from './adminApi';

const CHANNELS = ['web', 'telegram', 'zalo', 'whatsapp'];
const KINDS = ['turn', 'receipt', 'categorize'];
const ROUTES = ['rules', 'model'];
// The filters an admin reaches for less often sit under "Bộ lọc khác", which opens by itself when one of them is set (a link from /admin/errors sets them).
const MORE: TraceFilterKey[] = ['kind', 'route', 'skill', 'status', 'reason', 'node'];

type Props = { filters: Filters; onApply: (next: Filters) => void; onClear: () => void };

// The filter row (docs/05 §5.12.2): applied on submit, as the Users page does. `search` landmark; every field says its name in front of it ("Kênh: Tất cả"), and that name is
// also its accessible name.
export default function TraceFilters({ filters, onApply, onClear }: Props) {
  const { t } = useTranslation('monitoring');

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    onApply(Object.fromEntries(TRACE_FILTER_KEYS.flatMap((key) => (String(form.get(key) ?? '').trim() ? [[key, String(form.get(key)).trim()]] : []))));
  }

  const adornment = (text: string) => (
    <InputAdornment position="start" sx={{ mr: 0.5, '&, & p': { color: 'text.primary', whiteSpace: 'nowrap' } }}>
      {text}
    </InputAdornment>
  );
  // One field: its name in front (or a search icon and the name as the placeholder), the name as its accessible name.
  const field = (key: TraceFilterKey, { maxLength, width, icon, ...rest }: Partial<TextFieldProps> & { maxLength?: number; width?: number; icon?: boolean } = {}) => (
    <TextField
      {...rest}
      name={key}
      size="small"
      defaultValue={filters[key] ?? ''}
      placeholder={icon ? t(`traces.filters.${key}`) : undefined}
      sx={{ width: { xs: '100%', sm: width ?? 200 }, '& select': { fontWeight: 600 } }}
      slotProps={{
        ...(rest.select && { select: { native: true } }),
        htmlInput: { 'aria-label': t(`traces.filters.${key}`), maxLength, autoCapitalize: 'none', autoCorrect: 'off', spellCheck: false },
        input: {
          startAdornment: icon ? (
            <InputAdornment position="start">
              <Search size={16} aria-hidden />
            </InputAdornment>
          ) : (
            adornment(`${t(`traces.filters.${key}`)}:`)
          ),
        },
      }}
    />
  );
  const options = (values: string[], group: 'channels' | 'kinds' | 'routes') => [
    <option key="" value="">
      {t('traces.filters.all')}
    </option>,
    ...values.map((value) => (
      <option key={value} value={value}>
        {t(`traces.${group}.${value}`)}
      </option>
    )),
  ];
  const row = { display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' } as const;

  return (
    <Box role="search" aria-label={t('traces.filters.label')} sx={{ mb: 2.5 }}>
      <form onSubmit={submit}>
        <Box sx={row}>
          {field('from', { type: 'date', width: 210 })}
          {field('to', { type: 'date', width: 210 })}
          {field('channel', { select: true, width: 170, children: options(CHANNELS, 'channels') })}
          {field('q', { type: 'search', icon: true, maxLength: 200, width: 250 })}
          {field('email', { type: 'search', icon: true, maxLength: 100, width: 230 })}
          <Button type="submit" variant="outlined">
            {t('traces.filters.apply')}
          </Button>
          <Button type="button" onClick={onClear}>
            {t('traces.filters.clear')}
          </Button>
        </Box>
        <Box component="details" open={MORE.some((key) => filters[key]) || undefined} sx={{ mt: 1, '& > summary': { cursor: 'pointer', width: 'fit-content', fontSize: '0.875rem', fontWeight: 500, color: 'text.secondary', py: 0.5 } }}>
          <summary>{t('traces.filters.more')}</summary>
          <Box sx={{ ...row, mt: 1 }}>
            {field('kind', { select: true, width: 210, children: options(KINDS, 'kinds') })}
            {field('route', { select: true, width: 230, children: options(ROUTES, 'routes') })}
            {field('skill', { maxLength: 64 })}
            {field('status', { maxLength: 40, width: 230 })}
            {field('reason', { maxLength: 200, width: 230 })}
            {field('node', { maxLength: 64, width: 220 })}
          </Box>
        </Box>
      </form>
    </Box>
  );
}
