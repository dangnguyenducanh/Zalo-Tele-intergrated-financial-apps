import { Alert, Box, Button, Stack, Typography } from '@mui/material';
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppDispatch, useAppSelector } from '@/app/hooks';
import ChatLogo from '@/components/ChatLogo';
import { apiErrorMessage } from '@/features/categories/helpers';
import { rowSx } from '@/features/settings/rowSx';
import Section from '@/features/settings/Section';
import { useUnlink } from '@/features/settings/useUnlink';
import { formatDate } from '@/i18n/format';
import { moneySx, needsYouSx, RADIUS } from '@/theme/theme';
import { botApi, nameOf, useCreateLinkCodeMutation, useGetChatLinksQuery, type ChatApp, type ChatLink, type LinkCode } from './botApi';
import ClaimNotices from './LinkedAccounts';
import { qrSvgPath } from './qrCode';

const CHECK_LINKS_MS = 5000; // while a code is live, look for the new chat link every 5 s
const CODE_LIFETIME_MS = 10 * 60 * 1000; // a code was made this long before its expiresAt (CODE_TTL_MS in server/src/services/chatLinks.js)
// The bot checks the expiry first and saves the link a database round trip later (redeemLinkCode), so a code redeemed
// at the very end makes a link dated just after expiresAt.
const LATE_LINK_MS = 5000;
const APPS: ChatApp[] = ['telegram', 'zalo', 'whatsapp'];
const OPEN_LABEL = { telegram: 'link.openTelegram', whatsapp: 'link.openWhatsapp', zalo: 'link.openZalo' } as const; // bot namespace

// The chat linked while this code was valid, which is how the section knows the bot redeemed it. Both times are the
// server's, so any copy of the list can be judged, however old: a link made before the code, or more than
// LATE_LINK_MS after it expired, did not come from it.
function redeemedLink(code: LinkCode, links: ChatLink[]) {
  const expires = Date.parse(code.expiresAt);
  return links.find((link) => {
    const made = Date.parse(link.createdAt);
    return made >= expires - CODE_LIFETIME_MS && made <= expires + LATE_LINK_MS;
  });
}

