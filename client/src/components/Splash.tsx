import { Box, LinearProgress } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { BrandMark } from './BrandMark';

// Shown while the session is being restored and while a lazy page loads: the mark, centred, and a thin line under it.
export default function Splash() {
  const { t } = useTranslation();
  return (
    <Box sx={{ display: 'grid', placeItems: 'center', alignContent: 'center', gap: 2, minHeight: '60dvh' }}>
      <BrandMark size={36} />
      <LinearProgress aria-label={t('loading')} sx={{ width: 72, height: 2 }} />
    </Box>
  );
}
