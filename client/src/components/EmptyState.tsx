import { Box, Stack, Typography } from '@mui/material';
import type { ReactNode } from 'react';

type Props = {
  heading: string;
  description?: string;
  icon?: ReactNode;
  action?: ReactNode;
  headingLevel?: 'h1' | 'h2';
};

// "Nothing here yet", "not allowed" and similar states: quiet, left-aligned, one line and at most one action.
export default function EmptyState({ heading, description, icon, action, headingLevel = 'h1' }: Props) {
  return (
    <Stack spacing={1} sx={{ alignItems: 'flex-start', py: 3, maxWidth: 560 }}>
      {icon && (
        <Box aria-hidden sx={{ color: 'ink3', display: 'flex', '& svg': { width: 22, height: 22 } }}>
          {icon}
        </Box>
      )}
      <Typography variant={headingLevel === 'h1' ? 'h5' : 'h6'} component={headingLevel} sx={{ overflowWrap: 'anywhere' }}>
        {heading}
      </Typography>
      {description && <Typography sx={{ color: 'text.secondary' }}>{description}</Typography>}
      {action && <Box sx={{ pt: 1 }}>{action}</Box>}
    </Stack>
  );
}