// Cài đặt › Kết nối chat (docs/02 §2.10.2): one ruled row per chat app, linked ones with Unlink (asks first), the others
// with "Liên kết <app>". That makes a one-time code (POST /chat-links/code) and opens the slip under the row: the code, its
// countdown, "Mở <app>" (Telegram and WhatsApp links carry the code; Zalo's can't, so its button also copies "/link CODE"),
// "Chép mã" and the QR of the same link. One live code serves every app: another app's button moves the slip, it does
// not make a new code. The bot redeems the code; this section only shows it and says "Linked ✓" when the 5 s check finds
// a chat link made while the code was valid.
export default function ChatLinks() {
  const { t } = useTranslation('settings');
  const { t: tBot } = useTranslation('bot');
  const dispatch = useAppDispatch();
  const language = useAppSelector((s) => s.ui.language);
  const heading = useRef<HTMLHeadingElement>(null);
  const focusSection = useCallback(() => heading.current?.focus(), []);
  const [askUnlink, unlinkDialog] = useUnlink(focusSection);
  const [createLinkCode, { isLoading }] = useCreateLinkCodeMutation();
  const [code, setCode] = useState<LinkCode | null>(null);
  const [app, setApp] = useState<ChatApp>('telegram'); // the row whose slip is open
  const [linked, setLinked] = useState<ChatLink | null>(null); // the link that redeemed the code
  const [copy, setCopy] = useState<'done' | 'failed' | null>(null);
  const [error, setError] = useState<unknown>(null); // the failed request, translated when shown (BUG-031)
  const [now, setNow] = useState(() => Date.now());
  const codeBox = useRef<HTMLDivElement>(null);
  const linkedBox = useRef<HTMLDivElement>(null);

  // Rounded up, so the code counts as expired only once its expiry time has passed.
  const secondsLeft = code ? Math.max(0, Math.ceil((Date.parse(code.expiresAt) - now) / 1000)) : 0;
  const live = secondsLeft > 0;
  // Chats are also linked outside this page (the bots, a claim on another device): reload when the section opens,
  // and every 5 s while a code is live, so the row turns "linked" as soon as the user has sent the code.
  const {
    data: chatLinks,
    isLoading: listLoading,
    isError: listFailed,
    refetch: refetchLinks,
  } = useGetChatLinksQuery(undefined, { refetchOnMountOrArgChange: true, pollingInterval: live ? CHECK_LINKS_MS : 0 });

  // The bot redeemed the code, so the code is spent. Updating state while rendering (React's "previous render"
  // pattern) swaps the code for "Linked ✓" and stops the 5 s checks.
  const newLink = code && redeemedLink(code, chatLinks ?? []);
  if (newLink) {
    setLinked(newLink);
    setCode(null);
  }
  // "Linked ✓" only while that link still exists: unlinking it takes the message away (no stale "Linked ✓").
  const stillLinked = linked && chatLinks?.some((link) => link.id === linked.id) ? linked : null;

  // A list read from now on. refetch() alone would join a request that is still running, which may have read the
  // list too early, so wait for that one to finish first.
  const reloadLinks = useCallback(async () => {
    await dispatch(botApi.util.getRunningQueryThunk('getChatLinks', undefined));
    await refetchLinks();
  }, [dispatch, refetchLinks]);

  // One last check when the code expires: it may have been redeemed after the last 5 s check.
  const expired = code !== null && !live;
  useEffect(() => {
    if (expired) void reloadLinks().catch(() => undefined); // refetch() throws if the page was left meanwhile
  }, [expired, reloadLinks]);

  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [live]);

  // The slip opens (or moves) under the row: focus follows the code instead of staying on a button far above it.
  useEffect(() => {
    if (code) codeBox.current?.focus();
  }, [code, app]);
  // "Linked ✓" is read out by its status region and takes focus from nothing that stays on the page (docs/05 §5.9.7).
  // Only if focus was in the slip it replaces, which leaves it on <body>, does it move to the message.
  useEffect(() => {
    if (linked && document.activeElement === document.body) linkedBox.current?.focus();
  }, [linked]);

  async function startLink(next: ChatApp) {
    setError(null);
    setCopy(null);
    setApp(next);
    if (code && live) return; // the live code works in every app
    try {
      const created = await createLinkCode().unwrap();
      setNow(() => Date.now());
      setCode(created);
      setLinked(null);
      // The cached list misses chats linked elsewhere. The code does not wait.
      void reloadLinks().catch(() => undefined);
    } catch (err) {
      setError(err); // e.g. 429 after 5 codes in 10 minutes
    }
  }

  // "Chép mã", and Zalo's open button: "/link CODE" on the clipboard. No clipboard (plain-http page) or a refusal shows
  // the failure; the command stays on screen to copy by hand.
  function copyCommand(command: string) {
    setCopy(null);
    const writing = navigator.clipboard?.writeText(command) ?? Promise.reject(new Error('No clipboard'));
    writing.then(
      () => setCopy('done'),
      () => setCopy('failed'),
    );
  }

  const time = `${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, '0')}`;
  const appName = (option: ChatApp) => tBot(`sources.${option}`);

  return (
    <Section id="chats" title={t('chats.title')} description={t('chats.intro')} headingRef={heading}>
      <ClaimNotices onDone={focusSection} />
      {error !== null && (
        <Alert severity="error" sx={{ mt: 2 }}>
          {apiErrorMessage(error)}
        </Alert>
      )}
      {listFailed && (
        <Alert severity="error" sx={{ mt: 2 }} action={<Button onClick={() => void refetchLinks()}>{tBot('retry')}</Button>}>
          {tBot('accounts.loadError')}
        </Alert>
      )}
      {/* There from the moment a code exists, so "Linked ✓" arrives in a region screen readers already watch. */}
      {(code || linked) && (
        <div role="status" ref={linkedBox} tabIndex={-1}>
          {stillLinked && (
            // The chat name is user text with no length limit: it wraps anywhere. role="none": the region announces it politely.
            <Alert role="none" severity="success" sx={{ mt: 2, '& .MuiAlert-message': { minWidth: 0, overflowWrap: 'anywhere' } }}>
              {tBot('link.linked', { name: nameOf(tBot, stillLinked) })}
            </Alert>
          )}
        </div>
      )}
      {listLoading && <Typography sx={{ color: 'text.secondary', mt: 2 }}>{t('chats.loading')}</Typography>}
      {chatLinks && (
        <Box component="ul" aria-label={t('chats.title')} sx={{ listStyle: 'none', m: 0, p: 0 }}>
          {APPS.flatMap((option) => {
            const links = chatLinks.filter((link) => link.platform === option);
            // The slip stays with its app even when a list arriving meanwhile says that app is linked already.
            const slip = code !== null && app === option && (
              <Box sx={{ gridColumn: { xs: '1 / -1', sm: '2 / -1' }, mt: 0.25, p: '14px 16px', bgcolor: 'background.paper', border: 1, borderColor: 'rule', borderRadius: `${RADIUS.control}px`, ...needsYouSx }}>
                {live ? (
                  <Slip
                    code={code}
                    app={option}
                    appName={appName(option)}
                    time={time}
                    copy={copy}
                    codeBox={codeBox}
                    onOpen={() => option === 'zalo' && copyCommand(`/link ${code.code}`)}
                    onCopy={() => copyCommand(`/link ${code.code}`)}
                  />
                ) : (
                  <Stack direction="row" useFlexGap sx={{ alignItems: 'center', gap: 2, flexWrap: 'wrap' }}>
                    <Typography sx={{ flex: '1 1 200px' }}>{tBot('link.expired')}</Typography>
                    <Button size="small" variant="contained" loading={isLoading} onClick={() => void startLink(option)}>
                      {tBot('link.regenerate')}
                    </Button>
                  </Stack>
                )}
              </Box>
            );
            if (links.length === 0) {
              return [
                <AppRow key={option} app={option} name={appName(option)} status={t('chats.notLinked')}>
                  <Button size="small" variant="contained" loading={isLoading && app === option} disabled={isLoading} onClick={() => void startLink(option)}>
                    {t('chats.link', { app: appName(option) })}
                  </Button>
                  {slip}
                </AppRow>,
              ];
            }
            return links.map((link, index) => (
              <AppRow key={link.id} app={option} name={appName(option)} status={t('chats.linkedSince', { name: link.displayName || option, date: formatDate(link.createdAt, language, { day: '2-digit', month: '2-digit', year: '2-digit' }) })}>
                <Button size="small" variant="outlined" aria-label={tBot('accounts.unlink', { name: nameOf(tBot, link) })} onClick={() => askUnlink(link)}>
                  {tBot('accounts.unlinkConfirm')}
                </Button>
                {index === links.length - 1 && slip}
              </AppRow>
            ));
          })}
        </Box>
      )}
      {unlinkDialog}
    </Section>
  );
}

