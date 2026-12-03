import { Box, Drawer } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/auth/useAuth';
import AskCopilot from './AskCopilot';
import Brand from './BrandMark';
import NavList from './NavList';
import { navItemsFor } from './navItems';
import UserMenu from './UserMenu';

export const DRAWER_WIDTH = 240;

// Desktop (≥ md): a permanent side navigation on the sidebar colour. It is always visible, so it is a plain <nav>, not a dialog.
// At the foot, above the signed-in user: "Hỏi Copilot" with its "/" key hint.
export default function NavDrawer() {
  const { t } = useTranslation();
  const { user } = useAuth();
  return (
    <Drawer variant="permanent" sx={{ width: DRAWER_WIDTH, flexShrink: 0, '& .MuiDrawer-paper': { width: DRAWER_WIDTH, boxSizing: 'border-box', px: 1.5, pt: 2.5, pb: 2 } }}>
      <Box sx={{ px: 1.25, pt: 0.25, pb: 3 }}>
        <Brand />
      </Box>
      <nav aria-label={t('nav.label')}>
        <NavList items={navItemsFor(user)} />
      </nav>
      <Box sx={{ mt: 'auto', pt: 1.75, display: 'flex', flexDirection: 'column', gap: 1.75, borderTop: 1, borderColor: 'divider' }}>
        <AskCopilot variant="sidebar" />
        <UserMenu />
      </Box>
    </Drawer>
  );
}
