import { AppBar, Box, Container, Link, Toolbar, useMediaQuery, useTheme } from '@mui/material';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { matchPath, Outlet, useLocation } from 'react-router';
import { useAppDispatch } from '@/app/hooks';
import { assistantOpened } from '@/app/uiSlice';
import { useAuth } from '@/auth/useAuth';
import AssistantDrawer from '@/features/assistant/AssistantDrawer';
import AppSnackbar from './AppSnackbar';
import AskCopilot from './AskCopilot';
import BottomNav, { BOTTOM_NAV_HEIGHT } from './BottomNav';
import LanguageSwitch from './LanguageSwitch';
import MonthPicker from './MonthPicker';
import NavDrawer, { DRAWER_WIDTH } from './NavDrawer';
import { navItemsFor } from './navItems';
import { TitleSlot } from './titleSlot';
import ThemeToggle from './ThemeToggle';

// What the "/" key leaves alone: a field the user may be typing into.
const TYPING = 'input, textarea, select, [contenteditable], [role="textbox"], [role="combobox"], [role="searchbox"], [role="spinbutton"]';

// What the "/" key also leaves alone: something already open on top of the page that has the keyboard (the assistant itself, a form dialog, the
// account menu, a select's list). Opening the drawer over a menu would stack the two.
const OPEN_OVERLAY = '[role="dialog"], [role="menu"], [role="listbox"]';

// "/" opens the assistant from anywhere, unless the user is typing in a field, a dialog, menu or list is open or a modifier is held (so the
// browser's own shortcuts keep working).
function useSlashOpensAssistant() {
  const dispatch = useAppDispatch();
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
      if ((event.target as Element | null)?.closest?.(TYPING) || document.querySelector(OPEN_OVERLAY)) return;
      event.preventDefault(); // no "quick find" in Firefox
      dispatch(assistantOpened());
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [dispatch]);
}

// The frame around every logged-in page (docs/05 §5.4, docs/02 §2.16):
// desktop (≥ md) = permanent side drawer + a 64 px top bar (page title, month, theme, language);
// phone (< md) = a 56 px top bar (page title, month, the assistant icon) + the bottom navigation.
// The page title is the page's own h1 (PageTitle), drawn into the bar through the TitleSlot.
export default function AppLayout() {
  const { t } = useTranslation();
  const theme = useTheme();
  const { user } = useAuth();
  const { pathname } = useLocation();
  const isDesktop = useMediaQuery(theme.breakpoints.up('md'));
  const [titleSlot, setTitleSlot] = useState<HTMLElement | null>(null);
  const barHeight = isDesktop ? 64 : 56;
  const hasMonth = navItemsFor(user).some((item) => item.month && matchPath({ path: item.to, end: true }, pathname));
  useSlashOpensAssistant();

  return (
    <TitleSlot value={titleSlot}>
      <Box sx={{ display: 'flex', minHeight: '100dvh' }}>
        <Link href="#main" sx={skipLinkSx}>
          {t('skipToContent')}
        </Link>
        <AppBar component="header" position="fixed" color="inherit" elevation={0} sx={{ height: barHeight, boxSizing: 'border-box', borderBottom: 1, borderColor: 'divider', width: { md: `calc(100% - ${DRAWER_WIDTH}px)` }, ml: { md: `${DRAWER_WIDTH}px` } }}>
          <Toolbar disableGutters sx={{ height: '100%', minHeight: '0 !important', gap: 1.5, pl: { xs: 2.5, md: 3, lg: 5 }, pr: { xs: 1.5, md: 3, lg: 5 } }}>
            <Box ref={setTitleSlot} sx={{ display: 'flex', alignItems: 'center', flex: '1 1 auto', minWidth: 0 }} />
            {hasMonth && <MonthPicker compact={!isDesktop} />}
            {isDesktop ? (
              <Box sx={{ display: 'flex', alignItems: 'center', flexShrink: 0 }}>
                <ThemeToggle />
                <LanguageSwitch />
              </Box>
            ) : (
              <AskCopilot variant="icon" />
            )}
          </Toolbar>
        </AppBar>
        {isDesktop && <NavDrawer />}
        <Box component="main" id="main" tabIndex={-1} sx={{ flexGrow: 1, minWidth: 0, pt: `${barHeight}px`, pb: { xs: `calc(${BOTTOM_NAV_HEIGHT}px + env(safe-area-inset-bottom))`, md: 0 }, outline: 'none' }}>
          <Container maxWidth="xl" disableGutters sx={{ py: { xs: 2.5, md: 4 }, px: { xs: 2.5, md: 3, lg: 5 } }}>
            <Outlet />
          </Container>
        </Box>
        {!isDesktop && <BottomNav />}
        <AssistantDrawer />
        <AppSnackbar />
      </Box>
    </TitleSlot>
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
