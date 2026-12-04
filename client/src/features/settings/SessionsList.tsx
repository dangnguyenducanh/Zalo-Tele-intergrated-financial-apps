import { Alert, Box, Button, Chip, IconButton, Stack, Typography } from '@mui/material';
import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppDispatch, useAppSelector } from '@/app/hooks';
import { showSnackbar } from '@/app/uiSlice';
import ConfirmDialog from '@/components/ConfirmDialog';
import LogOut from 'lucide-react/icons/log-out';
import { apiErrorMessage } from '@/features/categories/helpers';
import { formatDate } from '@/i18n/format';
import { describeDevice } from './device';
import { rowSx } from './rowSx';
import { useGetSessionsQuery, useRevokeOtherSessionsMutation, useRevokeSessionMutation, type Session } from './settingsApi';
import { useLogOut } from './useLogOut';

// Bảo mật › the devices logged in to this account (GET /sessions), newest first, one ruled row each. Any other device can be
// logged out on its own or all at once; this device logs out like the account menu (Đăng xuất thiết bị này).
export default function SessionsList() {
  const { t } = useTranslation('settings');
  const titleId = useId();
  const dispatch = useAppDispatch();
  const language = useAppSelector((s) => s.ui.language);
  const heading = useRef<HTMLHeadingElement>(null);
  const logOut = useLogOut();
  const { data: sessions, isLoading, isError, refetch } = useGetSessionsQuery();
  const [revokeSession] = useRevokeSessionMutation();
  const [revokeOthers] = useRevokeOtherSessionsMutation();
  const [pending, setPending] = useState<Session | 'others' | null>(null); // what the confirm dialog is about

  const deviceName = (session: Session) => describeDevice(session.userAgent) || t('sessions.unknownDevice');
  const others = sessions?.filter((session) => !session.current) ?? [];

  async function confirm() {
    const target = pending;
    setPending(null);
    if (!target) return;
    try {
      if (target === 'others') await revokeOthers().unwrap();
      else await revokeSession(target.id).unwrap();
      heading.current?.focus(); // the button that was used leaves with its row: keep focus on the page, not <body>
      const message = target === 'others' ? t('sessions.loggedOutOthers') : t('sessions.revoked', { device: deviceName(target) });
      dispatch(showSnackbar({ message, severity: 'success' }));
    } catch (error) {
      dispatch(showSnackbar({ message: apiErrorMessage(error), severity: 'error' }));
    }
  }

  return (
    <Box component="section" aria-labelledby={titleId} sx={{ pt: 2.5 }}>
      <Typography id={titleId} ref={heading} tabIndex={-1} variant="h6" component="h3">
        {t('sessions.title')}
      </Typography>
      {isLoading && <Typography sx={{ color: 'text.secondary', mt: 1 }}>{t('common:loading')}</Typography>}
      {isError && (
        <Alert severity="error" sx={{ mt: 1 }} action={<Button onClick={() => void refetch()}>{t('sessions.retry')}</Button>}>
          {t('sessions.loadError')}
        </Alert>
      )}
      {sessions && (
        <Box component="ul" aria-labelledby={titleId} sx={{ listStyle: 'none', m: 0, p: 0 }}>
          {sessions.map((session) => (
            <Box component="li" key={session.id} sx={{ ...rowSx, py: 1.5, display: 'flex', alignItems: 'center', gap: 2, flexWrap: 'wrap' }}>
              <Box sx={{ flex: '1 1 220px', minWidth: 0 }}>
                <Stack direction="row" useFlexGap sx={{ alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                  <Typography sx={{ fontWeight: 500, overflowWrap: 'anywhere' }}>{deviceName(session)}</Typography>
                  {session.current && <Chip size="small" variant="outlined" label={t('sessions.thisDevice')} />}
                </Stack>
                <Typography variant="body2" sx={{ color: 'text.secondary', overflowWrap: 'anywhere' }}>
                  {`${session.ip} · ${t('sessions.lastUsed', { date: formatDate(session.lastUsedAt, language, { dateStyle: 'medium', timeStyle: 'short' }) })}`}
                </Typography>
              </Box>
              {session.current ? (
                <Button size="small" variant="outlined" onClick={() => void logOut()}>
                  {t('sessions.logoutThis')}
                </Button>
              ) : (
                <IconButton aria-label={t('sessions.revoke', { device: deviceName(session) })} onClick={() => setPending(session)}>
                  <LogOut size={18} strokeWidth={1.75} aria-hidden />
                </IconButton>
              )}
            </Box>
          ))}
        </Box>
      )}
      {sessions && others.length === 0 && <Typography sx={{ color: 'text.secondary', mt: 1.5 }}>{t('sessions.onlyThisDevice')}</Typography>}
      {others.length > 0 && (
        <Button variant="outlined" color="error" sx={{ mt: 2 }} onClick={() => setPending('others')}>
          {t('sessions.logoutOthers')}
        </Button>
      )}
      <ConfirmDialog
        open={pending !== null}
        title={t(pending === 'others' ? 'sessions.logoutOthersTitle' : 'sessions.revokeTitle')}
        message={pending === 'others' ? t('sessions.logoutOthersMessage') : pending ? t('sessions.revokeMessage', { device: deviceName(pending) }) : ''}
        confirmLabel={t('sessions.confirm')}
        destructive
        onConfirm={() => void confirm()}
        onCancel={() => setPending(null)}
      />
    </Box>
  );
}
