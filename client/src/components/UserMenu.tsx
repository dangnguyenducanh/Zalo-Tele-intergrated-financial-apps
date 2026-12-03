import { Box, ButtonBase, Divider, ListItemIcon, Menu, MenuItem, Typography } from '@mui/material';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { LogOut, Settings } from '@/components/icons';
import { useAuth } from '@/auth/useAuth';
import UserAvatar from './UserAvatar';
import { useLogOut } from './useLogOut';

// The signed-in user at the foot of the side drawer: initials, name and e-mail; it opens the account menu (Settings, Log out).
// The accessible name is what is written on it, then what it is ("Lan lan@example.com – Tài khoản"): no comma between the name and the e-mail,
// and a space between their two lines, so the visible text is a run of the name (axe `label-content-name-mismatch`, WCAG 2.5.3).
export default function UserMenu() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const logOut = useLogOut();
  const close = () => setAnchor(null);
  if (!user) return null;

  return (
    <>
      <ButtonBase
        aria-label={`${user.name} ${user.email} – ${t('account.menu')}`}
        aria-haspopup="menu"
        aria-controls={anchor ? 'account-menu' : undefined}
        aria-expanded={Boolean(anchor)}
        onClick={(event) => setAnchor(event.currentTarget)}
        sx={{ display: 'flex', gap: 1.25, alignItems: 'center', justifyContent: 'flex-start', width: '100%', minWidth: 0, p: 0.5, borderRadius: '8px', textAlign: 'left', '&:hover': { bgcolor: 'divider' } }}
      >
        <UserAvatar name={user.name} />
        <Box sx={{ minWidth: 0, flex: 1 }}>
          <Typography noWrap sx={{ fontSize: '0.875rem', lineHeight: '1.25rem', fontWeight: 500 }}>
            {user.name}
          </Typography>
          {' ' /* the space axe reads between the two lines (a flex column draws none) */}
          <Typography noWrap sx={{ fontSize: 12, lineHeight: '16px', color: 'ink3' }}>
            {user.email}
          </Typography>
        </Box>
      </ButtonBase>
      <Menu id="account-menu" anchorEl={anchor} open={Boolean(anchor)} onClose={close} anchorOrigin={{ vertical: 'top', horizontal: 'left' }} transformOrigin={{ vertical: 'bottom', horizontal: 'left' }}>
        <MenuItem component={Link} to="/settings" onClick={close}>
          <ListItemIcon>
            <Settings size={16} strokeWidth={1.75} aria-hidden />
          </ListItemIcon>
          {t('account.settings')}
        </MenuItem>
        <Divider />
        <MenuItem
          onClick={() => {
            close();
            void logOut();
          }}
        >
          <ListItemIcon>
            <LogOut size={16} strokeWidth={1.75} aria-hidden />
          </ListItemIcon>
          {t('account.logout')}
        </MenuItem>
      </Menu>
    </>
  );
}
