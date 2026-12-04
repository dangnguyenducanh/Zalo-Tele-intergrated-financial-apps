import { Box, Link, Typography } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { Link as RouterLink } from 'react-router';
import Brand from '@/components/BrandMark';
import { displaySx } from '@/theme/theme';

export default function NotFoundPage() {
  const { t } = useTranslation('notFound');
  return (
    <Box component="main" id="main" sx={{ minHeight: '100dvh', bgcolor: 'background.default', p: { xs: '22px 20px', md: '40px 64px' } }}>
      <title>{`${t('title')} · ${t('common:appName')}`}</title>
      <Brand />
      <Box sx={{ mt: { xs: 10, md: 14 }, maxWidth: 560 }}>
        <Typography aria-hidden sx={{ ...displaySx, fontSize: { xs: 88, md: 120 }, lineHeight: 0.95, color: 'ink' }}>
          404
        </Typography>
        <Typography variant="h5" component="h1" sx={{ mt: 2 }}>
          {t('title')}
        </Typography>
        <Typography sx={{ color: 'text.secondary', mt: 1 }}>{t('body')}</Typography>
        <Link component={RouterLink} to="/" sx={{ display: 'inline-block', mt: 3, fontSize: '1rem' }}>
          {t('home')}
        </Link>
      </Box>
    </Box>
  );
}
