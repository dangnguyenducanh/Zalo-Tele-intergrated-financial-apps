import {
  Box,
  Button,
  ButtonBase,
  Chip,
  CircularProgress,
  IconButton,
  InputBase,
  Link as MuiLink,
  Typography,
  Unstable_TrapFocus as TrapFocus,
  useMediaQuery,
  useTheme,
  type Theme,
} from '@mui/material';
import ArrowRight from 'lucide-react/icons/arrow-right';
import Minus from 'lucide-react/icons/minus';
import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useAppDispatch, useAppSelector } from '@/app/hooks';
import { assistantAskTaken, assistantClosed, assistantOpened } from '@/app/uiSlice';
import { useAuth } from '@/auth/useAuth';
import { ChevronDown, SendHorizontal, Trash2, X } from '@/components/icons';
import { apiErrorMessage } from '@/features/categories/helpers';
import { useGetLatestNoticeQuery } from '@/features/dashboard/noticesApi';
import { moneySx } from '@/theme/theme';
import { isApiError } from '@/types/api';
import { useChatMutation, useClearThreadMutation, useGetThreadQuery, type Fact, type ThreadTurn } from './assistantApi';
import ActionCard, { DeleteUndo } from './ActionCard';
import CaptureCard from './CaptureCard';
import Mascot from './Mascot';

// Finance Copilot (docs/05 §5.10.1, docs/02 §2.11.5, docs/design/highlighter-ledger): the mascot in the bottom-right corner of every
// signed-in page and the chat it opens. It is mounted once in AppLayout, so it stays put while the user moves between pages; the
// conversation is the server's thread (RTK Query cache) and the open state is in the ui slice. Desktop: a panel the page stays usable
// beside. Phone: a sheet over a scrim, modal. Express is the only API it talks to; answers, facts, sources and follow-ups are written by
// the server in the user's language, so the client formats nothing inside an answer.

const TEASER_KEY = 'copilotTeaser'; // "off" once the user opened Copilot or hid the teaser
const NOTICE_KEY = 'copilotNoticeSeen'; // the newest notice whose badge the user has seen (opened Copilot since)

function readKey(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null; // storage blocked: the teaser and the badge show again next visit
  }
}
function saveKey(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // storage blocked: remembered for this visit only
  }
}

// "/" opens Copilot, unless the user is typing somewhere or another modal dialog has the focus.
const busyTarget = (target: EventTarget | null) => target instanceof Element && Boolean(target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], [aria-modal="true"]'));

