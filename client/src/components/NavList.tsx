import { Box, List, ListItemButton, ListItemIcon, ListItemText } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { NavLink } from 'react-router';
import type { NavItem } from './navItems';
import { usePendingDrafts } from './usePendingDrafts';

// A list of page links. NavLink marks the current page with aria-current="page"; it is drawn as an accentSoft item with accent
// text and a heavier weight, not by colour alone (modern-web-guidance `navbar`). Items are 36 px high.
export default function NavList({ items, onNavigate }: { items: NavItem[]; onNavigate?: () => void }) {
  return (
    <List sx={{ display: 'flex', flexDirection: 'column', gap: '2px', p: 0 }}>
      {items.map((item) => (
        <li key={item.to}>{item.drafts ? <DraftsRow item={item} onNavigate={onNavigate} /> : <Row item={item} onNavigate={onNavigate} />}</li>
      ))}
    </List>
  );
}

// The Bot inbox item asks for the count itself, so the other rows do not subscribe to it.
function DraftsRow(props: { item: NavItem; onNavigate?: () => void }) {
  return <Row {...props} count={usePendingDrafts()} />;
}

function Row({ item, count = 0, onNavigate }: { item: NavItem; count?: number; onNavigate?: () => void }) {
  const { t } = useTranslation();
  const label = t(item.labelKey);
  return (
    <ListItemButton
      component={NavLink}
      to={item.to}
      end={item.to === '/'}
      onClick={onNavigate}
      // The count is read out with the name ("Hộp thư bot, 4 bản nháp đang chờ"); the name still starts with the visible text.
      aria-label={count > 0 ? `${label}, ${t('nav.pending', { count })}` : undefined}
      sx={(theme) => ({
        minHeight: 36,
        height: 36,
        py: 0,
        px: 1.25,
        gap: 1.5,
        color: 'text.secondary',
        '& .MuiListItemIcon-root': { color: 'inherit', minWidth: 0 },
        '& .MuiListItemText-root': { m: 0, minWidth: 0 },
        '& .MuiListItemText-primary': { fontSize: '0.875rem', lineHeight: '1.25rem', fontWeight: 500 },
        '&:hover': { bgcolor: 'divider', color: 'text.primary' },
        '&[aria-current="page"], &[aria-current="page"]:hover': { bgcolor: theme.palette.accentSoft, color: 'primary.main', '& .MuiListItemText-primary': { fontWeight: 600 } },
      })}
    >
      <ListItemIcon>{item.icon}</ListItemIcon>
      <ListItemText primary={label} />
      {count > 0 && ' ' /* the space between the name and the count, for the visible text (WCAG 2.5.3) */}
      {count > 0 && (
        <Box
          component="span"
          aria-hidden
          sx={{ ml: 'auto', minWidth: 20, height: 20, px: 0.75, borderRadius: '10px', bgcolor: 'primary.main', color: 'primary.contrastText', fontSize: 12, lineHeight: '20px', fontWeight: 600, textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}
        >
          {count > 99 ? '99+' : count}
        </Box>
      )}
    </ListItemButton>
  );
}