// One app: its logo on a 40px tile, name and status, the action on the right; the slip, when open, spans under them.
function AppRow({ app, name, status, children }: { app: ChatApp; name: string; status: string; children: ReactNode }) {
  return (
    <Box component="li" sx={{ ...rowSx, display: 'grid', gridTemplateColumns: '44px minmax(0, 1fr) auto', columnGap: 2, rowGap: 1.5, alignItems: 'center' }}>
      <Box sx={{ width: 40, height: 40, display: 'grid', placeItems: 'center', border: 1, borderColor: 'rule', borderRadius: '8px', bgcolor: 'background.paper' }}>
        <ChatLogo app={app} size={app === 'zalo' ? 17 : 24} />
      </Box>
      <Box sx={{ minWidth: 0 }}>
        <Typography sx={{ fontWeight: 600 }}>{name}</Typography>
        <Typography variant="body2" sx={{ color: 'text.secondary', overflowWrap: 'anywhere' }}>
          {status}
        </Typography>
      </Box>
      {children}
    </Box>
  );
}

type SlipProps = {
  code: LinkCode;
  app: ChatApp;
  appName: string;
  time: string;
  copy: 'done' | 'failed' | null;
  codeBox: RefObject<HTMLDivElement | null>;
  onOpen: () => void;
  onCopy: () => void;
};