export default function AssistantDrawer() {
  const { t } = useTranslation('assistant');
  const dispatch = useAppDispatch();
  const theme = useTheme();
  const wide = useMediaQuery(theme.breakpoints.up('md'), { noSsr: true });
  const open = useAppSelector((s) => s.ui.assistant.open);
  const { data: notice } = useGetLatestNoticeQuery();
  const titleId = useId();
  const unreadId = useId();
  const mascot = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const wasOpen = useRef(false);
  const opener = useRef<HTMLElement | null>(null); // what had the focus when Copilot opened (the mascot, a question chip…)

  // The chat is mounted on first open and stays mounted while minimized (its draft, a pending answer and the scroll survive); Đóng unmounts it.
  const [alive, setAlive] = useState(false);
  const [teaserOff, setTeaserOff] = useState(() => readKey(TEASER_KEY) === 'off');
  const [noticeSeen, setNoticeSeen] = useState(() => readKey(NOTICE_KEY));
  if (open && !alive) setAlive(true);
  if (open && !teaserOff) setTeaserOff(true);
  if (open && notice && noticeSeen !== notice.id) setNoticeSeen(notice.id);
  useEffect(() => {
    if (teaserOff) saveKey(TEASER_KEY, 'off');
  }, [teaserOff]);
  useEffect(() => {
    if (noticeSeen) saveKey(NOTICE_KEY, noticeSeen);
  }, [noticeSeen]);

  // Focus goes into the chat on open and, when it is minimized or closed, back to what opened it (the mascot when that is gone
  // or Copilot was opened with "/").
  useEffect(() => {
    if (open) {
      const active = document.activeElement;
      opener.current = active instanceof HTMLElement && active !== document.body ? active : null;
      input.current?.focus();
    } else if (wasOpen.current) (opener.current?.isConnected ? opener.current : mascot.current)?.focus();
    wasOpen.current = open;
  }, [open]);

  useEffect(() => {
    function onKey(event: globalThis.KeyboardEvent) {
      if (event.key !== '/' || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || busyTarget(event.target)) return;
      event.preventDefault();
      dispatch(assistantOpened());
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [dispatch]);

  // Logging out unmounts the layout: the next user starts with Copilot closed.
  useEffect(() => () => void dispatch(assistantClosed()), [dispatch]);

  const minimize = () => dispatch(assistantClosed());
  const close = () => {
    dispatch(assistantClosed());
    setAlive(false);
  };
  const unread = Boolean(notice && notice.id !== noticeSeen);
  const layer = theme.zIndex.drawer + 1; // above the page, the app bar and the tab bar; below menus, dialogs and snackbars

  return (
    <>
      {/* hidden, not removed, while the chat is open: focus comes back to the same button */}
      <Box
        style={{ visibility: open ? 'hidden' : 'visible' }}
        sx={{
          position: 'fixed',
          zIndex: layer,
          right: { xs: 14, md: 28 },
          bottom: { xs: 'calc(98px + env(safe-area-inset-bottom))', md: 28 },
          display: 'flex',
          alignItems: 'flex-end',
          gap: 1.5,
        }}
      >
        {!teaserOff && (
          <Box sx={teaserSx}>
            <span>
              <Trans
                t={t}
                i18nKey="teaser.text"
                components={{
                  mark: <Box component="span" sx={teaserMarkSx} />,
                }}
              />
            </span>
            <IconButton
              aria-label={t('teaser.hide')}
              onClick={() => setTeaserOff(true)}
              sx={{
                width: 26,
                height: 26,
                flexShrink: 0,
                color: 'inherit',
                opacity: 0.75,
              }}
            >
              <X size={15} strokeWidth={2} aria-hidden />
            </IconButton>
          </Box>
        )}
        <ButtonBase ref={mascot} aria-label={t('open')} aria-describedby={unread ? unreadId : undefined} onClick={() => dispatch(assistantOpened())} sx={mascotSx}>
          <Mascot size="100%" blink />
          {unread && (
            <Box component="span" aria-hidden sx={badgeSx}>
              1
            </Box>
          )}
        </ButtonBase>
        {unread && (
          <Box id={unreadId} sx={visuallyHidden}>
            {t('unread')}
          </Box>
        )}
      </Box>
      {alive && (
        <>
          {!wide && open && (
            <Box
              aria-hidden
              onClick={minimize}
              sx={{
                position: 'fixed',
                inset: 0,
                zIndex: layer,
                bgcolor: 'rgba(13, 42, 28, 0.45)',
              }}
            />
          )}
          <TrapFocus open={open && !wide} disableAutoFocus disableRestoreFocus>
            <Box
              role="dialog"
              aria-labelledby={titleId}
              aria-modal={wide ? undefined : true}
              tabIndex={-1}
              onKeyDown={(event) => {
                if (event.key !== 'Escape') return;
                event.stopPropagation();
                minimize();
              }}
              style={{ visibility: open ? 'visible' : 'hidden' }} // hidden, not removed: the scroll position and the draft stay
              sx={{ ...panelSx, zIndex: layer }}
            >
              <Panel titleId={titleId} inputRef={input} wide={wide} onMinimize={minimize} onClose={close} />
            </Box>
          </TrapFocus>
        </>
      )}
    </>
  );
}

const visuallyHidden = {
  position: 'absolute',
  width: '1px',
  height: '1px',
  margin: '-1px',
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
} as const;

const teaserSx = {
  display: 'flex',
  alignItems: 'center',
  gap: 0.5,
  mb: '14px',
  maxWidth: 'calc(100vw - 104px)',
  bgcolor: 'ink',
  color: 'background.default',
  py: '9px',
  pr: '6px',
  pl: 2,
  borderRadius: '18px 18px 4px 18px',
  fontSize: '14.5px',
  fontWeight: 600,
  lineHeight: 1.3,
  boxShadow: '0 12px 24px -12px rgba(0, 0, 0, 0.5)',
} as const;
const teaserMarkSx = {
  color: 'onMark',
  bgcolor: 'mark',
  borderRadius: '3px',
  px: 0.5,
  whiteSpace: 'nowrap',
} as const;

const mascotSx = {
  position: 'relative',
  flexShrink: 0,
  width: { xs: 60, md: 72 },
  height: { xs: 60, md: 72 },
  borderRadius: '16px',
  filter: 'drop-shadow(0 12px 14px rgba(13, 42, 28, 0.3))',
  '&.Mui-focusVisible': {
    outline: '2px solid',
    outlineColor: 'ink',
    outlineOffset: 2,
  },
} as const;
const badgeSx = (theme: Theme) => ({
  ...moneySx,
  position: 'absolute',
  top: 0,
  right: -2,
  px: '6px',
  borderRadius: '4px',
  bgcolor: 'mark',
  color: 'onMark',
  fontSize: 12,
  fontWeight: 600,
  lineHeight: '18px',
  boxShadow: `0 0 0 2px ${theme.palette.background.default}`,
});

const panelSx = {
  position: 'fixed',
  display: 'flex',
  flexDirection: 'column',
  overflow: 'hidden',
  outline: 'none',
  bgcolor: 'background.paper',
  border: 1,
  borderColor: 'rule2',
  boxShadow: '0 28px 60px -22px rgba(13, 42, 28, 0.5)',
  // Phone: a sheet from under the top bar to the bottom edge. Desktop: a 408 × 660 panel in the corner.
  inset: { xs: '52px 0 0 0', md: 'auto 24px 24px auto' },
  width: { md: 408 },
  height: { md: 660 },
  maxWidth: { md: 'calc(100vw - 48px)' },
  maxHeight: { md: 'calc(100dvh - 48px)' },
  borderRadius: { xs: '16px 16px 0 0', md: '14px' },
  borderBottom: { xs: 0, md: 1 },
  '@keyframes copilot-in': {
    from: { opacity: 0, transform: 'translateY(12px)' },
    to: { opacity: 1, transform: 'none' },
  },
  '@media (prefers-reduced-motion: no-preference)': {
    animation: 'copilot-in 160ms cubic-bezier(.2,.8,.2,1)',
  },
} as const;

// Why the last send did not give an answer. "down" covers the agent service (503 AGENT_UNAVAILABLE), the network and any 5xx.
// The error is kept, not its text: the text is translated when it is drawn, so a language switch changes it too.
type Failure = {
  requestId: string;
  message: string;
  kind: 'down' | 'busy' | 'other';
  error: unknown;
};

type PanelProps = {
  titleId: string;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  wide: boolean;
  onMinimize: () => void;
  onClose: () => void;
};

// Everything inside the panel. It lives while the panel is open or minimized; Đóng unmounts it, so the next open loads the thread again.
function Panel({ titleId, inputRef, wide, onMinimize, onClose }: PanelProps) {
  const { t } = useTranslation('assistant');
  const dispatch = useAppDispatch();
  const { user } = useAuth();
  const month = useAppSelector((s) => s.ui.month);
  const ask = useAppSelector((s) => s.ui.assistant.ask);
  const thread = useGetThreadQuery(undefined, {
    refetchOnMountOrArgChange: true,
  });
  const [chat] = useChatMutation();
  const [clearThread] = useClearThreadMutation();
  const [input, setInput] = useState('');
  const [sending, setSending] = useState<{
    requestId: string;
    message: string;
  } | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [announcement, setAnnouncement] = useState({ key: 0, text: '' });
  const [undoable, setUndoable] = useState<string | null>(null); // the transaction a confirmed delete card removed, while Undo is offered
  // The next three change at once, between two renders, so they are refs: a double click must not send twice.
  const busy = useRef(false);
  const stopped = useRef(false);
  const abort = useRef<(() => void) | null>(null);
  const taken = useRef<string | null>(null); // the chip's question this panel already sent
  const scroller = useRef<HTMLDivElement>(null);
  const hintId = useId();

  const turns = thread.data?.turns ?? [];
  const remaining = thread.data?.ai.remainingToday;
  const modelOff = thread.data?.ai.on === false; // the server's word: a question asked now would not reach the model (docs/05 §5.10.1)
  const capped = remaining === 0; // the web cap (30 a day, docs/02 §2.11.4) is used up
  const loading = thread.isFetching; // sending waits for the thread, so its answer is never overwritten by an older load
  const empty = !loading && turns.length === 0 && !sending && !failure;
  // A link that opens a page: on a phone the sheet covers the page, so it is minimized; on a desktop the panel stays beside it.
  const leave = () => {
    if (!wide) onMinimize();
  };

  const announce = (text: string) => setAnnouncement((old) => ({ key: old.key + 1, text }));

  const failureText = ({ kind, error }: Failure) => (kind === 'busy' ? t('error.busy') : kind === 'down' ? t('error.unavailable') : apiErrorMessage(error));

  function failureOf(error: unknown, requestId: string, message: string): Failure | 'duplicate' {
    const code = isApiError((error as { data?: unknown })?.data) ? (error as { data: { error: { code: string } } }).data.error.code : null;
    const status = (error as { status?: unknown })?.status;
    if (code === 'DUPLICATE') return 'duplicate';
    if (code === 'AGENT_BUSY') return { requestId, message, kind: 'busy', error };
    // The agent is down, the network is, or something in between answered with an error page: all "try again later".
    if (code === 'AGENT_UNAVAILABLE' || code === null || (typeof status === 'number' && status >= 500)) return { requestId, message, kind: 'down', error };
    return { requestId, message, kind: 'other', error };
  }

  // One question. `requestId` is new per message; Thử lại passes the failed one again, so a question the server already answered is
  // not answered (or counted) twice.
  async function send(message: string, requestId: string = crypto.randomUUID()) {
    if (busy.current) return;
    busy.current = true;
    stopped.current = false;
    setFailure(null);
    setSending({ requestId, message });
    const request = chat({ message, month, requestId });
    abort.current = () => {
      stopped.current = true;
      request.abort();
    };
    try {
      const answer = await request.unwrap();
      setInput((current) => (current === message ? '' : current)); // a retried question comes back to the input after a failure: answered now
      announce(answer.text ? t('announce.answer', { text: answer.text }) : t('announce.capture'));
    } catch (error) {
      if (stopped.current) {
        setInput((current) => current || message); // a stop is not an error: the question goes back to the input
      } else {
        const result = failureOf(error, requestId, message);
        if (result === 'duplicate') {
          void thread.refetch(); // the server had answered: show its row
        } else {
          setFailure(result);
          setInput((current) => current || message);
          announce(t('announce.error', { text: failureText(result) }));
        }
      }
    } finally {
      busy.current = false;
      setSending(null);
    }
  }

  const canSend = !sending && !loading;
  function submit() {
    const message = input.trim();
    if (!message || !canSend) return;
    setInput(''); // it moves into the thread; a failure or a stop puts it back
    void send(message);
  }

  // A question handed over by the QuickAdd chip: sent once the thread has loaded, then forgotten.
  useEffect(() => {
    if (!ask || loading || taken.current === ask.id) return;
    taken.current = ask.id;
    dispatch(assistantAskTaken());
    void send(ask.text);
  });

  // The newest message is always in view.
  useEffect(() => {
    scroller.current?.scrollTo?.({ top: scroller.current.scrollHeight });
  }, [turns.length, sending, failure]);

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== 'Enter' || event.shiftKey) return; // Shift+Enter adds a line
    event.preventDefault();
    if (event.nativeEvent.isComposing || event.keyCode === 229) return; // an IME is confirming a word
    submit();
  }

  async function clear() {
    try {
      await clearThread().unwrap();
      setFailure(null);
    } catch (error) {
      announce(t('announce.error', { text: apiErrorMessage(error) }));
    }
  }

  const newest = turns.at(-1);
  const quiet = !sending && !failure; // chips and buttons under the newest answer wait while a question is on its way
  const starters = ['category', 'compare', 'wallets', 'budget'].map((key) => ({
    label: t(`starters.${key}`),
    value: t(`starters.${key}`),
  }));
  const followups = quiet && newest?.text && !newest.capture ? newest.followups : [];

  return (
    <>
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          gap: '10px',
          p: '10px 8px 10px 12px',
          borderBottom: 1,
          borderColor: 'rule',
        }}
      >
        <Mascot size={42} />
        <Box sx={{ flexGrow: 1, minWidth: 0 }}>
          <Typography id={titleId} component="h2" sx={{ m: 0, fontSize: '15.5px', fontWeight: 650, lineHeight: 1.2 }}>
            {t('title')}
          </Typography>
          <Typography component="p" sx={{ m: 0, fontSize: '12.5px', color: 'ink3' }}>
            {t('subtitle')}
          </Typography>
        </Box>
        <IconButton aria-label={t('clear')} onClick={() => void clear()} disabled={turns.length === 0 || Boolean(sending)}>
          <Trash2 size={18} strokeWidth={1.75} aria-hidden />
        </IconButton>
        <IconButton aria-label={t('minimize')} onClick={onMinimize}>
          <Minus size={20} strokeWidth={1.75} aria-hidden />
        </IconButton>
        <IconButton aria-label={t('close')} onClick={onClose}>
          <X size={20} strokeWidth={1.75} aria-hidden />
        </IconButton>
      </Box>

      {modelOff && (
        // A quiet line, not an error: questions are still sent and answered from templates. When this user's own switch is the reason, a link to it.
        <Typography
          variant="caption"
          component="p"
          sx={{
            m: 0,
            px: 2,
            py: 0.75,
            color: 'text.secondary',
            bgcolor: 'panel2',
            borderBottom: 1,
            borderColor: 'rule',
          }}
        >
          {user?.assistantOn === false ? (
            <>
              {t('modelOff.user')}{' '}
              <MuiLink component={Link} to="/settings#copilot" onClick={leave}>
                {t('modelOff.settings')}
              </MuiLink>
            </>
          ) : (
            t('modelOff.everyone')
          )}
        </Typography>
      )}

      {/* focusable (tabIndex): a thread of answered cards has no button left, and a keyboard user must still be able to scroll it (axe: scrollable-region-focusable) */}
      <Box
        ref={scroller}
        tabIndex={0}
        sx={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          display: 'flex',
          flexDirection: 'column',
          p: '16px 14px',
          bgcolor: 'background.default',
        }}
      >
        {thread.isError && (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
            <Typography variant="body2" sx={{ color: 'text.secondary', flexGrow: 1 }}>
              {t('threadError')}
            </Typography>
            <Button size="small" onClick={() => void thread.refetch()}>
              {t('retry')}
            </Button>
          </Box>
        )}
        {/* mt auto: the messages sit at the bottom, like a chat, and the list still scrolls from its top */}
        <Box
          role="log"
          aria-label={t('thread')}
          aria-live="off"
          sx={{
            mt: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
          }}
        >
          {empty && (
            <Box sx={botSx}>
              <Typography variant="body2">{t('greeting')}</Typography>
            </Box>
          )}
          {turns.map((turn) => (
            <TurnView key={turn.id} turn={turn} active={turn.id === newest?.id && quiet} onAsk={(text) => void send(text)} onDeleted={setUndoable} onLeave={leave} />
          ))}
          {sending && (
            <>
              <UserBubble text={sending.message} />
              <Box aria-busy="true" sx={botSx}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                  <CircularProgress size={16} aria-hidden sx={calmSx} />
                  <Typography variant="body2" sx={{ flexGrow: 1 }}>
                    {t('pending')}
                  </Typography>
                  <Button size="small" onClick={() => abort.current?.()}>
                    {t('stop')}
                  </Button>
                </Box>
              </Box>
            </>
          )}
          {failure && (
            <>
              <UserBubble text={failure.message} />
              <Box sx={{ ...botSx, borderColor: 'error.main' }}>
                <Typography variant="body2">{failureText(failure)}</Typography>
                {failure.kind === 'down' && (
                  <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 0.5 }}>
                    {t('error.stillWorks')}
                  </Typography>
                )}
                {failure.kind !== 'other' && (
                  <Button
                    size="small"
                    // The button goes away once the question is sent again: focus moves to the input first, so it stays in the panel (Escape still works).
                    onClick={() => {
                      inputRef.current?.focus();
                      void send(failure.message, failure.requestId);
                    }}
                    disabled={!canSend}
                    sx={{ mt: 1 }}
                  >
                    {t('retry')}
                  </Button>
                )}
              </Box>
            </>
          )}
        </Box>
      </Box>

      <Box sx={visuallyHidden} role="status">
        <span key={announcement.key}>{announcement.text}</span>
      </Box>
      <DeleteUndo transactionId={undoable} onClose={() => setUndoable(null)} />

      {empty && <Chips label={t('starters.label')} items={starters} onPick={(text) => void send(text)} disabled={!canSend} />}
      {followups.length > 0 && <Chips label={t('followups')} items={followups.map((text) => ({ label: text, value: text }))} onPick={(text) => void send(text)} />}

      <Box component="form" noValidate onSubmit={(event) => event.preventDefault()} sx={inputRowSx}>
        <InputBase
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder={t('input.placeholder')}
          multiline
          maxRows={5}
          inputRef={inputRef}
          sx={{ flex: 1, fontSize: 15, py: 1 }}
          slotProps={{
            input: {
              'aria-label': t('input.label'),
              'aria-describedby': hintId,
              maxLength: 500,
              enterKeyHint: 'send',
            },
          }}
        />
        <IconButton aria-label={t('input.send')} onClick={submit} disabled={!input.trim() || !canSend} sx={sendSx}>
          <SendHorizontal size={18} strokeWidth={1.9} aria-hidden />
        </IconButton>
      </Box>
      {capped ? (
        <Box sx={{ px: '14px', pb: 0.5 }}>
          <Typography id={hintId} variant="caption" component="p" sx={{ color: 'text.secondary' }}>
            {t('capped')}
          </Typography>
          <Typography variant="caption" component="p" sx={{ color: 'text.secondary' }}>
            {t('cappedCommands')}
          </Typography>
        </Box>
      ) : (
        <Box id={hintId} sx={visuallyHidden}>
          {t('input.hint')}
        </Box>
      )}
      <Box
        component="p"
        sx={{
          m: 0,
          px: '14px',
          pb: '10px',
          display: 'flex',
          flexWrap: 'wrap',
          columnGap: 1,
          fontSize: '11.5px',
          color: 'ink3',
        }}
      >
        {/* Who answers (docs/02 §2.15.2): the model is Claude, at Anthropic. Not while the model is off: those answers come from templates. */}
        {!modelOff && <span>{t('claude')}</span>}
        {remaining !== undefined && <span>{t('remaining', { count: remaining })}</span>}
      </Box>
    </>
  );
}

