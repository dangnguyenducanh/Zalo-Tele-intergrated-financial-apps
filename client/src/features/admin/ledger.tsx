import { Box, Chip, Stack, Typography, type ChipProps, type SxProps, type Theme } from '@mui/material';
import { alpha } from '@mui/material/styles';
import type { ReactNode } from 'react';
import { FONT_MONO } from '@/theme/theme';

// The pieces every admin page is laid out with ("Highlighter ledger", docs/design/highlighter-ledger): the title row, the ruled section heading,
// the figures strip and the status chips. No cards: rules and hairlines do the grouping.

// The page title (Bricolage 40px, theme h4) with its status and actions on the right of the same row; an optional quiet line under it.
export function PageHeader({ title, intro, children }: { title: string; intro?: string; children?: ReactNode }) {
  return (
    <Box sx={{ mb: 3 }}>
      <Stack direction="row" useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', columnGap: 1.75, rowGap: 1.5 }}>
        <Typography variant="h4" component="h1" sx={{ flexGrow: 1, overflowWrap: 'anywhere' }}>
          {title}
        </Typography>
        {children}
      </Stack>
      {intro && <Typography sx={{ color: 'text.secondary', mt: 1, maxWidth: 720 }}>{intro}</Typography>}
    </Box>
  );
}

// A section heading: h2 at 22px over a 1.5px ink rule, with a quiet note on the right.
export function SectionHeading({ id, children, aside, component = 'h2' }: { id?: string; children: ReactNode; aside?: ReactNode; component?: 'h2' | 'h3' }) {
  return (
    <Stack direction="row" useFlexGap sx={{ alignItems: 'baseline', flexWrap: 'wrap', columnGap: 1.5, pb: 1.25, borderBottom: '1.5px solid', borderColor: 'ink' }}>
      <Typography id={id} variant="h5" component={component} sx={{ overflowWrap: 'anywhere' }}>
        {children}
      </Typography>
      {aside && <Box sx={{ ml: 'auto', color: 'text.secondary', fontSize: '0.90625rem' }}>{aside}</Box>}
    </Stack>
  );
}

export type Figure = { label: string; value: string; detail?: string };

// Figures as one ruled strip: cells split by vertical hairlines, numbers in mono. Two a row on a phone.
export function Figures({ items }: { items: Figure[] }) {
  return (
    <Box component="dl" sx={{ m: 0, display: 'grid', gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', md: `repeat(${items.length}, minmax(0, 1fr))` }, borderTop: 1, borderBottom: 1, borderColor: 'rule' }}>
      {items.map((figure) => (
        <Box
          key={figure.label}
          sx={{
            minWidth: 0,
            py: 1.5,
            px: 2.25,
            borderLeft: 1,
            borderColor: 'rule',
            // Two a row on a phone: the left one of each row has no rule before it, and the second row a rule above it.
            '&:nth-of-type(odd)': { borderLeft: { xs: 0, md: 1 }, pl: { xs: 0, md: 2.25 } },
            '&:nth-of-type(n+3)': { borderTop: { xs: 1, md: 0 }, borderTopColor: 'rule' },
            '&:first-of-type': { borderLeft: 0, pl: 0 },
          }}
        >
          <Typography component="dt" sx={{ fontSize: '0.84375rem', color: 'ink3' }}>
            {figure.label}
          </Typography>
          <Typography component="dd" sx={{ m: 0, fontFamily: FONT_MONO, fontWeight: 500, fontSize: '1.375rem', lineHeight: 1.3, letterSpacing: '-0.03em', overflowWrap: 'anywhere' }}>
            {figure.value}
          </Typography>
          {figure.detail && (
            <Typography component="dd" sx={{ m: 0, fontSize: '0.78125rem', color: 'ink3', overflowWrap: 'anywhere' }}>
              {figure.detail}
            </Typography>
          )}
        </Box>
      ))}
    </Box>
  );
}

// ok = green outlined text, bad = red outlined, warn = attention or partial (highlighter fill, ink text), adm = ink fill, plain = quiet outline.
export type Tone = 'ok' | 'bad' | 'warn' | 'adm' | 'plain';
const outline = (key: 'income' | 'error') => (theme: Theme) => alpha(key === 'income' ? theme.palette.income : theme.palette.error.main, 0.45);
const TONES: Record<Tone, SxProps<Theme>> = {
  ok: { color: 'income', '&.MuiChip-outlined': { borderColor: outline('income') } },
  bad: { color: 'error.main', '&.MuiChip-outlined': { borderColor: outline('error') } },
  warn: { bgcolor: 'mark', color: 'onMark' },
  adm: { bgcolor: 'ink', color: 'background.default' },
  plain: { color: 'text.secondary' },
};

export function Tag({ tone = 'plain', ...props }: Omit<ChipProps, 'sx' | 'variant' | 'color'> & { tone?: Tone }) {
  return <Chip size="small" variant={tone === 'warn' || tone === 'adm' ? 'filled' : 'outlined'} {...props} sx={TONES[tone]} />;
}
