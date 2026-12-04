import { Button } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { useAppDispatch } from '@/app/hooks';
import { assistantOpened } from '@/app/uiSlice';
import Mascot from './Mascot';

// "Hỏi Copilot" beside the month picker on the old Dashboard: it opens the same Copilot as the mascot in the corner.
export default function AssistantButton() {
  const { t } = useTranslation('assistant');
  const dispatch = useAppDispatch();
  return (
    <Button variant="outlined" size="small" onClick={() => dispatch(assistantOpened())} startIcon={<Mascot size={18} />} sx={{ whiteSpace: 'nowrap' }}>
      {t('open')}
    </Button>
  );
}
