import { Typography } from '@mui/material';
import { useContext, type ReactNode, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { TitleSlot } from './titleSlot';

// A long name in the greeting ("Xin chào, …") breaks anywhere and wraps to a second line, then is cut with an ellipsis: the bar keeps its height.
const titleSx = {
  m: 0,
  minWidth: 0,
  overflow: 'hidden',
  overflowWrap: 'anywhere',
  display: '-webkit-box',
  WebkitBoxOrient: 'vertical',
  WebkitLineClamp: 2,
  outline: 'none',
  fontSize: { xs: '1.125rem', md: '1.375rem' }, // 18/24 on a phone, 22/28 (the title size) on a desktop
  lineHeight: { xs: '1.5rem', md: '1.75rem' },
} as const;

// The page's h1. Every page writes its own, but the h1 is drawn in the top bar (docs/02 §2.16: the bar carries the title, the
// month and the controls), so the content starts straight with the page. Without the shell around it (a test of one page, an error
// screen) it is drawn where it is written. Same element either way: a heading ref, tabIndex and focus work as for any h1.
export default function PageTitle({ children, ref, tabIndex }: { children: ReactNode; ref?: Ref<HTMLHeadingElement>; tabIndex?: number }) {
  const slot = useContext(TitleSlot);
  const heading = (
    <Typography ref={ref} tabIndex={tabIndex} component="h1" variant="h2" sx={titleSx}>
      {children}
    </Typography>
  );
  return slot ? createPortal(heading, slot) : heading;
}
