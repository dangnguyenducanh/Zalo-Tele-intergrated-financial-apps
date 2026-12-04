import { Box, Button, Snackbar, Stack, Typography } from '@mui/material';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppDispatch } from '@/app/hooks';
import { showSnackbar } from '@/app/uiSlice';
import { apiErrorMessage } from '@/features/categories/helpers';
import { useRestoreTransactionMutation } from '@/features/transactions/transactionsApi';
import { needsYouSx } from '@/theme/theme';
import { useCancelActionMutation, useConfirmActionMutation, type Action } from './assistantApi';

// What this visit's tap came to. `failed` keeps the error and is translated when it is drawn, so a language switch changes it too.
type Outcome = 'done' | 'cancelled' | 'expired' | 'already' | { failed: unknown };

// The confirm slip of a change the model proposed (C3, docs/05 §5.10.1, docs/02 §2.11.4): its summary, Đồng ý and Không, with the yellow marker while it waits. Nothing changes until Đồng ý. Every
// outcome removes the buttons: done, cancelled, 404 (over, or not this user's) and 409 (answered already) say so on the card; a reloaded thread brings the same
// state from the server. A confirmed delete hands the transaction's id to `onDeleted`, which offers the undo (the drawer keeps it, so it outlives a refetch).
export default function ActionCard({ action, onDeleted }: { action: Action; onDeleted: (transactionId: string) => void }) {
  const { t } = useTranslation('assistant');
  const [confirm] = useConfirmActionMutation();
  const [cancel] = useCancelActionMutation();
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const busy = useRef(false); // a second press while the first is on its way is ignored; a ref, because it must change at once

  const shown: Outcome | null = outcome ?? (action.state === 'pending' ? null : action.state);

  async function answer(yes: boolean) {
    if (busy.current) return;
    busy.current = true;
    try {
      await (yes ? confirm(action.id) : cancel(action.id)).unwrap();
      setOutcome(yes ? 'done' : 'cancelled');
      if (yes && action.kind === 'delete_transaction' && typeof action.args.id === 'string') onDeleted(action.args.id);
    } catch (error) {
      const status = (error as { status?: unknown })?.status;
      setOutcome(status === 404 ? 'expired' : status === 409 ? 'already' : { failed: error });
    } finally {
      busy.current = false;
    }
  }

  const failed = typeof shown === 'object' && shown !== null;
  return (
    <Box
      role="group"
      aria-label={t('action.label')}
      sx={{ alignSelf: 'flex-start', width: '88%', p: '12px 12px 12px 16px', border: 1, borderColor: 'rule', borderRadius: '10px', bgcolor: 'background.paper', fontSize: '14.5px', ...(shown === null && needsYouSx) }}
    >
      <Typography sx={{ fontSize: 'inherit', overflowWrap: 'anywhere' }}>{action.summary}</Typography>
      {shown === null ? (
        <Stack direction="row" useFlexGap spacing={1} sx={{ mt: '10px', flexWrap: 'wrap' }}>
          <Button variant="contained" size="small" aria-label={t('action.confirmLabel', { summary: action.summary })} onClick={() => void answer(true)}>
            {t('action.confirm')}
          </Button>
          <Button variant="outlined" size="small" aria-label={t('action.cancelLabel', { summary: action.summary })} onClick={() => void answer(false)}>
            {t('action.cancel')}
          </Button>
        </Stack>
      ) : (
        <Typography role={failed ? 'alert' : 'status'} variant="body2" sx={{ mt: 1, color: failed ? 'error.main' : shown === 'done' ? 'success.main' : 'text.secondary' }}>
          {failed ? apiErrorMessage(shown.failed) : t(`action.${shown}`)}
        </Typography>
      )}
    </Box>
  );
}

// The undo snackbar after a confirmed delete: the same offer as the Transactions page (restore, 8 seconds). The drawer owns it, not the card, because
// loading the thread again after the confirm gives the card a new key.
export function DeleteUndo({ transactionId, onClose }: { transactionId: string | null; onClose: () => void }) {
  const { t } = useTranslation(['assistant', 'transactions']);
  const dispatch = useAppDispatch();
  const [restore] = useRestoreTransactionMutation();

  async function undo() {
    const id = transactionId;
    onClose();
    if (!id) return;
    try {
      await restore(id).unwrap();
      dispatch(showSnackbar({ message: t('transactions:restored'), severity: 'success' }));
    } catch (error) {
      dispatch(showSnackbar({ message: apiErrorMessage(error), severity: 'error' }));
    }
  }

  return (
    <Snackbar
      key={transactionId ?? 'none'}
      open={transactionId !== null}
      autoHideDuration={8000}
      onClose={(_event, reason) => reason !== 'clickaway' && onClose()}
      message={t('transactions:deleted')}
      action={
        <Button color="inherit" size="small" onClick={() => void undo()}>
          {t('transactions:undo')}
        </Button>
      }
      sx={{ bottom: { xs: 80, md: 24 } }}
    />
  );
}