const inputRowSx = {
  display: 'flex',
  alignItems: 'center',
  gap: 0.5,
  m: '10px 12px 6px',
  minHeight: 50,
  pl: '14px',
  pr: '6px',
  border: '1.5px solid',
  borderColor: 'ink',
  borderRadius: '10px',
  bgcolor: 'background.paper',
  '&:focus-within': {
    boxShadow: (theme: Theme) => `0 0 0 1px ${theme.palette.ink}`,
  },
} as const;
const sendSx = {
  width: 38,
  height: 38,
  flexShrink: 0,
  borderRadius: '8px',
  bgcolor: 'ink',
  color: 'background.paper',
  '&:hover': { bgcolor: 'ink' },
  '&.Mui-disabled': { bgcolor: 'ink', color: 'background.paper', opacity: 0.4 },
} as const;

// A bot bubble: a white slip with a hairline, its bottom-left corner tucked in. The user's own bubble is the yellow one.
const botSx = {
  alignSelf: 'flex-start',
  maxWidth: '86%',
  p: '9px 12px',
  bgcolor: 'background.paper',
  border: 1,
  borderColor: 'rule',
  borderRadius: '12px',
  borderBottomLeftRadius: '4px',
  fontSize: '14.5px',
  lineHeight: 1.45,
  overflowWrap: 'anywhere',
} as const;
// No spinner animation for people who asked for less motion; the text beside it says the answer is on its way.
const calmSx = {
  '@media (prefers-reduced-motion: reduce)': {
    animation: 'none',
    '& .MuiCircularProgress-circle': { animation: 'none' },
  },
} as const;

