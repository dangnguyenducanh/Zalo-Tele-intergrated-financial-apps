import { Box } from '@mui/material';
import { initials } from './initials';

// The round initials of the signed-in user (BUG-019, 025: one function, so the drawer and the phone sheet cannot differ).
// The letters are drawn from `data-initials` by CSS, not written as text: they are decoration, and as text inside the account button they
// would count as visible text that its accessible name does not start with (axe `label-content-name-mismatch`, WCAG 2.5.3).
export default function UserAvatar({ name, size = 32 }: { name: string; size?: number }) {
  return (
    <Box
      aria-hidden
      data-initials={initials(name)}
      sx={{
        width: size,
        height: size,
        flexShrink: 0,
        borderRadius: '50%',
        bgcolor: 'accentSoft',
        color: 'primary.main',
        display: 'grid',
        placeItems: 'center',
        fontSize: 12,
        fontWeight: 600,
        '&::before': { content: 'attr(data-initials)' },
      }}
    />
  );
}
