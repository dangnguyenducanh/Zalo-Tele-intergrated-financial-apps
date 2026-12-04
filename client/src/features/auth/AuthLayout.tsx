import { Box, IconButton, Stack, ToggleButton, ToggleButtonGroup, Tooltip, Typography, useMediaQuery, type Theme } from '@mui/material';
import type { ReactNode, Ref } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { useAppDispatch, useAppSelector } from '@/app/hooks';
import { applyLanguage, applyThemeMode } from '@/app/uiSlice';
import Brand, { BrandMark } from '@/components/BrandMark';
import ChatLogo from '@/components/ChatLogo';
import { Moon, Sun } from '@/components/icons';
import { FONT_DISPLAY, FONT_MONO, INK, MARK, moneySx, useColorScheme } from '@/theme/theme';
import type { Language } from '@/types/api';

// The sign-in pages (docs/design/highlighter-ledger, "login"): on the left the form on the page ground, between a
// top row (brand, language) and a quiet footer (privacy line, theme); on wide screens an ink panel on the right with
// a Copilot chat, so a first visitor sees what the app does. Phones get the left column only.
// `headingRef`: a screen with steps (forgot password) moves focus to the heading when its step changes.
export default function AuthLayout({ title, lede, headingRef, children }: { title: string; lede?: ReactNode; headingRef?: Ref<HTMLHeadingElement>; children: ReactNode }) {
  const { t } = useTranslation();
  const wide = useMediaQuery((theme: Theme) => theme.breakpoints.up('sm'));
  return (
    <>
      <title>{`${title} · ${t('appName')}`}</title>
      <Box sx={{ minHeight: '100dvh', display: 'grid', gridTemplateColumns: { md: 'minmax(0, 1fr) minmax(0, 1fr)' } }}>
        <Box sx={{ display: 'flex', flexDirection: 'column', minWidth: 0, minHeight: '100dvh', px: { xs: 2.5, md: 5, lg: 8 }, pt: { xs: '22px', md: 4 }, pb: 4 }}>
          <Stack component="header" direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between', gap: 2 }}>
            <Brand size={wide ? 28 : 26} />
            <LanguageSegments wide={wide} />
          </Stack>
          <Box component="main" id="main" sx={{ flex: 1, display: 'flex', alignItems: { md: 'center' } }}>
            <Box sx={{ width: '100%', maxWidth: 420, pt: { xs: 8, md: 5 }, pb: 5 }}>
              <Typography
                ref={headingRef}
                tabIndex={headingRef ? -1 : undefined}
                variant="h1"
                sx={{ fontFamily: FONT_DISPLAY, fontWeight: 600, fontSize: 46, lineHeight: 1.04, letterSpacing: '-0.04em', color: 'ink', outline: 'none', overflowWrap: 'anywhere' }}
              >
                {title}
              </Typography>
              {lede && (
                <Typography sx={{ mt: '12px', maxWidth: '24em', color: 'text.secondary', fontSize: { xs: '0.96875rem', md: '1.03125rem' }, overflowWrap: 'anywhere' }}>{lede}</Typography>
              )}
              {children}
            </Box>
          </Box>
          <Stack component="footer" direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between', gap: 2 }}>
            <Typography sx={{ fontSize: '0.8125rem', color: 'ink3' }}>
              {t('appName')} · {t('auth:layout.privacy')}
            </Typography>
            <ThemeButton />
          </Stack>
        </Box>
        <Showcase />
      </Box>
    </>
  );
}

// "Tiếng Việt | English" (phones: "VI | EN"). Each language is named in itself, so the labels are not translated.
// Nobody is logged in on these pages, so there is no profile to save the choice to.
const LANGUAGES: { value: Language; long: string }[] = [
  { value: 'vi', long: 'Tiếng Việt' },
  { value: 'en', long: 'English' },
];

function LanguageSegments({ wide }: { wide: boolean }) {
  const { t } = useTranslation('auth');
  const dispatch = useAppDispatch();
  const language = useAppSelector((s) => s.ui.language);
  return (
    <ToggleButtonGroup exclusive size="small" value={language} aria-label={t('layout.language')} onChange={(_, next: Language | null) => next && dispatch(applyLanguage(next))}>
      {LANGUAGES.map(({ value, long }) => (
        <ToggleButton key={value} value={value} lang={value} sx={{ fontSize: '0.875rem', minWidth: wide ? undefined : 44 }}>
          {wide ? long : value.toUpperCase()}
        </ToggleButton>
      ))}
    </ToggleButtonGroup>
  );
}

// Moon / sun, quiet. Same rule as the app bar's toggle: picking the scheme the OS uses means "follow the system".
function ThemeButton() {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const { scheme, systemScheme } = useColorScheme();
  const target = scheme === 'dark' ? 'light' : 'dark';
  const label = t(target === 'dark' ? 'theme.toDark' : 'theme.toLight');
  return (
    <Tooltip title={label}>
      <IconButton aria-label={label} onClick={() => dispatch(applyThemeMode(target === systemScheme ? 'system' : target))} sx={{ width: 38, height: 38 }}>
        {target === 'dark' ? <Moon size={18} strokeWidth={1.75} aria-hidden /> : <Sun size={18} strokeWidth={1.75} aria-hidden />}
      </IconButton>
    </Tooltip>
  );
}

