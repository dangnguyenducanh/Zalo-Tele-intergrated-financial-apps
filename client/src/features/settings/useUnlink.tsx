import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppDispatch } from '@/app/hooks';
import { showSnackbar } from '@/app/uiSlice';
import ConfirmDialog from '@/components/ConfirmDialog';
import { nameOf, useDeleteChatLinkMutation, type ChatLink } from '@/features/bot/botApi';
import { apiErrorMessage } from '@/features/categories/helpers';

// Unlink a chat with its confirm (DELETE /chat-links/:id): returns ask(link) and the dialog to render. `onDone` runs after a
// successful unlink, when the button that asked has left with its row, to put focus back on the page.
export function useUnlink(onDone?: () => void) {
  const { t } = useTranslation('bot');
  const dispatch = useAppDispatch();
  const [deleteChatLink] = useDeleteChatLinkMutation();
  const [unlinking, setUnlinking] = useState<ChatLink | null>(null);

  async function unlink() {
    const link = unlinking;
    setUnlinking(null);
    if (!link) return;
    try {
      await deleteChatLink(link.id).unwrap();
      onDone?.();
      dispatch(showSnackbar({ message: t('accounts.unlinked', { name: nameOf(t, link) }), severity: 'success' }));
    } catch (error) {
      dispatch(showSnackbar({ message: apiErrorMessage(error), severity: 'error' }));
    }
  }

  const dialog = (
    <ConfirmDialog
      open={unlinking !== null}
      title={t('accounts.unlinkTitle')}
      message={unlinking ? t('accounts.unlinkMessage', { name: nameOf(t, unlinking) }) : ''}
      confirmLabel={t('accounts.unlinkConfirm')}
      destructive
      onConfirm={() => void unlink()}
      onCancel={() => setUnlinking(null)}
    />
  );
  return [setUnlinking, dialog] as const;
}

