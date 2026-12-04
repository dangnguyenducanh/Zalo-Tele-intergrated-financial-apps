import { Box, Link, useMediaQuery, useTheme } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { Outlet } from 'react-router';
import AssistantDrawer from '@/features/assistant/AssistantDrawer';
import AppSnackbar from './AppSnackbar';
import BottomNav from './BottomNav';
import Brand from './BrandMark';
import NavDrawer from './NavDrawer';
import UserMenu from './UserMenu';

// The frame around every logged-in page (docs/05 §5.4):
// desktop (≥ md) = the left rail and the page, no top bar; phone (< md) = a slim top bar (brand + account) and four tabs
// at the bottom. Copilot floats above both (AssistantDrawer).
export default function AppLayout() {
  const { t } = useTranslation();
  const theme = useTheme();
  const isDesktop = useMediaQuery(theme.breakpoints.up('md'));

  return (
    <Box sx={{ display: 'flex', minHeight: '100dvh', bgcolor: 'background.default' }}>
      <Link href="#main" sx={skipLinkSx}>
        {t('skipToContent')}
      </Link>
      {isDesktop && <NavDrawer />}
      <Box sx={{ flexGrow: 1, minWidth: 0 }}>
        {!isDesktop && (
          <Box
            component="header"
            sx={{
              position: 'sticky',
              top: 0,
              zIndex: 'appBar',
              height: 58,
              display: 'flex',
              alignItems: 'center',
              gap: 1,
              p: '0 12px 0 20px',
              bgcolor: 'background.default',
              borderBottom: 1,
              borderColor: 'rule',
            }}
          >
            <Brand size={26} />
            <Box sx={{ ml: 'auto' }}>
              <UserMenu variant="avatar" />
            </Box>
          </Box>
        )}
        <Box component="main" id="main" tabIndex={-1} sx={{ outline: 'none', p: { xs: '24px 20px 120px', md: '40px 64px 128px' } }}>
          <Box sx={{ maxWidth: 1200 }}>
            <Outlet />
          </Box>
        </Box>
      </Box>
      {!isDesktop && <BottomNav />}
      <AssistantDrawer />
      <AppSnackbar />
    </Box>
  );
}

// Hidden until it receives keyboard focus (accessibility: skip repeated navigation).
const skipLinkSx = {
  position: 'absolute',
  left: 8,
  top: -48,
  zIndex: 'tooltip',
  p: 1,
  bgcolor: 'background.paper',
  '&:focus': { top: 8 },
} as const;
