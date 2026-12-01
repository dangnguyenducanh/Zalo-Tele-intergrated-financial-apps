import { Box, Stack, TextField, Typography } from '@mui/material';
import { alpha, type Theme } from '@mui/material/styles';
import { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ConfigVersion } from './adminApi';
import { bodyText, diffRows } from './configParts';
import { visuallyHidden } from './traceUtils';

// Any two versions side by side (docs/05 §5.12.5): pick the left and the right, and the lines that differ are marked with a sign and a word as well as a colour. How the diff is drawn is
// the builder's: line by line, removed on the left, added on the right.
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
      sx={{ minWidth: 160 }}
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
      <Typography id={heading} variant="h6" component="h3" sx={{ mb: 1 }}>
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
            sx={{ position: 'relative', display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', border: 1, borderColor: 'divider', borderRadius: 1, maxHeight: 420, overflow: 'auto', fontFamily: 'ui-monospace, monospace', fontSize: 13 }}
          >
            {rows.map((row, index) => (
              <Side key={index} row={row} t={t} />
            ))}
          </Box>
        </>
      )}
    </Box>
  );
}

const MARK = { same: '', changed: '~', removed: '−', added: '+' } as const;

// One row: the left cell and the right cell. A marked row says so in words for a screen reader ("changed", "removed", "added") and by its sign.
function Side({ row, t }: { row: ReturnType<typeof diffRows>[number]; t: (key: string) => string }) {
  // A tint of the status colour at low strength over the page's own background, so the text keeps its contrast in the light and the dark theme (the sign and the hidden word say it too).
  const colour = row.kind === 'added' ? 'success' : row.kind === 'removed' ? 'error' : row.kind === 'changed' ? 'warning' : null;
  const cell = (text: string | null, side: 'left' | 'right') => (
    <Box sx={{ display: 'flex', gap: 1, px: 1, py: 0.25, bgcolor: text === null ? 'action.hover' : colour ? (theme: Theme) => alpha(theme.palette[colour].main, 0.2) : undefined, minWidth: 0, borderLeft: side === 'right' ? 1 : 0, borderColor: 'divider' }}>
      <Box component="span" aria-hidden sx={{ width: 12, flex: 'none', fontWeight: 700 }}>
        {text !== null && row.kind !== 'same' ? (side === 'left' ? (row.kind === 'added' ? '' : MARK[row.kind === 'changed' ? 'removed' : row.kind]) : row.kind === 'removed' ? '' : MARK[row.kind === 'changed' ? 'added' : row.kind]) : ''}
      </Box>
      <Box component="span" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', minWidth: 0 }}>
        {text}
        {row.kind !== 'same' && text !== null && (
          <Box component="span" sx={visuallyHidden}>
            {' '}
            ({t(`config.compare.kinds.${side === 'left' ? (row.kind === 'changed' ? 'removed' : row.kind) : row.kind === 'changed' ? 'added' : row.kind}`)})
          </Box>
        )}
      </Box>
    </Box>
  );
  return (
    <>
      {cell(row.left, 'left')}
      {cell(row.right, 'right')}
    </>
  );
}
