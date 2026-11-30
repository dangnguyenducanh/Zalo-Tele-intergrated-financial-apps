import { Alert, AlertTitle, Box, Button, Stack } from '@mui/material';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Link as RouterLink } from 'react-router';
import { useAppDispatch } from '@/app/hooks';
import { showSnackbar } from '@/app/uiSlice';
import { apiErrorMessage } from '@/features/categories/helpers';
import { useGetLatestNoticeQuery, useMarkNoticeSeenMutation } from './noticesApi';

// The proactive message (the evening digest, later the reports) on the next visit (docs/02 §2.11.6, docs/05 §5.10.4). The text is
// written by the server in the user's language: plain text with line breaks, shown as is. A failed lookup shows nothing (a
// secondary lookup, docs/05 §5.7); a failed "seen" keeps the banner and says why.
export default function NoticeBanner() {
  const { t } = useTranslation('dashboard');
  const dispatch = useAppDispatch();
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
    <Alert severity="info" role="status" aria-labelledby={titleId} sx={{ mb: 2, '& .MuiAlert-message': { minWidth: 0, flex: 1 } }}>
      <AlertTitle id={titleId}>{t('notice.title')}</AlertTitle>
      <Box sx={{ whiteSpace: 'pre-line', overflowWrap: 'anywhere' }}>{notice.text}</Box>
      <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap', rowGap: 1, mt: 1 }}>
        <Button component={RouterLink} to="/bot" color="inherit" size="small">
          {t('notice.openInbox')}
        </Button>
        <Button color="inherit" size="small" disabled={isLoading} onClick={() => void dismiss(notice.id)}>
          {t('notice.dismiss')}
        </Button>
      </Stack>
    </Alert>
  );
}
