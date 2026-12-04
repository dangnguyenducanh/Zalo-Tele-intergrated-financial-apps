import { Box, Link, Pagination, Table, TableBody, TableCell, TableHead, TableRow } from '@mui/material';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import ChatLogo, { type ChatApp } from '@/components/ChatLogo';
import { needsYouSx } from '@/theme/theme';
import type { TraceList as List, TraceRow } from './adminApi';
import { Ms, StatusChip } from './traceParts';
import { useMoment, visuallyHidden } from './traceUtils';

export const PAGE_SIZE = 20;
const LOGOS: string[] = ['telegram', 'zalo', 'whatsapp'] satisfies ChatApp[];

type Props = { data: List; selectedId: string | null; page: number; onOpen: (id: string) => void; onPage: (page: number) => void };

// The list (docs/05 §5.12.2) as ledger rows: the question (a real button, so Enter opens a trace; a click anywhere in the row does too) over a quiet line of time · user ·
// channel · skill · tokens, and on the right the status chip and the total ms. The open trace is the white row with the yellow marker. Newest first, 20 a page. The column
// headers are there for a screen reader only: the row says what each part is.
export default function TraceList({ data, selectedId, page, onOpen, onPage }: Props) {
  const { t } = useTranslation('monitoring');
  const moment = useMoment();
  const captionId = useId();
  const pageCount = Math.ceil(data.total / PAGE_SIZE);
  const none = t('traces.none');

  return (
    <>
      <Box role="region" aria-labelledby={captionId} tabIndex={0}>
        <Table sx={{ '& .MuiTableCell-root': { py: 1.5, verticalAlign: 'top' } }}>
          <caption id={captionId} style={{ captionSide: 'bottom', textAlign: 'start', padding: '12px 0 0', fontSize: '0.8125rem' }}>
            {t('traces.caption', { count: data.total })}
          </caption>
          <TableHead sx={{ '& th': visuallyHidden }}>
            <TableRow>
              <TableCell>{t('traces.columns.question')}</TableCell>
              <TableCell>{t('traces.columns.status')}</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {data.items.length === 0 && (
              <TableRow>
                <TableCell colSpan={2} sx={{ px: 0 }}>
                  {t('traces.empty')}
                </TableCell>
              </TableRow>
            )}
            {data.items.map((row) => {
              const open = row.id === selectedId;
              return (
                <TableRow key={row.id} onClick={() => onOpen(row.id)} sx={{ cursor: 'pointer', ...(open && { bgcolor: 'background.paper' }) }}>
                  <TableCell component="th" scope="row" sx={{ width: '100%', maxWidth: 0, pl: open ? 2 : 0, pr: 0, ...(open && needsYouSx) }}>
                    <Link
                      component="button"
                      type="button"
                      underline="none"
                      aria-current={open ? 'true' : undefined}
                      onClick={() => onOpen(row.id)}
                      sx={{ display: '-webkit-box', WebkitLineClamp: 1, WebkitBoxOrient: 'vertical', overflow: 'hidden', maxWidth: '100%', textAlign: 'start', overflowWrap: 'anywhere', color: 'text.primary', fontWeight: 600, fontSize: '0.90625rem' }}
                    >
                      {questionOf(row, t)}
                    </Link>
                    <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 0.75, mt: 0.25, fontSize: '0.8125rem', fontWeight: 400, color: 'ink3' }}>
                      <span>{moment(row.createdAt)}</span>·<Box component="span" sx={{ overflowWrap: 'anywhere' }}>{row.userEmail ?? none}</Box>·
                      {row.channel && LOGOS.includes(row.channel) ? (
                        <>
                          <ChatLogo app={row.channel as ChatApp} size={13} />
                          <Box component="span" sx={visuallyHidden}>
                            {t(`traces.channels.${row.channel}`)}
                          </Box>
                        </>
                      ) : (
                        <span>{row.channel ? t(`traces.channels.${row.channel}`, { defaultValue: row.channel }) : none}</span>
                      )}
                      ·<Box component="span" sx={{ overflowWrap: 'anywhere' }}>{row.skillCode ?? none}</Box>
                      {row.promptTokens !== null && (
                        <>
                          ·
                          <span>
                            <Box component="span" sx={visuallyHidden}>
                              {`${t('traces.columns.tokens')} `}
                            </Box>
                            {t('traces.tokens', { prompt: row.promptTokens, completion: row.completionTokens ?? 0 })}
                          </span>
                        </>
                      )}
                    </Box>
                  </TableCell>
                  <TableCell sx={{ pl: 1.5, pr: 2 }}>
                    <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 0.5, fontSize: '0.8125rem' }}>
                      <StatusChip status={row.status} degradedCount={row.degradedCount} />
                      <Ms ms={row.ms} />
                    </Box>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </Box>
      {pageCount > 1 && (
        <Pagination
          size="small"
          sx={{ mt: 1.5 }}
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
