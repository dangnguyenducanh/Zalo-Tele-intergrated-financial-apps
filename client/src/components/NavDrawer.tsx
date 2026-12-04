import { Box, Typography } from '@mui/material';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/auth/useAuth';
import Brand from './BrandMark';
import NavList from './NavList';
import { ADMIN_NAV, MAIN_NAV, SETTINGS_NAV, useDraftCount } from './navItems';
import UserMenu from './UserMenu';

export const RAIL_WIDTH = 236;

// Desktop (≥ md): the left rail, always visible, so a plain <nav>, not a dialog. Page-coloured, split from the page by
// a hairline: the brand, the four places, (admins) the "Quản trị" group, then Settings and the account at the foot.
export default function NavDrawer() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const drafts = useDraftCount();
  const adminId = useId();
  return (
    <Box
      component="aside"
      sx={{
        width: RAIL_WIDTH,
        flexShrink: 0,
        position: 'sticky',
        top: 0,
        height: '100dvh',
        overflowY: 'auto',
        display: 'flex',
        flexDirection: 'column',
        p: '26px 14px 18px',
        bgcolor: 'background.default',
        borderRight: 1,
        borderColor: 'rule',
      }}
    >
      <Box sx={{ p: '2px 10px 30px' }}>
        <Brand />
      </Box>
      <Box component="nav" aria-label={t('nav.label')} sx={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
        <NavList items={MAIN_NAV} drafts={drafts} />
        {user?.role === 'admin' && (
          <>
            <Typography id={adminId} sx={{ fontWeight: 600, fontSize: '0.78125rem', color: 'ink3', p: '20px 10px 6px' }}>
              {t('nav.admin')}
            </Typography>
            <Box role="group" aria-labelledby={adminId}>
              <NavList items={ADMIN_NAV} dense />
            </Box>
          </>
        )}
        <Box sx={{ flex: 1, minHeight: 24 }} />
        <NavList items={[SETTINGS_NAV]} />
      </Box>
      <Box sx={{ mt: '12px', pt: '6px', borderTop: 1, borderColor: 'rule' }}>
        <UserMenu variant="rail" />
      </Box>
    </Box>
  );
}
