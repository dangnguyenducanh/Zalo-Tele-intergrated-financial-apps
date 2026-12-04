import { Box, Stack, Typography } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { FONT_DISPLAY, INK, MARK } from '@/theme/theme';

// Finance Copilot's mark: an F on an ink tile whose middle stroke is the yellow highlighter
// (index.html uses the same SVG as its icon). The tile is ink in both themes, with a hairline so it shows on dark.
export function BrandMark({ size = 28 }: { size?: number }) {
  return (
    <Box component="svg" viewBox="0 0 28 28" aria-hidden sx={{ width: size, height: size, flexShrink: 0, display: 'block' }}>
      <rect width="28" height="28" rx="7" fill={INK} stroke="#28503c" strokeWidth="1" />
      <path d="M9 7h11v3.6h-7.4V21H9z" fill="#f7f7f7" />
      <path d="M15.2 13.2h6.2v3.4h-6.2z" fill={MARK} transform="skewX(-12)" />
    </Box>
  );
}

// Mark + name, used in the rail, the phone top bar and the sign-in pages. Not a heading: each page has its own h1.
export default function Brand({ size = 28 }: { size?: number }) {
  const { t } = useTranslation();
  return (
    <Stack direction="row" spacing={1.25} sx={{ alignItems: 'center', minWidth: 0 }}>
      <BrandMark size={size} />
      <Typography component="span" noWrap sx={{ fontFamily: FONT_DISPLAY, fontWeight: 650, fontSize: size >= 28 ? '1.1875rem' : '1.03rem', letterSpacing: '-0.025em', color: 'ink' }}>
        {t('appName')}
      </Typography>
    </Stack>
  );
}
