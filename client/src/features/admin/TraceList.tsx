import { Box, Link, Pagination, Table, TableBody, TableCell, TableHead, TableRow, Typography } from '@mui/material';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { formatDate } from '@/i18n/format';
import type { Language } from '@/types/api';
import type { TraceList as List, TraceRow } from './adminApi';
import { Ms, StatusChip } from './traceParts';
import { useWhen } from './traceUtils';
import { tableWrapperSx } from './tableSx';

export const PAGE_SIZE = 20;

type Props = { data: List; selectedId: string | null; page: number; onOpen: (id: string) => void; onPage: (page: number) => void };

// The list (docs/05 §5.12.2): the storage line, then a table that turns into cards in a narrow box (tableSx.ts). The question is a real button, so Enter opens a trace; a click
// anywhere in the row does too. Newest first, 20 a page.
export default function TraceList({ data, selectedId, page, onOpen, onPage }: Props) {
  const { t, i18n } = useTranslation('monitoring');
  const when = useWhen();
  const captionId = useId();
  const pageCount = Math.ceil(data.total / PAGE_SIZE);
  const { usedMb, maxMb, oldestAt } = data.storage;
  const numbers = { used: usedMb.toLocaleString(i18n.language), max: maxMb.toLocaleString(i18n.language) };
  const none = t('traces.none');

  return (
    <>
      <Typography variant="body2" sx={{ color: 'text.secondary', mb: 1 }}>
        {oldestAt ? t('traces.storage', { ...numbers, oldest: formatDate(oldestAt, i18n.language as Language) }) : t('traces.storageEmpty', numbers)}
      </Typography>
      <Box role="region" aria-labelledby={captionId} tabIndex={0} sx={tableWrapperSx}>
        <Table size="small">
          <caption id={captionId} style={{ captionSide: 'top', textAlign: 'start', padding: '8px 0' }}>
            {t('traces.caption', { count: data.total })}
          </caption>
          <TableHead>
            <TableRow>
              <TableCell>{t('traces.columns.time')}</TableCell>
              <TableCell>{t('traces.columns.question')}</TableCell>
              <TableCell>{t('traces.columns.user')}</TableCell>
              <TableCell>{t('traces.columns.channel')}</TableCell>
              <TableCell>{t('traces.columns.skill')}</TableCell>
              <TableCell>{t('traces.columns.status')}</TableCell>
              <TableCell>{t('traces.columns.ms')}</TableCell>
              <TableCell>{t('traces.columns.tokens')}</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {data.items.length === 0 && (
              <TableRow>
                <TableCell colSpan={8}>{t('traces.empty')}</TableCell>
              </TableRow>
            )}
            {data.items.map((row) => (
              <TableRow key={row.id} hover selected={row.id === selectedId} onClick={() => onOpen(row.id)} sx={{ cursor: 'pointer' }}>
                <TableCell data-label={t('traces.columns.time')} sx={{ whiteSpace: 'nowrap' }}>
                  {when(row.createdAt)}
                </TableCell>
                <TableCell component="th" scope="row" sx={{ maxWidth: 320 }}>
                  <Link component="button" type="button" underline="hover" aria-current={row.id === selectedId ? 'true' : undefined} onClick={() => onOpen(row.id)} sx={{ textAlign: 'start', overflowWrap: 'anywhere' }}>
                    {questionOf(row, t)}
                  </Link>
                </TableCell>
                <TableCell data-label={t('traces.columns.user')} sx={{ overflowWrap: 'anywhere' }}>
                  {row.userEmail ?? none}
                </TableCell>
                <TableCell data-label={t('traces.columns.channel')}>{row.channel ? t(`traces.channels.${row.channel}`, { defaultValue: row.channel }) : none}</TableCell>
                <TableCell data-label={t('traces.columns.skill')} sx={{ overflowWrap: 'anywhere' }}>
                  {row.skillCode ?? none}
                </TableCell>
                <TableCell data-label={t('traces.columns.status')}>
                  <StatusChip status={row.status} degradedCount={row.degradedCount} />
                </TableCell>
                <TableCell data-label={t('traces.columns.ms')} sx={{ whiteSpace: 'nowrap' }}>
                  <Ms ms={row.ms} />
                </TableCell>
                <TableCell data-label={t('traces.columns.tokens')} sx={{ whiteSpace: 'nowrap' }}>
                  {row.promptTokens === null ? none : t('traces.tokens', { prompt: row.promptTokens, completion: row.completionTokens ?? 0 })}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Box>
      {pageCount > 1 && (
        <Pagination
          sx={{ mt: 2 }}
          count={pageCount}
          page={page}
          onChange={(_event, next) => onPage(next)}
          getItemAriaLabel={(type, number) => t(`traces.pagination.${type}`, { page: number })}
        />
      )}
    </>
  );
}

// The question as a row shows it: its text, "Ảnh hoá đơn / Receipt photo" for a photo, or a dash when a call had no words.
function questionOf(row: TraceRow, t: (key: string) => string): string {
  if (row.kind === 'receipt') return t('traces.receiptPhoto');
  return row.question?.trim() || t('traces.noQuestion');
}