// The ink panel: a Copilot chat on Telegram. Decorative (aria-hidden): it shows what the app does, the form says
// everything a screen reader needs. Fixed colours: the panel is ink and the chat light in both themes.
const CHAT_MUTED = '#3a463f'; // 4.5:1+ on the white bot bubble, the #eef0ec chat and the yellow user bubble (11px timestamps)
const MONEY = <Box component="span" sx={{ ...moneySx, fontSize: 14, whiteSpace: 'nowrap' }} />;
// A photo of a Vietnamese till slip: the same in both languages, like a real photo.
const RECEIPT: [string, string][] = [
  ['Mì ly ×2', '14.000'],
  ['Aquafina', '6.000'],
  ['Bánh mì que', '15.000'],
  ['Sữa TH ×4', '46.000'],
];

function Showcase() {
  const { t } = useTranslation('auth');
  const { t: tc } = useTranslation();
  return (
    <Box
      aria-hidden
      sx={{
        display: { xs: 'none', md: 'flex' },
        flexDirection: 'column',
        justifyContent: 'center',
        gap: '26px',
        p: { md: '48px 40px', lg: '56px 72px' },
        bgcolor: INK,
        color: '#e6e5dd',
        minWidth: 0,
      }}
    >
      <Stack direction="row" sx={{ alignItems: 'center', gap: '10px', color: '#c3ccc6', fontWeight: 500, fontSize: '0.96875rem' }}>
        <ChatLogo app="telegram" size={20} />
        <Box sx={{ bgcolor: '#ffffff', borderRadius: '3px', px: '4px', py: '2px', flexShrink: 0 }}>
          <ChatLogo app="zalo" size={20} />
        </Box>
        <span>{t('showcase.kicker')}</span>
      </Stack>
      <Box sx={{ width: '100%', maxWidth: 460, bgcolor: '#eef0ec', borderRadius: '10px', overflow: 'hidden', color: INK }}>
        <Stack direction="row" sx={{ alignItems: 'center', gap: '10px', px: 2, py: 1.5, bgcolor: '#ffffff', borderBottom: '1px solid #dfe2df', fontSize: '0.90625rem' }}>
          <BrandMark size={34} />
          <div>
            <Box component="b" sx={{ display: 'block', fontWeight: 650 }}>
              {tc('appName')}
            </Box>
            <Box component="span" sx={{ display: 'block', color: CHAT_MUTED, fontSize: '0.8125rem' }}>
              {t('showcase.chatSub')}
            </Box>
          </div>
        </Stack>
        <Stack sx={{ px: 2, pt: '18px', pb: '20px', gap: '10px' }}>
          <Bubble mine time="12:40">
            {t('showcase.user')}
          </Bubble>
          <Bubble time="12:40">
            <Trans t={t} i18nKey="showcase.saved" components={{ m: MONEY, br: <br /> }} />
          </Bubble>
          <Box sx={{ alignSelf: 'flex-end', width: 176, bgcolor: '#ffffff', borderRadius: '10px 10px 3px 10px', p: '12px 12px 10px', fontFamily: FONT_MONO, fontWeight: 500, fontSize: '10.5px', lineHeight: 1.55, color: '#2b3a32', boxShadow: '0 1px 0 #dfe2df' }}>
            <Box sx={{ textAlign: 'center', fontWeight: 600, fontSize: '11.5px' }}>CIRCLE K</Box>
            <Box sx={{ textAlign: 'center', fontWeight: 400, fontSize: '11.5px' }}>Nguyễn Trãi, Q.5</Box>
            <ReceiptRule />
            {RECEIPT.map(([item, price]) => (
              <ReceiptRow key={item} item={item} price={price} />
            ))}
            <ReceiptRule />
            <ReceiptRow item="TỔNG CẦN TT" price="81.000" bold />
          </Box>
          <Bubble time="12:41">
            <Trans t={t} i18nKey="showcase.receipt" components={{ m: MONEY, br: <br />, b: <b /> }} />
          </Bubble>
          <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '6px', alignSelf: 'flex-start', width: '78%', mt: '-4px' }}>
            {[t('showcase.ok'), t('showcase.edit'), t('showcase.cancel')].map((key) => (
              <Box key={key} sx={{ textAlign: 'center', py: '7px', borderRadius: '6px', bgcolor: 'rgba(13, 42, 28, 0.08)', fontSize: '0.875rem', fontWeight: 600 }}>
                {key}
              </Box>
            ))}
          </Box>
        </Stack>
      </Box>
    </Box>
  );
}

// The user's bubbles are the highlighter yellow (the one place it fills an area), the bot's are white.
function Bubble({ mine = false, time, children }: { mine?: boolean; time: string; children: ReactNode }) {
  return (
    <Box
      sx={{
        alignSelf: mine ? 'flex-end' : 'flex-start',
        maxWidth: '78%',
        p: '9px 12px 7px',
        borderRadius: mine ? '10px 10px 3px 10px' : '10px 10px 10px 3px',
        bgcolor: mine ? MARK : '#ffffff',
        fontSize: '0.9375rem',
        lineHeight: 1.4,
        '& b': { fontWeight: 600 },
      }}
    >
      {children}
      <Box component="small" sx={{ display: 'block', textAlign: 'right', fontSize: '11px', color: CHAT_MUTED, mt: '2px' }}>
        {time}
      </Box>
    </Box>
  );
}

const ReceiptRule = () => <Box sx={{ borderTop: '1px dashed #b9c0bb', my: '5px' }} />;

function ReceiptRow({ item, price, bold = false }: { item: string; price: string; bold?: boolean }) {
  return (
    <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 1, fontWeight: bold ? 700 : undefined }}>
      <span>{item}</span>
      <span>{price}</span>
    </Box>
  );
}
