import { Alert, Button, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, TextField } from '@mui/material';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { NOTE_MAX } from './configParts';

type Props = {
  open: boolean;
  saving: boolean;
  error: string | null; // the translated error of a failed save: the agent's reason for CONFIG_INVALID as it sent it
  warn: boolean; // editing text warns that the skill eval is skipped
  onClose: () => void;
  onSave: (note: string) => void;
};

// The save dialog (docs/05 §5.12.5): an optional note (200 characters) and, for an edit of text, the warning that saving here skips the skill eval, tied to the dialog with
// aria-describedby. A CONFIG_INVALID reason is shown in an alert and the draft stays: nothing was saved. Focus returns to the Save button when it closes (MUI does that).
export default function SaveConfigDialog({ open, saving, error, warn, onClose, onSave }: Props) {
  const { t } = useTranslation('monitoring');
  const [note, setNote] = useState('');
  const title = useId();
  const warning = useId();
  return (
    <Dialog open={open} onClose={saving ? undefined : onClose} aria-labelledby={title} aria-describedby={warn ? warning : undefined} fullWidth maxWidth="sm">
      <DialogTitle id={title}>{t('config.save.title')}</DialogTitle>
      <DialogContent>
        {warn && (
          <DialogContentText id={warning} sx={{ mb: 2 }}>
            {t('config.save.warning')}
          </DialogContentText>
        )}
        {error && (
          <Alert severity="error" role="alert" sx={{ mb: 2, overflowWrap: 'anywhere' }}>
            {error}
          </Alert>
        )}
        <TextField
          autoFocus
          fullWidth
          size="small"
          label={t('config.save.note')}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          helperText={t('config.save.noteCount', { count: note.length, max: NOTE_MAX })}
          slotProps={{ htmlInput: { maxLength: NOTE_MAX } }}
        />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={saving}>
          {t('common:cancel')}
        </Button>
        <Button variant="contained" loading={saving} onClick={() => onSave(note.trim())}>
          {t('config.save.confirm')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
