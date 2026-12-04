import { Alert, Button, IconButton, Typography } from '@mui/material';
import { useId } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import X from 'lucide-react/icons/x';
import { useAppDispatch } from '@/app/hooks';
import { showSnackbar } from '@/app/uiSlice';
import { apiErrorMessage } from '@/features/categories/helpers';
import { useDismissClaimNoticeMutation } from '@/features/link/linkApi';
import { useUnlink } from '@/features/settings/useUnlink';
import { nameOf, useGetChatLinksQuery, type ChatLink } from './botApi';

// The "Not you? [Unlink]" notice of each chat linked from a chat's claim link, until it is dismissed (docs/02 §2.10.3).
// It reads the chat links from the same cache as the Kết nối chat rows. `onDone` puts focus back after a button leaves.
export default function ClaimNotices({ onDone }: { onDone?: () => void }) {
  const { t } = useTranslation('bot');
  const { t: tLink } = useTranslation('link');
  const dispatch = useAppDispatch();
  const idBase = useId();
  const { data: links } = useGetChatLinksQuery();
  const [dismissClaimNotice] = useDismissClaimNoticeMutation();
  const [askUnlink, unlinkDialog] = useUnlink(onDone);

  async function dismiss(link: ChatLink) {
    try {
      await dismissClaimNotice(link.id).unwrap();
    } catch (error) {
      // 404: unlinked meanwhile, and the reload takes the notice away. Anything else is said; the notice stays.
      if ((error as { status?: unknown }).status !== 404) {
        dispatch(showSnackbar({ message: apiErrorMessage(error), severity: 'error' }));
        return;
      }
    }
    onDone?.(); // the button leaves with its notice
  }

  return (
    <>
      {links
        ?.filter((link) => link.viaClaim && !link.claimNoticeDismissedAt)
        .map((link) => (
          // Page content rather than a live alert; each notice is a group named by its own sentence.
          <Alert
            key={link.id}
            role="group"
            aria-labelledby={`${idBase}-${link.id}`}
            severity="warning"
            sx={{ mt: 2, '& .MuiAlert-message': { minWidth: 0, overflowWrap: 'anywhere' } }}
            action={
              <IconButton size="small" color="inherit" aria-label={tLink('notice.dismiss', { name: nameOf(t, link) })} onClick={() => void dismiss(link)}>
                <X size={18} strokeWidth={1.75} aria-hidden />
              </IconButton>
            }
          >
            <Typography id={`${idBase}-${link.id}`} variant="body2">
              <Trans t={tLink} i18nKey="notice.text" components={{ chat: <strong>{nameOf(t, link)}</strong> }} />
            </Typography>
            <Button size="small" variant="outlined" color="inherit" sx={{ mt: 1 }} aria-label={t('accounts.unlink', { name: nameOf(t, link) })} onClick={() => askUnlink(link)}>
              {tLink('notice.unlink')}
            </Button>
          </Alert>
        ))}
      {unlinkDialog}
    </>
  );
}
