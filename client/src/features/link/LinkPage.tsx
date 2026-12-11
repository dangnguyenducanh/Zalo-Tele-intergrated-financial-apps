import { Alert, Box, Button, CircularProgress, Stack, Typography } from '@mui/material';
import { skipToken } from '@reduxjs/toolkit/query';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router';
import { useAppDispatch, useAppSelector } from '@/app/hooks';
import { showSnackbar } from '@/app/uiSlice';
import { forgetClaimToken, keepClaimToken, readClaimToken } from '@/auth/claimToken';
import { useAuth } from '@/auth/useAuth';
import AppSnackbar from '@/components/AppSnackbar';
import Brand from '@/components/BrandMark';
import LanguageSwitch from '@/components/LanguageSwitch';
import ThemeToggle from '@/components/ThemeToggle';
import { nameOf } from '@/features/bot/botApi';
import { apiErrorMessage } from '@/features/categories/helpers';
import { formatMinutesAgo } from '@/i18n/format';
import { displaySx } from '@/theme/theme';
import { isApiError } from '@/types/api';
import { useClaimChatMutation, usePreviewClaimQuery } from './linkApi';

// /link (docs/02 §2.10.3, docs/05 §5.9.2), opened from a chat's "tap to link" message: which chat would be linked to which
// account, a warning, then Confirm or Cancel. In the sign-in look: the brand, a big question, one sentence, two buttons.
export default function LinkPage() {
  const [params] = useSearchParams();
  const { status } = useAuth();
  const fromUrl = params.get('t');
  if (fromUrl) {
    // Reached by navigating inside the app; at start-up takeClaimTokenFromAddressBar has done this already.
    keepClaimToken(fromUrl);
    return <Navigate to="/link" replace />;
  }
  // Not behind ProtectedRoute, which would copy "?t=…" into the login redirect before this page could remove it.
  if (status !== 'authenticated') return <Navigate to="/login" replace state={{ from: '/link' }} />;
  return (
    <Frame>
      <Claim />
    </Frame>
  );
}

const CHATS = '/settings#chats';
const BIG_BUTTON = { height: 50, fontSize: '1rem' } as const;

// The two answers after which a token can do nothing more, each with its own screen.
const DEAD_ENDS: Record<string, 'expired' | 'alreadyLinked'> = { LINK_TOKEN_INVALID: 'expired', CHAT_ALREADY_LINKED: 'alreadyLinked' };
function deadEndOf(error: unknown) {
  const data = (error as { data?: unknown } | undefined)?.data;
  return isApiError(data) ? DEAD_ENDS[data.error.code] : undefined;
}