function UserBubble({ text }: { text: string }) {
  return (
    <Box
      sx={{
        alignSelf: 'flex-end',
        maxWidth: '86%',
        p: '9px 12px',
        borderRadius: '12px',
        borderBottomRightRadius: '4px',
        bgcolor: 'mark',
        color: 'onMark',
        fontSize: '14.5px',
        lineHeight: 1.45,
        whiteSpace: 'pre-line',
        overflowWrap: 'anywhere',
      }}
    >
      {text}
    </Box>
  );
}

// A row of buttons that each send a text as the next message: the chip's own words (starters, follow-ups) or an ask-back option's number.
type Choice = { label: string; value: string };
function Chips({ label, items, onPick, disabled, inside }: { label: string; items: Choice[]; onPick: (value: string) => void; disabled?: boolean; inside?: boolean }) {
  return (
    <Box
      role="group"
      aria-label={label}
      sx={{
        display: 'flex',
        flexWrap: 'wrap',
        gap: '6px',
        ...(inside ? { mt: 1 } : { p: '10px 12px 0' }),
      }}
    >
      {items.map((item, i) => (
        <Chip
          key={`${i}-${item.label}`}
          label={item.label}
          variant="outlined"
          onClick={() => onPick(item.value)}
          disabled={disabled}
          sx={{
            height: 'auto',
            py: '4px',
            borderRadius: '999px',
            borderColor: 'rule2',
            bgcolor: 'background.paper',
            fontSize: '13.5px',
            fontWeight: 500,
            '& .MuiChip-label': { px: '10px', whiteSpace: 'normal' },
          }}
        />
      ))}
    </Box>
  );
}

