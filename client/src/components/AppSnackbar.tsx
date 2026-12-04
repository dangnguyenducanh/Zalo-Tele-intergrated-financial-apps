import { Box, Button, Snackbar, SnackbarContent } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { useAppDispatch, useAppSelector } from '@/app/hooks';
import { hideSnackbar } from '@/app/uiSlice';
import { CircleAlert } from '@/components/icons';

// Shows uiSlice.snackbar. Any page can call dispatch(showSnackbar({ message, severity })).
// An ink strip with page-coloured text. On phones it sits above the tab bar and leaves room on the right for Copilot.
export default function AppSnackbar() {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const snackbar = useAppSelector((s) => s.ui.snackbar);
  const close = () => dispatch(hideSnackbar());
  const problem = snackbar?.severity === 'error' || snackbar?.severity === 'warning';
  return (
    <Snackbar
      open={snackbar !== null}
      autoHideDuration={6000}
      onClose={close}
      sx={{
        left: { xs: 12, md: 260 },
        right: { xs: 88, md: 'auto' },
        bottom: { xs: 'calc(80px + env(safe-area-inset-bottom))', md: 24 },
      }}
    >
      {snackbar ? (
        <SnackbarContent
          sx={{
            bgcolor: 'ink',
            color: 'background.default',
            borderRadius: '8px',
            fontSize: '0.90625rem',
            p: '6px 8px 6px 16px',
            minWidth: 0,
            width: { xs: '100%', md: 'auto' },
            maxWidth: { md: 560 },
            boxShadow: '0 10px 24px -12px rgba(0, 0, 0, 0.5)',
            flexWrap: 'nowrap',
            // Messages can name a chat or a category, user text with no spaces: wrap it, never run off the screen (BUG-030).
            '& .MuiSnackbarContent-message': { overflowWrap: 'anywhere', minWidth: 0, display: 'flex', gap: 1, alignItems: 'flex-start' },
            '& .MuiSnackbarContent-action': { pl: 1, mr: 0 },
          }}
          message={
            <>
              {problem && (
                <Box component="span" sx={{ color: 'mark', display: 'inline-flex', mt: '2px' }}>
                  <CircleAlert size={16} strokeWidth={1.75} aria-hidden />
                </Box>
              )}
              <span>{snackbar.message}</span>
            </>
          }
          action={
            <Button
              onClick={close}
              sx={{
                color: 'background.default',
                fontWeight: 650,
                minHeight: 32,
                px: 1,
                textDecoration: 'underline',
                textDecorationColor: (theme) => theme.palette.mark,
                textDecorationThickness: 2,
                textUnderlineOffset: 3,
                '&:hover': { bgcolor: 'transparent', color: 'background.default', textDecorationThickness: 3 },
              }}
            >
              {t('close')}
            </Button>
          }
        />
      ) : undefined}
    </Snackbar>
  );
}
