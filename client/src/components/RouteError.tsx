import { Box, Button } from '@mui/material';
import { useTranslation } from 'react-i18next';
import Brand from './BrandMark';
import EmptyState from './EmptyState';

// Shown when a page fails to load or crashes, e.g. its code chunk is gone after a new deploy.
// Reloading fetches the current version of the app.
export default function RouteError() {
  const { t } = useTranslation();
  return (
    <Box component="main" id="main" sx={{ minHeight: '100dvh', bgcolor: 'background.default', p: { xs: '22px 20px', md: '40px 64px' } }}>
      <Brand />
      <Box sx={{ mt: { xs: 8, md: 12 } }}>
        <EmptyState
          heading={t('GENERIC', { ns: 'errors' })}
          action={
            <Button variant="contained" onClick={() => window.location.reload()}>
              {t('reload')}
            </Button>
          }
        />
      </Box>
    </Box>
  );
}
