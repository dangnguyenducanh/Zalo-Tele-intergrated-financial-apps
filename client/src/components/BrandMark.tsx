import { Box, Stack, Typography } from '@mui/material';
import { useTranslation } from 'react-i18next';

// The app's own mark: an "F" with an ink dot on a violet square (client/public/favicon.svg draws the same mark). It takes the accent
// and onAccent colours of the theme, so it follows light and dark.
export function BrandMark({ size = 24 }: { size?: number }) {
  return (
    <Box component="svg" viewBox="0 0 24 24" aria-hidden sx={{ width: size, height: size, flexShrink: 0, display: 'block' }}>
      <Box component="rect" width="24" height="24" rx="6" sx={{ fill: (theme) => theme.palette.primary.main }} />
      <Box component="path" d="M8.5 17.5v-11h7M8.5 12h5" fill="none" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" sx={{ stroke: (theme) => theme.palette.primary.contrastText }} />
      <Box component="circle" cx="17" cy="16.6" r="1.7" sx={{ fill: (theme) => theme.palette.primary.contrastText }} />
    </Box>
  );
}

// Mark + name, used in the side drawer and the sign-in pages. Not a heading: each page has its own h1.
export default function Brand({ size = 24 }: { size?: number }) {
  const { t } = useTranslation();
  return (
    <Stack direction="row" spacing={1.25} sx={{ alignItems: 'center', minWidth: 0 }}>
      <BrandMark size={size} />
      <Typography component="span" noWrap sx={{ fontWeight: 600, fontSize: '0.9375rem', letterSpacing: '-0.01em' }}>
        {t('appName')}
      </Typography>
    </Stack>
  );
}
