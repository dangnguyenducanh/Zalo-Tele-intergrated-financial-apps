import { Box, Stack, TextField, Typography } from '@mui/material';
import { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FONT_MONO } from '@/theme/theme';
import type { ConfigVersion } from './adminApi';
import { bodyText, diffRows, type DiffRow } from './configParts';
import { visuallyHidden } from './traceUtils';

// Any two versions compared (docs/05 §5.12.5): pick the left and the right, and the text is shown once, a line that only the left has in red with "−", a line that only the right
// has in green with "+" (a changed line is both, one after the other). Each marked line also says what happened in a hidden word, so colour is never the only signal.
export default function VersionCompare({ versions, initial }: { versions: ConfigVersion[]; initial: [number, number] }) {
  const { t } = useTranslation('monitoring');
  const [pair, setPair] = useState<[number, number]>(initial);
  const heading = useId();
  const find = (version: number) => versions.find((one) => one.version === version);
  const left = find(pair[0]);
  const right = find(pair[1]);
  const rows = useMemo(() => (left && right ? diffRows(bodyText(left.body), bodyText(right.body)) : []), [left, right]);
  const label = (version: number) => (version === 0 ? t('config.versions.fromCodeLabel') : t('config.versions.number', { version }));
  const select = (index: 0 | 1) => (
    <TextField
      select
      size="small"
      label={t(index === 0 ? 'config.compare.left' : 'config.compare.right')}
      value={pair[index]}
      onChange={(event) => setPair((old) => (index === 0 ? [Number(event.target.value), old[1]] : [old[0], Number(event.target.value)]))}
      slotProps={{ select: { native: true }, inputLabel: { shrink: true } }}
      sx={{ flex: '1 1 120px' }}
    >
      {versions.map((one) => (
        <option key={one.version} value={one.version}>
          {label(one.version)}
        </option>
      ))}
    </TextField>
  );
  const same = rows.every((row) => row.kind === 'same');
  return (
    <Box component="section" aria-labelledby={heading}>
      <Typography id={heading} variant="h6" component="h3" sx={{ mb: 1.5 }}>
        {t('config.compare.title')}
      </Typography>
      <Stack direction="row" useFlexGap spacing={1.5} sx={{ mb: 1.5, flexWrap: 'wrap' }}>
        {select(0)}
        {select(1)}
      </Stack>
      {left && right && (
        <>
          <Typography variant="body2" sx={{ color: 'text.secondary', mb: 1 }} role="status">
            {pair[0] === pair[1] ? t('config.compare.sameVersion') : same ? t('config.compare.identical') : t('config.compare.changes', { count: rows.filter((row) => row.kind !== 'same').length })}
          </Typography>
          <Box
            role="region"
            tabIndex={0}
            aria-label={t('config.compare.region', { left: label(pair[0]), right: label(pair[1]) })}
            sx={{ bgcolor: 'background.paper', border: 1, borderColor: 'rule', borderRadius: '6px', px: 1.25, py: 1, maxHeight: 420, overflow: 'auto', fontFamily: FONT_MONO, fontSize: '0.78125rem', lineHeight: 1.6 }}
          >
            {rows.flatMap((row, index) => lines(row).map(([kind, text], at) => <Line key={`${index}-${at}`} kind={kind} text={text} word={kind === 'same' ? '' : t(`config.compare.kinds.${kind}`)} />))}
          </Box>
        </>
      )}
    </Box>
  );
}

type LineKind = 'same' | 'removed' | 'added';

// A row of the side-by-side diff as the lines shown: a shared line once, a changed one as the removed line and then the added one.
function lines(row: DiffRow): [LineKind, string][] {
  if (row.kind === 'same') return [['same', row.left ?? '']];
  const out: [LineKind, string][] = [];
  if (row.left !== null) out.push(['removed', row.left]);
  if (row.right !== null) out.push(['added', row.right]);
  return out;
}

const SIGN = { same: ' ', removed: '−', added: '+' } as const;

function Line({ kind, text, word }: { kind: LineKind; text: string; word: string }) {
  return (
    <Box sx={{ display: 'flex', gap: 1, minWidth: 0, color: kind === 'removed' ? 'error.main' : kind === 'added' ? 'income' : 'text.secondary' }}>
      <Box component="span" aria-hidden sx={{ width: 10, flex: 'none' }}>
        {SIGN[kind]}
      </Box>
      <Box component="span" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', minWidth: 0 }}>
        {text}
        {word && (
          <Box component="span" sx={visuallyHidden}>
            {` (${word})`}
          </Box>
        )}
      </Box>
    </Box>
  );
}
