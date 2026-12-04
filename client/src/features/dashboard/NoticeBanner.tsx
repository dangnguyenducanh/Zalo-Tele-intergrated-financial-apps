import { Box, Button } from '@mui/material';
import MessageSquare from 'lucide-react/icons/message-square';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppDispatch, useAppSelector } from '@/app/hooks';
import { showSnackbar } from '@/app/uiSlice';
import { apiErrorMessage } from '@/features/categories/helpers';
import { vnToday } from '@/utils/vnToday';
import { useGetLatestNoticeQuery, useMarkNoticeSeenMutation } from './noticesApi';
import { clock, dayWord, ICON } from './today';

// Copilot's proactive message (the evening digest, later the reports) on the next visit (docs/02 §2.11.6, docs/05 §5.10.4),
// as a quiet note: "Copilot nhắn lúc 21:00 hôm qua", the text, and "Đã xem". The text is written by the server in the
// user's language: plain text with line breaks, shown as is. A failed lookup shows nothing (a secondary lookup,
// docs/05 §5.7); a failed "seen" keeps the note and says why.
export default function NoticeBanner() {
  const { t } = useTranslation('dashboard');
  const dispatch = useAppDispatch();
  const language = useAppSelector((s) => s.ui.language);
  const { data: notice } = useGetLatestNoticeQuery();
  const [markSeen, { isLoading }] = useMarkNoticeSeenMutation();
  const titleId = useId();
  if (!notice) return null;

  async function dismiss(id: string) {
    try {
      await markSeen(id).unwrap();
    } catch (error) {
      dispatch(showSnackbar({ message: apiErrorMessage(error), severity: 'error' }));
    }
  }

  return (
    <Box
      role="status"
      aria-labelledby={titleId}
      sx={{ mt: { xs: 5, md: 5.5 }, p: '16px 18px', bgcolor: 'panel2', borderRadius: '8px', display: 'grid', gridTemplateColumns: { xs: 'auto minmax(0, 1fr)', sm: 'auto minmax(0, 1fr) auto' }, gap: { xs: 1.25, sm: 1.75 }, alignItems: 'start', fontSize: '0.90625rem' }}
    >
      <Box sx={{ pt: '2px', color: 'ink' }}>
        <MessageSquare {...ICON} />
      </Box>
      <div>
        <Box component="h3" id={titleId} sx={{ m: 0, font: 'inherit', fontWeight: 600 }}>
          {t('notice.title', { time: clock(notice.createdAt, language), day: dayWord(notice.createdAt, vnToday(), language, t) })}
        </Box>
        <Box sx={{ mt: 0.25, color: 'text.secondary', whiteSpace: 'pre-line', overflowWrap: 'anywhere' }}>{notice.text}</Box>
      </div>
      <Button size="small" disabled={isLoading} sx={{ gridColumn: { xs: 2, sm: 'auto' }, justifySelf: 'start', ml: { xs: -1.5, sm: 0 } }} aria-label={t('notice.dismissName')} onClick={() => void dismiss(notice.id)}>
        {t('notice.dismiss')}
      </Button>
    </Box>
  );
}
