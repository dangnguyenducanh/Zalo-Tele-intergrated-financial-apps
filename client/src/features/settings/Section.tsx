import { Box, Stack, Typography } from '@mui/material';
import { useId, type ReactNode, type Ref } from 'react';

type Props = {
  id: string; // the anchor the sub-nav jumps to (/settings#chats)
  title: string;
  description?: ReactNode;
  aside?: ReactNode; // controls at the heading's right (Danh mục: Chi | Thu, Thêm)
  headingRef?: Ref<HTMLHeadingElement>;
  children: ReactNode;
};

// One part of /settings: an h2 over a 1.5px ink rule, a one-line description, then ruled rows. The heading can take
// focus (tabIndex -1), so a button that leaves with its row can hand focus to the section instead of <body>.
export default function Section({ id, title, description, aside, headingRef, children }: Props) {
  const titleId = useId();
  return (
    <Box component="section" id={id} aria-labelledby={titleId} sx={{ scrollMarginTop: { xs: 80, lg: 24 }, '& + &': { mt: 6.5 } }}>
      <Stack direction="row" useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', gap: 1.5, pb: 1.25, borderBottom: '1.5px solid', borderColor: 'ink' }}>
        <Typography id={titleId} ref={headingRef} tabIndex={-1} variant="h5" component="h2" sx={{ mr: 'auto', outlineOffset: 4 }}>
          {title}
        </Typography>
        {aside}
      </Stack>
      {description && (
        <Typography component="div" sx={{ color: 'text.secondary', mt: 1.5, maxWidth: '40em' }}>
          {description}
        </Typography>
      )}
      {children}
    </Box>
  );
}
