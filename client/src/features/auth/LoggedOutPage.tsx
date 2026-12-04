import { Box, Button, Stack, Typography } from '@mui/material';
import { Trans, useTranslation } from 'react-i18next';
import { Navigate, Link as RouterLink, useLocation } from 'react-router';
import { useAuth } from '@/auth/useAuth';
import AuthLayout from './AuthLayout';

// Where "Log out" lands (navigate('/logged-out', { state: { email } })): says what was cleared from this device and
// that the chat bots keep recording. The address comes only from the navigation state, so a reload or a shared
// link shows the sentence without it. Someone still logged in has nothing to read here and goes home.
export default function LoggedOutPage() {
  const { t } = useTranslation('auth');
  const { status } = useAuth();
  const email = (useLocation().state as { email?: unknown } | null)?.email;
  const known = typeof email === 'string' && email !== '' ? email : null;

  if (status === 'authenticated') return <Navigate to="/" replace />;

  const body = { fontSize: '1rem', color: 'text.secondary', overflowWrap: 'anywhere' } as const;
  return (
    <AuthLayout title={t('loggedOut.title')}>
      <Typography sx={{ ...body, mt: '14px' }}>
        {known ? (
          <Trans t={t} i18nKey="loggedOut.cleared" values={{ email: known }} components={{ b: <Box component="b" sx={{ fontWeight: 600, color: 'text.primary' }} /> }} />
        ) : (
          t('loggedOut.clearedNoEmail')
        )}
      </Typography>
      <Typography sx={{ ...body, mt: '10px' }}>{t('loggedOut.bots')}</Typography>
      <Stack sx={{ mt: 4, gap: '10px' }}>
        <Button component={RouterLink} to="/login" state={known ? { email: known } : undefined} variant="contained" size="large" fullWidth>
          {t('loggedOut.again')}
        </Button>
        <Button component={RouterLink} to="/login" variant="outlined" size="large" fullWidth>
          {t('loggedOut.other')}
        </Button>
      </Stack>
    </AuthLayout>
  );
}
