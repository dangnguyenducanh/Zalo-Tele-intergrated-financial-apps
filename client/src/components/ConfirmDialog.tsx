import { Button, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle } from '@mui/material';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';

type Props = {
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string; // the safe button's words (default "Huỷ" / "Cancel"); the Anthropic dialog says "Thôi" / "Cancel"
  destructive?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
};

// A modal yes/no question. MUI Dialog gives what a native modal <dialog> gives: the page behind is
// inert, focus stays inside, Escape cancels and focus returns to the button that opened it.
// Focus starts on Cancel, so pressing Enter by accident never runs a destructive action.
export default function ConfirmDialog({ open, title, message, confirmLabel, cancelLabel, destructive, onConfirm, onCancel }: Props) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <Dialog
      open={open}
      onClose={onCancel}
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-message`}
      slotProps={{ paper: { sx: { width: 'calc(100% - 32px)', maxWidth: 440, m: 2 } } }}
    >
      <DialogTitle id={`${id}-title`} sx={{ pt: 3, pb: 1, overflowWrap: 'anywhere' }}>
        {title}
      </DialogTitle>
      <DialogContent>
        <DialogContentText id={`${id}-message`} sx={{ color: 'text.secondary', overflowWrap: 'anywhere' }}>
          {message}
        </DialogContentText>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 3, pt: 1, gap: 1, '& > :not(style) ~ :not(style)': { ml: 0 } }}>
        <Button onClick={onCancel} variant="outlined" autoFocus>
          {cancelLabel ?? t('cancel')}
        </Button>
        <Button onClick={onConfirm} variant="contained" color={destructive ? 'error' : 'primary'}>
          {confirmLabel ?? t('confirm')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
