import { Box, Button, ButtonBase, Drawer, IconButton, Toolbar, Typography } from '@mui/material';
import { Menu, X, LogOut } from '@/components/icons';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { matchPath, NavLink, useLocation } from 'react-router';
import { useAuth } from '@/auth/useAuth';
import LanguageSwitch from './LanguageSwitch';
import NavList from './NavList';
import { ICON, navItemsFor, type NavItem } from './navItems';
import ThemeToggle from './ThemeToggle';
import UserAvatar from './UserAvatar';
import { useLogOut } from './useLogOut';
import { usePendingDrafts } from './usePendingDrafts';

export const BOTTOM_NAV_HEIGHT = 68;

// Phone (< md): the bottom bar, full width on the sidebar colour with a hairline above it: four tabs and "Thêm" (More), which opens the other
// pages in a bottom sheet, with the signed-in user, the theme, the language and Log out under them (the phone's top bar has room for none of
// those). The sheet is a modal (MUI Drawer): focus moves into it, Escape and the backdrop close it, and focus returns to "Thêm" afterwards.
export default function BottomNav() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { pathname } = useLocation();
  const logOut = useLogOut();
  const [moreOpen, setMoreOpen] = useState(false);

  const items = navItemsFor(user);
  const tabs = items.filter((item) => item.inBottomNav);
  const others = items.filter((item) => !item.inBottomNav);
  const isCurrent = (to: string) => matchPath({ path: to, end: to === '/' }, pathname) !== null;
  const moreIsCurrent = others.some((item) => isCurrent(item.to));

  return (
    <>
      <Box
        component="nav"
        aria-label={t('nav.label')}
        sx={{
          position: 'fixed',
          insetInline: 0,
          bottom: 0,
          zIndex: 'appBar',
          display: 'grid',
          gridTemplateColumns: 'repeat(5, minmax(0, 1fr))',
          height: `calc(${BOTTOM_NAV_HEIGHT}px + env(safe-area-inset-bottom))`,
          boxSizing: 'border-box',
          px: 0.5,
          pt: 1,
          pb: 'calc(10px + env(safe-area-inset-bottom))',
          bgcolor: 'sidebar',
          borderTop: 1,
          borderColor: 'divider',
        }}
      >
        {tabs.map((tab) => (tab.drafts ? <DraftsTab key={tab.to} tab={tab} /> : <Tab key={tab.to} tab={tab} />))}
        <ButtonBase onClick={() => setMoreOpen(true)} aria-haspopup="dialog" aria-expanded={moreOpen} sx={tabSx} className={moreIsCurrent ? 'current' : undefined}>
          <TabFace icon={<Menu {...ICON} size={20} />} label={t('nav.more')} />
        </ButtonBase>
      </Box>
      <Drawer
        anchor="bottom"
        open={moreOpen}
        onClose={() => setMoreOpen(false)}
        slotProps={{ paper: { role: 'dialog', 'aria-modal': true, 'aria-labelledby': 'more-title', sx: { pb: 'env(safe-area-inset-bottom)', maxHeight: '90dvh', borderTopLeftRadius: 12, borderTopRightRadius: 12 } } }}
      >
        <Toolbar sx={{ justifyContent: 'space-between', pl: 2.5, pr: 1.5 }}>
          <Typography id="more-title" variant="h3" component="h2">
            {t('nav.moreTitle')}
          </Typography>
          <IconButton aria-label={t('close')} onClick={() => setMoreOpen(false)}>
            <X {...ICON} />
          </IconButton>
        </Toolbar>
        <Box component="nav" aria-label={t('nav.moreTitle')} sx={{ px: 1.5 }}>
          <NavList items={others} onNavigate={() => setMoreOpen(false)} />
        </Box>
        {user && (
          <Box sx={{ mt: 1.5, px: 2.5, py: 2, display: 'flex', flexDirection: 'column', gap: 1.5, borderTop: 1, borderColor: 'divider' }}>
            <Box sx={{ display: 'flex', gap: 1.25, alignItems: 'center', minWidth: 0 }}>
              <UserAvatar name={user.name} />
              <Box sx={{ minWidth: 0 }}>
                <Typography noWrap sx={{ fontWeight: 500 }}>
                  {user.name}
                </Typography>
                <Typography noWrap sx={{ fontSize: 12, lineHeight: '16px', color: 'ink3' }}>
                  {user.email}
                </Typography>
              </Box>
            </Box>
            <Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>
              <ThemeToggle />
              <LanguageSwitch />
              <Button variant="outlined" onClick={() => void logOut()} startIcon={<LogOut size={16} strokeWidth={1.75} aria-hidden />} sx={{ ml: 'auto' }}>
                {t('account.logout')}
              </Button>
            </Box>
          </Box>
        )}
      </Drawer>
    </>
  );
}

function DraftsTab({ tab }: { tab: NavItem }) {
  return <Tab tab={tab} count={usePendingDrafts()} />;
}

// One tab: the icon on a 48 × 28 pill (accentSoft when it is the current page), the name under it in 11 px; the draft count is a badge on the icon.
function Tab({ tab, count = 0 }: { tab: NavItem; count?: number }) {
  const { t } = useTranslation();
  const label = t(tab.shortKey ?? tab.labelKey);
  return (
    <ButtonBase
      component={NavLink}
      to={tab.to}
      end={tab.to === '/'}
      // The count is read out with the name ("Hộp thư, 4 bản nháp đang chờ"); the name still starts with the visible text.
      aria-label={count > 0 ? `${label}, ${t('nav.pending', { count })}` : undefined}
      sx={tabSx}
    >
      <TabFace icon={tab.icon} label={label} count={count} />
    </ButtonBase>
  );
}

function TabFace({ icon, label, count = 0 }: { icon: React.ReactNode; label: string; count?: number }) {
  return (
    <>
      <Box className="pill" sx={{ display: 'grid', placeItems: 'center', width: 48, height: 28, borderRadius: '8px' }}>
        {icon}
      </Box>
      <Box component="span" sx={{ maxWidth: '100%', px: 0.25, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {label}
      </Box>
      {/* After the name in the page (drawn on the icon), with a space between: the visible text reads "Hộp thư 4" (WCAG 2.5.3). */}
      {count > 0 && ' '}
      {count > 0 && (
        <Box
          component="span"
          aria-hidden
          sx={{ position: 'absolute', top: -3, left: 'calc(50% + 8px)', minWidth: 17, height: 17, px: 0.5, borderRadius: '9px', bgcolor: 'primary.main', color: 'primary.contrastText', fontSize: 10, lineHeight: '17px', fontWeight: 600, textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}
        >
          {count > 99 ? '99+' : count}
        </Box>
      )}
    </>
  );
}

// The current page (aria-current from NavLink, or .current on "Thêm" when a page under it is open): accent text, semibold, accentSoft pill behind the icon.
const tabSx = {
  position: 'relative',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'flex-start',
  gap: 0.5,
  minWidth: 0,
  fontSize: 11,
  lineHeight: '14px',
  fontWeight: 500,
  color: 'text.secondary',
  borderRadius: '8px',
  '&[aria-current="page"], &.current': { color: 'primary.main', fontWeight: 600 },
  '&[aria-current="page"] .pill, &.current .pill': { bgcolor: 'accentSoft' },
} as const;