// The open linking code: what to do, the code, the countdown, Open and Copy, then the QR of the same link.
function Slip({ code, app, appName, time, copy, codeBox, onOpen, onCopy }: SlipProps) {
  const { t } = useTranslation('settings');
  const { t: tBot } = useTranslation('bot');
  const href = code.links[app];
  return (
    <Box>
      <Stack direction="row" useFlexGap sx={{ alignItems: 'center', gap: { xs: 1.5, sm: 2.25 }, flexWrap: 'wrap' }}>
        <div ref={codeBox} tabIndex={-1}>
          <Typography variant="caption" component="p" sx={{ color: 'ink3' }}>
            {t('chats.sendCode', { app: appName })}
          </Typography>
          <Typography component="p" sx={{ ...moneySx, fontSize: '1.625rem', fontWeight: 600, letterSpacing: '0.12em', lineHeight: 1.3 }}>
            {code.code}
          </Typography>
        </div>
        {/* role="timer" is not announced every second; the user can read it when they want */}
        <Typography role="timer" variant="body2" sx={{ color: 'ink3' }}>
          {t('chats.expiresIn')}{' '}
          <Box component="span" sx={{ ...moneySx, color: 'ink' }}>
            {time}
          </Box>
        </Typography>
        <Stack direction="row" useFlexGap sx={{ gap: 1, ml: { sm: 'auto' }, flexWrap: 'wrap' }}>
          {href && (
            <Button size="small" variant="outlined" href={href} target="_blank" rel="noopener noreferrer" onClick={onOpen}>
              {tBot(OPEN_LABEL[app])}
            </Button>
          )}
          <Button size="small" variant="text" onClick={onCopy}>
            {t('chats.copy')}
          </Button>
        </Stack>
      </Stack>
      <Stack direction="row" useFlexGap sx={{ gap: 2, flexWrap: 'wrap', alignItems: 'flex-start', mt: 0.5 }}>
        <Box sx={{ flex: '1 1 240px', minWidth: 0 }}>
          {/* Always in the accessibility tree (no display: none), so screen readers announce the copy result. */}
          <Typography role="status" variant="body2" sx={{ color: copy === 'failed' ? 'error.main' : 'text.secondary', mt: 1, '&:empty': { position: 'absolute' } }}>
            {copy === 'done' && t('chats.copied', { code: code.code })}
            {copy === 'failed' && t('chats.copyFailed', { code: code.code })}
          </Typography>
          <Typography variant="body2" sx={{ color: 'text.secondary', mt: 1 }}>
            {href ? tBot(`link.steps.${app}`, { code: code.code }) : t('chats.noOpen', { app: appName, code: code.code })}
          </Typography>
          <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>
            {t('chats.manual')}{' '}
            <Box component="code" sx={{ fontFamily: 'var(--font-mono)', color: 'ink', userSelect: 'all', overflowWrap: 'anywhere' }}>
              /link {code.code}
            </Box>
          </Typography>
        </Box>
        {/* Zalo's link only opens the bot: it carries no code (docs/02 §2.10.2). */}
        {href && <QrCode text={href} label={app === 'zalo' ? tBot('link.qrZalo') : tBot('link.qrFor', { app: appName })} />}
      </Stack>
    </Box>
  );
}

// The QR code as SVG squares. Always black on white with a 4-module margin, even in the dark theme,
// because phone cameras read dark-on-light codes best.
function QrCode({ text, label }: { text: string; label: string }) {
  const { size, path } = qrSvgPath(text);
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${size} ${size}`} width={120} height={120} shapeRendering="crispEdges" style={{ flex: 'none' }}>
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}
