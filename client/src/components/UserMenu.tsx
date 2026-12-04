import { Avatar, Box, ButtonBase, Drawer, Popover, Stack, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
import { useId, useState, type ElementType, type MouseEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { useAppSelector } from '@/app/hooks';
import { useAuth } from '@/auth/useAuth';
import { Globe, LogOut, Moon, SlidersHorizontal } from '@/components/icons';
import type { Language, ThemeMode } from '@/types/api';
import { visuallyHidden } from '@/features/dashboard/today';
import { initials } from './initials';
import { useSetLanguage } from './LanguageSwitch';
import NavList from './NavList';
import { ADMIN_NAV, ICON } from './navItems';
import { useSetThemeMode } from './ThemeToggle';

const THEMES: { mode: ThemeMode; key: string }[] = [
  { mode: 'light', key: 'account.themeLight' },
  { mode: 'dark', key: 'account.themeDark' },
  { mode: 'system', key: 'account.themeSystem' },
];

// The account menu: who is logged in, Settings, theme, language, (phone + admin) the admin pages, Log out.
// "rail" = the user block at the foot of the desktop rail, opening a popover above it;
// "avatar" = the avatar in the phone top bar, opening a bottom sheet.
export default function UserMenu({ variant }: { variant: 'rail' | 'avatar' }) {
  const { t } = useTranslation();
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const open = anchor !== null;
  const close = () => setAnchor(null);
  if (!user) return null;
  const letters = initials(user.name);

  async function logOut() {
    const email = user?.email;
    close();
    await logout();
    // After the awaited logout, so this wins over ProtectedRoute's own redirect to /login. No `from` is kept: the next
    // person to log in on this browser starts at /, not on this user's last page and filters (BUG-013).
    await navigate('/logged-out', { replace: true, state: { email } });
  }

  const trigger = {
    'aria-haspopup': 'dialog' as const,
    'aria-expanded': open,
    onClick: (event: MouseEvent<HTMLElement>) => setAnchor(event.currentTarget),
  };

  const content = (
    <AccountContent
      name={user.name}
      email={user.email}
      letters={letters}
      admin={variant === 'avatar' && user.role === 'admin'}
      onNavigate={close}
      onLogout={() => void logOut()}
    />
  );

  return (
    <>
      {variant === 'rail' ? (
        // Named by its own content, so the name is exactly the visible text plus a hidden ", tài khoản"
        // ("Lan Nguyễn lan@… , tài khoản"; WCAG 2.5.3). No aria-label: axe compared one with the avatar's letters.
        <ButtonBase
          {...trigger}
          sx={{ width: '100%', justifyContent: 'flex-start', gap: '10px', p: '8px 10px', borderRadius: '6px', textAlign: 'left', '&:hover': { bgcolor: 'panel2' } }}
        >
          <Avatar aria-hidden sx={{ width: 34, height: 34, fontSize: 13 }}>
            {letters}
          </Avatar>
          <Box sx={{ minWidth: 0 }}>
            <Typography component="span" noWrap sx={{ display: 'block', fontWeight: 600, fontSize: '0.90625rem', lineHeight: 1.3 }}>
              {user.name}
            </Typography>{' '}
            <Typography component="span" noWrap sx={{ display: 'block', fontSize: '0.8125rem', color: 'ink3' }}>
              {user.email}
            </Typography>
            <Box component="span" sx={visuallyHidden}>
              {t('account.open', { who: '' })}
            </Box>
          </Box>
        </ButtonBase>
      ) : (
        // "LN, tài khoản": the visible initials first.
        <ButtonBase {...trigger} aria-label={t('account.open', { who: letters })} sx={{ borderRadius: '50%', p: '3px' }}>
          <Avatar sx={{ width: 32, height: 32, fontSize: 12 }}>{letters}</Avatar>
        </ButtonBase>
      )}
      {variant === 'rail' ? (
        <Popover
          open={open}
          anchorEl={anchor}
          onClose={close}
          anchorOrigin={{ vertical: 'top', horizontal: 'left' }}
          transformOrigin={{ vertical: 'bottom', horizontal: 'left' }}
          slotProps={{ paper: { role: 'dialog', 'aria-label': t('account.menu'), sx: { width: 340, mt: -1, p: '14px 16px 16px', borderRadius: '10px' } } }}
        >
          {content}
        </Popover>
      ) : (
        <Drawer
          anchor="bottom"
          open={open}
          onClose={close}
          slotProps={{
            paper: {
              role: 'dialog',
              'aria-modal': true,
              'aria-label': t('account.menu'),
              sx: { borderRadius: '14px 14px 0 0', p: '10px 20px calc(30px + env(safe-area-inset-bottom))', maxHeight: '90dvh' },
            },
          }}
        >
          <Box aria-hidden sx={{ width: 40, height: 4, borderRadius: '2px', bgcolor: 'rule2', mx: 'auto', mb: 2, flexShrink: 0 }} />
          {content}
        </Drawer>
      )}
    </>
  );
}

type ContentProps = { name: string; email: string; letters: string; admin: boolean; onNavigate: () => void; onLogout: () => void };

function AccountContent({ name, email, letters, admin, onNavigate, onLogout }: ContentProps) {
  const { t } = useTranslation();
  const themeMode = useAppSelector((s) => s.ui.themeMode);
  const language = useAppSelector((s) => s.ui.language);
  const setThemeMode = useSetThemeMode();
  const setLanguage = useSetLanguage();
  const id = useId();

  return (
    <>
      <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center', pb: '14px', borderBottom: 1, borderColor: 'rule', minWidth: 0 }}>
        <Avatar aria-hidden sx={{ width: 44, height: 44, fontSize: 15 }}>
          {letters}
        </Avatar>
        <Box sx={{ minWidth: 0 }}>
          <Typography sx={{ fontWeight: 650, fontSize: '1rem', overflowWrap: 'anywhere' }}>{name}</Typography>
          <Typography sx={{ fontSize: '0.84375rem', color: 'ink3', overflowWrap: 'anywhere' }}>{email}</Typography>
        </Box>
      </Stack>
      <Row component={Link} to="/settings" onClick={onNavigate} icon={<SlidersHorizontal {...ICON} />}>
        {t('account.settings')}
      </Row>
      <Row icon={<Moon {...ICON} />} labelId={`${id}-theme`} label={t('account.appearance')}>
        <ToggleButtonGroup exclusive size="small" value={themeMode} onChange={(_, mode: ThemeMode | null) => mode && setThemeMode(mode)} aria-labelledby={`${id}-theme`}>
          {THEMES.map(({ mode, key }) => (
            <ToggleButton key={mode} value={mode} sx={toggleSx}>
              {t(key)}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
      </Row>
      <Row icon={<Globe {...ICON} />} labelId={`${id}-lang`} label={t('account.language')}>
        <ToggleButtonGroup exclusive size="small" value={language} onChange={(_, lang: Language | null) => lang && setLanguage(lang)} aria-labelledby={`${id}-lang`}>
          <ToggleButton value="vi" lang="vi" sx={toggleSx}>
            Tiếng Việt
          </ToggleButton>
          <ToggleButton value="en" lang="en" sx={toggleSx}>
            English
          </ToggleButton>
        </ToggleButtonGroup>
      </Row>
      {admin && (
        <Box component="nav" aria-labelledby={`${id}-admin`} sx={{ py: 1, borderBottom: 1, borderColor: 'rule' }}>
          <Typography id={`${id}-admin`} sx={{ fontWeight: 600, fontSize: '0.78125rem', color: 'ink3', px: '10px', pt: 1, pb: 0.5 }}>
            {t('nav.admin')}
          </Typography>
          <NavList items={ADMIN_NAV} dense onNavigate={onNavigate} />
        </Box>
      )}
      <Row onClick={onLogout} icon={<LogOut {...ICON} />} danger>
        {t('account.logout')}
      </Row>
      <Typography sx={{ fontSize: '0.8125rem', color: 'ink3', mt: 1.5 }}>{t('account.logoutNote')}</Typography>
    </>
  );
}

const toggleSx = { py: '4px', px: '10px', fontSize: '0.8125rem', whiteSpace: 'nowrap' } as const;

type RowProps = {
  icon: ReactNode;
  children: ReactNode;
  label?: string; // a row holding a control: its visible label, which names the control
  labelId?: string;
  danger?: boolean;
  component?: ElementType;
  to?: string;
  onClick?: () => void;
};

// One line of the menu, split from the next by a hairline: a link, a button, or a label with its control.
function Row({ icon, children, label, labelId, danger, component = 'button', to, onClick }: RowProps) {
  const rowSx = {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'flex-start',
    columnGap: '14px',
    rowGap: 1,
    width: '100%',
    py: '13px',
    px: '2px',
    borderBottom: 1,
    borderColor: 'rule',
    font: 'inherit',
    fontSize: '1rem',
    fontWeight: 500,
    color: danger ? 'error.main' : 'ink',
    textDecoration: 'none',
    '& > svg': { flexShrink: 0 },
  } as const;
  if (label) {
    return (
      <Box sx={rowSx}>
        {icon}
        <span id={labelId}>{label}</span>
        <Box sx={{ ml: 'auto' }}>{children}</Box>
      </Box>
    );
  }
  return (
    <ButtonBase component={component} to={to} onClick={onClick} sx={{ ...rowSx, '&:hover': { bgcolor: 'panel2' } }}>
      {icon}
      {children}
    </ButtonBase>
  );
}
