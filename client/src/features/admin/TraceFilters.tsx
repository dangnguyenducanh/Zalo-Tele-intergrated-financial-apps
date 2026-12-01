import { Box, Button, Grid, TextField } from '@mui/material';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { TRACE_FILTER_KEYS, type TraceFilterKey, type TraceFilters as Filters } from './adminApi';

const CHANNELS = ['web', 'telegram', 'zalo', 'whatsapp'];
const KINDS = ['turn', 'receipt', 'categorize'];
const ROUTES = ['rules', 'model'];

type Props = { filters: Filters; onApply: (next: Filters) => void; onClear: () => void };

// The filter bar (docs/05 §5.12.2): applied on submit, as the Users page does. `search` landmark; every field has a visible label.
export default function TraceFilters({ filters, onApply, onClear }: Props) {
  const { t } = useTranslation('monitoring');

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    onApply(Object.fromEntries(TRACE_FILTER_KEYS.flatMap((key) => (String(form.get(key) ?? '').trim() ? [[key, String(form.get(key)).trim()]] : []))));
  }

  const field = (key: TraceFilterKey) => ({ name: key, label: t(`traces.filters.${key}`), defaultValue: filters[key] ?? '', size: 'small' as const, fullWidth: true });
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
  const select = { select: { native: true }, inputLabel: { shrink: true } };

  return (
    <Box role="search" aria-label={t('traces.filters.label')} sx={{ mb: 2 }}>
      <form onSubmit={submit}>
        <Grid container spacing={1.5}>
          <Grid size={{ xs: 6, md: 2 }}>
            <TextField {...field('from')} type="date" slotProps={{ inputLabel: { shrink: true } }} />
          </Grid>
          <Grid size={{ xs: 6, md: 2 }}>
            <TextField {...field('to')} type="date" slotProps={{ inputLabel: { shrink: true } }} />
          </Grid>
          <Grid size={{ xs: 12, md: 4 }}>
            <TextField {...field('email')} type="search" slotProps={{ htmlInput: { maxLength: 100, autoCapitalize: 'none', autoCorrect: 'off', spellCheck: false } }} />
          </Grid>
          <Grid size={{ xs: 12, md: 4 }}>
            <TextField {...field('q')} type="search" slotProps={{ htmlInput: { maxLength: 200, enterKeyHint: 'search', spellCheck: false } }} />
          </Grid>
          <Grid size={{ xs: 6, md: 2 }}>
            <TextField {...field('channel')} select slotProps={select}>
              {options(CHANNELS, 'channels')}
            </TextField>
          </Grid>
          <Grid size={{ xs: 6, md: 2 }}>
            <TextField {...field('kind')} select slotProps={select}>
              {options(KINDS, 'kinds')}
            </TextField>
          </Grid>
          <Grid size={{ xs: 6, md: 2 }}>
            <TextField {...field('route')} select slotProps={select}>
              {options(ROUTES, 'routes')}
            </TextField>
          </Grid>
          <Grid size={{ xs: 6, md: 2 }}>
            <TextField {...field('skill')} slotProps={{ htmlInput: { maxLength: 64, autoCapitalize: 'none', spellCheck: false } }} />
          </Grid>
          <Grid size={{ xs: 6, md: 2 }}>
            <TextField {...field('status')} slotProps={{ htmlInput: { maxLength: 40, autoCapitalize: 'none', spellCheck: false } }} />
          </Grid>
          <Grid size={{ xs: 6, md: 2 }}>
            <TextField {...field('reason')} slotProps={{ htmlInput: { maxLength: 200, spellCheck: false } }} />
          </Grid>
          <Grid size={{ xs: 6, md: 2 }}>
            <TextField {...field('node')} slotProps={{ htmlInput: { maxLength: 64, autoCapitalize: 'none', spellCheck: false } }} />
          </Grid>
          <Grid size={{ xs: 12, md: 'auto' }} sx={{ display: 'flex', gap: 1 }}>
            <Button type="submit" variant="contained">
              {t('traces.filters.apply')}
            </Button>
            <Button type="button" onClick={onClear}>
              {t('traces.filters.clear')}
            </Button>
          </Grid>
        </Grid>
      </form>
    </Box>
  );
}
