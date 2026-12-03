import { Box, Button, IconButton } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { useAppDispatch } from '@/app/hooks';
import { assistantOpened } from '@/app/uiSlice';
import { Sparkles } from '@/components/icons';

// The way into the assistant (docs/05 §5.10.1) from every page: "Hỏi Copilot" with its "/" key hint at the foot of the side drawer, an icon in
// the phone's top bar. The drawer itself is mounted once in AppLayout, which also listens for the "/" key.
export default function AskCopilot({ variant }: { variant: 'sidebar' | 'icon' }) {
  const { t } = useTranslation('assistant');
  const dispatch = useAppDispatch();
  const open = () => dispatch(assistantOpened());

  if (variant === 'icon') {
    return (
      <IconButton aria-label={t('open')} aria-keyshortcuts="/" onClick={open} sx={{ color: 'primary.main', width: 36, height: 36 }}>
        <Sparkles size={18} strokeWidth={1.75} aria-hidden />
      </IconButton>
    );
  }
  return (
    <Button variant="outlined" fullWidth aria-keyshortcuts="/" onClick={open} startIcon={<Sparkles size={18} strokeWidth={1.75} aria-hidden />} sx={{ height: 40, justifyContent: 'flex-start', pl: 1.5, pr: 1.25, gap: 0.5, '& .MuiButton-startIcon': { color: 'primary.main', mr: 0.75 } }}>
      {t('open')}
      {/* The key hint is drawn for the eye; the name stays "Hỏi Copilot" (WCAG 2.5.3) and aria-keyshortcuts tells the rest. */}
      <Box
        component="kbd"
        aria-hidden
        sx={{ ml: 'auto', px: 0.75, py: '3px', fontFamily: 'inherit', fontSize: 11, lineHeight: 1, fontWeight: 500, color: 'text.secondary', bgcolor: 'background.paper', border: 1, borderBottomWidth: 2, borderColor: 'divider', borderRadius: '4px' }}
      >
        /
      </Box>
    </Button>
  );
}