function Claim() {
  const { t } = useTranslation('link');
  const { t: tBot } = useTranslation('bot');
  const { user } = useAuth();
  const language = useAppSelector((s) => s.ui.language);
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const warningId = useId();
  const [token] = useState(readClaimToken);
  const { data: chat, error, isFetching, refetch } = usePreviewClaimQuery(token ?? skipToken);
  const [claimChat, claim] = useClaimChatMutation();
  const deadEnd = token ? (deadEndOf(claim.error) ?? deadEndOf(error)) : 'expired';

  useEffect(() => {
    if (deadEnd) forgetClaimToken();
  }, [deadEnd]);

  // Linked chats are listed in Cài đặt › Kết nối chat.
  function toChats() {
    forgetClaimToken();
    void navigate(CHATS, { replace: true });
  }

  async function confirm() {
    if (!token) return;
    try {
      const link = await claimChat(token).unwrap();
      dispatch(showSnackbar({ message: tBot('link.linked', { name: nameOf(tBot, link) }), severity: 'success' }));
      toChats();
    } catch {
      // shown from claim.error, translated at render
    }
  }

  if (deadEnd) {
    return (
      <Stack key={deadEnd} spacing={3}>
        <StateHeading>{t(deadEnd)}</StateHeading>
        <Button component={Link} to={CHATS} variant="contained" sx={BIG_BUTTON}>
          {t('toChats')}
        </Button>
      </Stack>
    );
  }
  if (isFetching || (!chat && !error)) {
    return (
      <Box sx={{ display: 'grid', placeItems: 'center', py: 4 }}>
        <CircularProgress aria-label={t('loading')} />
      </Box>
    );
  }
  if (error || !chat) {
    return (
      <Stack key="failed" spacing={3}>
        <StateHeading>{apiErrorMessage(error)}</StateHeading>
        {/* refetch(): the same token again would not restart a failed query (BUG-015) */}
        <Button variant="contained" onClick={() => void refetch()} sx={BIG_BUTTON}>
          {t('retry')}
        </Button>
      </Stack>
    );
  }
  const ago = formatMinutesAgo(chat.madeAt, language); // null from a server without madeAt: the line is left out
  return (
    <Stack key="confirm" spacing={2.5}>
      {/* Plain strings rendered as text, so a chat name can never be read as markup. */}
      <StateHeading big>{t('ask', { chat: nameOf(tBot, chat) })}</StateHeading>
      <Typography sx={{ color: 'text.secondary', fontSize: '1.03125rem', overflowWrap: 'anywhere' }}>
        {t('account', { account: `${user?.name} (${user?.email})` })}
      </Typography>
      {/* A link someone sends you was made a while ago in their chat: the age is a hint (security review, phishing). */}
      {ago && <Typography sx={{ color: 'text.secondary' }}>{t('madeAt', { ago })}</Typography>}
      {/* Page content, not a live alert: it is read after the question, and again on Confirm. */}
      <Alert id={warningId} role="none" severity="warning">
        {t('warning', { app: tBot(`sources.${chat.platform}`) })}
      </Alert>
      {claim.error && <Alert severity="error">{apiErrorMessage(claim.error)}</Alert>}
      <Stack spacing={1.5} sx={{ pt: 1 }}>
        <Button variant="contained" loading={claim.isLoading} aria-describedby={warningId} onClick={() => void confirm()} sx={BIG_BUTTON}>
          {t('confirm')}
        </Button>
        {/* Not while the claim is on its way: it could no longer be called off. The token is left to expire. */}
        <Button variant="outlined" disabled={claim.isLoading} onClick={toChats} sx={BIG_BUTTON}>
          {t('common:cancel')}
        </Button>
      </Stack>
    </Stack>
  );
}

// Each state's heading takes focus when it appears (docs/05 §5.9.7), so a screen reader reads the question or the error.
// The question is the page's big title (Bricolage 46px); a sentence-long error or dead end is set smaller.
function StateHeading({ children, big = false }: { children: ReactNode; big?: boolean }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  // Chat and account names are user text with no spaces to break at: wrap anywhere (BUG-030).
  return (
    <Typography
      ref={heading}
      tabIndex={-1}
      component="h1"
      sx={{ ...displaySx, overflowWrap: 'anywhere', ...(big ? { fontSize: { xs: '2.25rem', sm: '2.875rem' }, lineHeight: 1.04, letterSpacing: '-0.04em' } : { fontSize: '1.5rem', lineHeight: 1.25 }) }}
    >
      {children}
    </Typography>
  );
}

// A page of its own, without the app's navigation: one decision, with the language and theme switches.
function Frame({ children }: { children: ReactNode }) {
  const { t } = useTranslation('link');
  return (
    <Box sx={{ minHeight: '100dvh', display: 'flex', flexDirection: 'column' }}>
      <title>{`${t('title')} · ${t('common:appName')}`}</title>
      <Stack component="header" direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between', gap: 1, px: { xs: 2.5, sm: 8 }, pt: { xs: 3, sm: 4 }, pb: 2 }}>
        <Brand />
        <Stack direction="row" sx={{ alignItems: 'center' }}>
          <LanguageSwitch />
          <ThemeToggle />
        </Stack>
      </Stack>
      <Box component="main" id="main" sx={{ flex: 1, px: { xs: 2.5, sm: 8 }, pt: { xs: 5, sm: 10 }, pb: 8 }}>
        <Box sx={{ width: '100%', maxWidth: 420 }}>{children}</Box>
      </Box>
      <AppSnackbar />
    </Box>
  );
}
