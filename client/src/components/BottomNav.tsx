import { Box } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { NavLink, useLocation } from 'react-router';
import { markSx } from '@/theme/theme';
import { DraftBadge } from './NavList';
import { isCurrent, MAIN_NAV, useDraftCount, useNavLabel } from './navItems';

// Phone (< md): the four places as tabs at the bottom, icon above an always-visible label. The current tab has
// aria-current="page", ink, weight and the highlighter behind its label. Settings and admin pages are in the account sheet.
export default function BottomNav() {
  const { t } = useTranslation();
  const drafts = useDraftCount();
  const navLabel = useNavLabel();
  const { pathname } = useLocation();
  return (
    <Box
      component="nav"
      aria-label={t('nav.label')}
      sx={{
        position: 'fixed',
        insetInline: 0,
        bottom: 0,
        zIndex: 'appBar',
        bgcolor: 'background.paper',
        borderTop: 1,
        borderColor: 'rule',
        p: '8px 6px calc(10px + env(safe-area-inset-bottom))',
      }}
    >
      <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))' }}>
        {MAIN_NAV.map((item) => {
          const { label, name } = navLabel(item, drafts);
          const isActive = isCurrent(item.to, pathname);
          return (
            <li key={item.to}>
              <Box
                component={NavLink}
                to={item.to}
                end={item.to === '/'}
                aria-label={name}
                sx={{
                  position: 'relative',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: '3px',
                  minHeight: 48,
                  justifyContent: 'center',
                  borderRadius: '6px',
                  fontSize: '0.78125rem',
                  fontWeight: 500,
                  color: 'text.secondary',
                  textDecoration: 'none',
                  '& svg': { width: 22, height: 22 },
                  '&[aria-current="page"]': { color: 'ink', fontWeight: 650 },
                }}
              >
                {item.icon}
                <Box component="span" sx={isActive ? markSx : { whiteSpace: 'nowrap' }}>
                  {label}
                </Box>
                {item.drafts && drafts > 0 && (
                  <DraftBadge count={drafts} sx={{ position: 'absolute', top: -4, left: 'calc(50% + 6px)', fontSize: 11, lineHeight: '16px', px: '5px' }} />
                )}
              </Box>
            </li>
          );
        })}
      </Box>
    </Box>
  );
}
