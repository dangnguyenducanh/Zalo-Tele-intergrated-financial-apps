import { Box } from '@mui/material';
import type { SxProps, Theme } from '@mui/material';
import { NavLink, useLocation } from 'react-router';
import { FONT_MONO, markSx } from '@/theme/theme';
import { isCurrent, useNavLabel, type NavItem } from './navItems';

// The yellow count of drafts waiting. Decorative: the link's accessible name says it in words.
export function DraftBadge({ count, sx }: { count: number; sx?: SxProps<Theme> }) {
  return (
    <Box
      component="span"
      aria-hidden
      sx={[{ font: `600 12px/18px ${FONT_MONO}`, bgcolor: 'mark', color: 'onMark', borderRadius: '4px', px: '6px' }, ...(Array.isArray(sx) ? sx : [sx])]}
    >
      {count}
    </Box>
  );
}

// Page links of the rail and the account sheet. NavLink sets aria-current="page" on the current one, which is shown by
// ink, weight and the highlighter behind its label (not by colour alone).
export default function NavList({ items, drafts = 0, dense, onNavigate }: { items: NavItem[]; drafts?: number; dense?: boolean; onNavigate?: () => void }) {
  const navLabel = useNavLabel();
  const { pathname } = useLocation();
  return (
    <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
      {items.map((item) => {
        const { label, name } = navLabel(item, drafts);
        const isActive = isCurrent(item.to, pathname);
        return (
          <li key={item.to}>
            <Box
              component={NavLink}
              to={item.to}
              end={item.to === '/'}
              aria-label={name}
              onClick={onNavigate}
              sx={{
                display: 'flex',
                alignItems: 'center',
                gap: '12px',
                py: dense ? '7px' : '9px',
                px: '10px',
                borderRadius: '6px',
                color: 'text.secondary',
                fontWeight: 500,
                fontSize: dense ? '0.90625rem' : '0.96875rem',
                textDecoration: 'none',
                '&:hover': { bgcolor: 'panel2', color: 'ink' },
                '& svg': { flexShrink: 0 },
                '&[aria-current="page"]': { color: 'ink', fontWeight: 650 },
              }}
            >
              {item.icon}
              <Box component="span" sx={isActive ? markSx : { minWidth: 0, overflowWrap: 'anywhere' }}>
                {label}
              </Box>
              {item.drafts && drafts > 0 && <DraftBadge count={drafts} sx={{ ml: 'auto' }} />}
            </Box>
          </li>
        );
      })}
    </Box>
  );
}