type TurnProps = {
  turn: ThreadTurn;
  active: boolean;
  onAsk: (text: string) => void;
  onDeleted: (transactionId: string) => void;
  onLeave: () => void;
};

// One question and what came back: the answer and its proposal slip, or the capture slip. `active`: the newest answer, the only one with chips.
function TurnView({ turn, active, onAsk, onDeleted, onLeave }: TurnProps) {
  return (
    <>
      {turn.question && <UserBubble text={turn.question} />}
      {turn.capture ? <CaptureCard result={turn.capture} /> : turn.text ? <Answer turn={turn} active={active} onAsk={onAsk} onLeave={onLeave} /> : null}
      {!turn.capture && turn.text && turn.action && <ActionCard action={turn.action} onDeleted={onDeleted} />}
    </>
  );
}

// "Nguồn: Giao dịch…" and "Giao dịch…" are both seen in sources; the line is built here, so the prefix is dropped.
const bare = (source: string) => source.replace(/^(Nguồn|Source)\s*:\s*/i, '');

function Answer({ turn, active, onAsk, onLeave }: Omit<TurnProps, 'onDeleted'>) {
  const { t } = useTranslation('assistant');
  const ai = turn.route === 'agent'; // a model worded it (Claude Haiku 5.5 at Anthropic: `turn.model`; a row a model no longer in use answered has none); every other route is a template
  const options = turn.card?.kind === 'ask_back' ? (turn.card.options ?? []) : [];
  return (
    <Box sx={botSx}>
      <Box sx={{ display: 'flex', alignItems: 'center', mb: 0.5 }}>
        <Box
          component="span"
          sx={{
            px: 1,
            border: 1,
            borderColor: 'rule',
            borderRadius: 999,
            fontSize: '0.6875rem',
            fontWeight: 600,
            color: ai ? 'ink' : 'ink3',
          }}
        >
          {ai ? t(turn.model === 'haiku' ? 'badge.haiku' : 'badge.ai') : t('badge.template')}
        </Box>
        {ai && (
          <Box component="span" sx={visuallyHidden}>
            {t(turn.model === 'haiku' ? 'badge.haikuDescription' : 'badge.aiDescription')}
          </Box>
        )}
      </Box>
      <Typography
        sx={{
          fontSize: 'inherit',
          lineHeight: 'inherit',
          whiteSpace: 'pre-line',
        }}
      >
        {turn.text}
      </Typography>
      {turn.facts.length > 0 && <Facts facts={turn.facts} />}
      {turn.sources.length > 0 && (
        <Typography variant="caption" component="p" sx={{ color: 'ink3', mt: 1 }}>
          {t('sources', {
            list: turn.sources.map(bare).join('; '),
            ...(turn.lang && { lng: turn.lang }),
          })}
        </Typography>
      )}
      {turn.card?.kind === 'budget_tip' && (
        // The tip never writes from the web (decision D24): the link opens the Tháng page, where the user sets the limit.
        <MuiLink
          component={Link}
          to="/month"
          onClick={onLeave}
          sx={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 0.5,
            mt: '6px',
            fontWeight: 600,
            fontSize: '13.5px',
            color: 'ink',
          }}
        >
          {t('budgetTip')}
          <ArrowRight size={15} strokeWidth={1.9} aria-hidden />
        </MuiLink>
      )}
      {active && options.length > 0 && (
        <Chips
          inside
          label={t('askBack')}
          items={options.map((option) => ({
            label: option.label,
            value: String(option.n),
          }))}
          onPick={onAsk}
        />
      )}
    </Box>
  );
}

// The numbers behind an answer: a real list, folded on phones (the sheet is full width there) behind a button that says so.
function Facts({ facts }: { facts: Fact[] }) {
  const { t } = useTranslation('assistant');
  const theme = useTheme();
  const wide = useMediaQuery(theme.breakpoints.up('sm'), { noSsr: true });
  const [open, setOpen] = useState(wide);
  const id = useId();
  return (
    <Box sx={{ mt: 1 }}>
      <Button
        size="small"
        color="inherit"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        endIcon={<ChevronDown size={16} strokeWidth={1.75} aria-hidden style={{ transform: open ? 'rotate(180deg)' : undefined }} />}
        sx={{ px: 0.5 }}
      >
        {t('facts')}
      </Button>
      <Box id={id} component="ul" hidden={!open} aria-label={t('facts')} sx={{ m: 0, mt: 0.5, pl: 2.5, fontSize: '0.8125rem' }}>
        {facts.map((fact) => (
          <li key={fact.id}>
            {`${fact.label}: `}
            <Box component="span" sx={{ ...moneySx, whiteSpace: 'nowrap' }}>
              {fact.display}
            </Box>
          </li>
        ))}
      </Box>
    </Box>
  );
}
