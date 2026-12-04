import { Box, ButtonBase, Typography } from '@mui/material';
import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router';
import ChatLinks from '@/features/bot/LinkCard';
import { markSx } from '@/theme/theme';
import AssistantForm from './AssistantForm';
import CategoriesSection from './CategoriesSection';
import PasswordForm from './PasswordForm';
import PreferencesForm from './PreferencesForm';
import ProfileForm from './ProfileForm';
import ReminderForm from './ReminderForm';
import Section from './Section';
import SessionsList from './SessionsList';
import { useLogOut } from './useLogOut';

// The sections in page order; each id is the anchor of its sub-nav link (/settings#chats). The old /categories
// redirects to #categories.
const SECTIONS = ['profile', 'chats', 'categories', 'reminders', 'copilot', 'appearance', 'security'] as const;
type SectionId = (typeof SECTIONS)[number];
const isSection = (id: string): id is SectionId => (SECTIONS as readonly string[]).includes(id);
const SETTLE_MS = 800;

const linkSx = {
  display: 'block',
  font: 'inherit',
  fontSize: '0.9375rem',
  fontWeight: 500,
  color: 'text.secondary',
  textDecoration: 'none',
  borderRadius: '4px',
  whiteSpace: 'nowrap',
  py: { lg: 0.875 },
  '&:hover': { color: 'ink' },
  '&[aria-current="true"]': { color: 'ink', fontWeight: 650 },
} as const;

// /settings (docs/05 §5.7): profile, chat linking, categories, reminders, Copilot, appearance and security on one page.
// Desktop: a sticky sub-nav beside the sections; the section in view wears the highlighter (scroll-spy). Phone: the
// sub-nav is a row under the title that scrolls sideways on its own, and the sections stack. Each part saves on its own.
export default function SettingsPage() {
  const { t } = useTranslation('settings');
  const { hash } = useLocation();
  const navigate = useNavigate();
  const logOut = useLogOut();
  const [current, setCurrent] = useState<SectionId>('profile');
  const [seenHash, setSeenHash] = useState<string | null>(null);
  const settling = useRef<number | undefined>(undefined); // a timer while a jump settles

  // A jump wins over the scroll-spy for a moment, so the spy does not move the highlighter back while the page settles.
  const settle = useCallback(() => {
    window.clearTimeout(settling.current);
    settling.current = window.setTimeout(() => (settling.current = undefined), SETTLE_MS);
  }, []);

  // Opening /settings#categories (or the hash changing while here) makes that section current and scrolls to it.
  const hashId = hash.slice(1);
  if (hash !== seenHash) {
    setSeenHash(hash);
    if (isSection(hashId)) setCurrent(hashId);
  }
  useEffect(() => {
    if (!isSection(hashId)) return;
    settle();
    document.getElementById(hashId)?.scrollIntoView?.({ block: 'start' });
  }, [hashId, settle]);

  // Scroll-spy: the first section crossing the upper part of the window is the current one.
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const inBand = new Set<string>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) inBand.add(entry.target.id);
          else inBand.delete(entry.target.id);
        }
        const first = SECTIONS.find((id) => inBand.has(id));
        if (first && settling.current === undefined) setCurrent(first);
      },
      { rootMargin: '-15% 0px -60% 0px' },
    );
    for (const id of SECTIONS) {
      const section = document.getElementById(id);
      if (section) observer.observe(section);
    }
    return () => observer.disconnect();
  }, []);

  function jump(event: MouseEvent, id: SectionId) {
    event.preventDefault();
    setCurrent(id);
    settle();
    const section = document.getElementById(id);
    section?.scrollIntoView?.({ block: 'start' });
    section?.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true }); // keyboard users land in the section
    void navigate({ hash: id }, { replace: true });
  }

  return (
    <>
      <title>{`${t('title')} · ${t('common:appName')}`}</title>
      <Typography variant="h4" component="h1" sx={{ fontSize: { xs: '2rem', sm: '2.5rem' } }}>
        {t('title')}
      </Typography>
      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: { xs: 'minmax(0, 1fr)', lg: '196px minmax(0, 780px)' },
          gap: { xs: 3, lg: 7 },
          mt: { xs: 1.5, lg: 3.5 },
          alignItems: 'start',
        }}
      >
        <Box
          component="nav"
          aria-label={t('nav.label')}
          sx={{
            position: { lg: 'sticky' },
            top: { lg: 24 },
            display: 'flex',
            flexDirection: { xs: 'row', lg: 'column' },
            alignItems: { xs: 'center', lg: 'flex-start' },
            gap: { xs: 2.5, lg: 0 },
            overflowX: { xs: 'auto', lg: 'visible' },
            py: { xs: 1, lg: 0 },
            px: { xs: 0.5, lg: 0 },
            minWidth: 0,
          }}
        >
          {SECTIONS.map((id) => (
            <Box key={id} component="a" href={`#${id}`} aria-current={current === id ? 'true' : undefined} onClick={(event: MouseEvent) => jump(event, id)} sx={linkSx}>
              {current === id ? (
                <Box component="span" sx={markSx}>
                  {t(`nav.${id}`)}
                </Box>
              ) : (
                t(`nav.${id}`)
              )}
            </Box>
          ))}
          <ButtonBase onClick={() => void logOut()} sx={{ ...linkSx, mt: { lg: 1.75 } }}>
            {t('nav.logout')}
          </ButtonBase>
        </Box>
        <Box sx={{ minWidth: 0 }}>
          <ProfileForm />
          <ChatLinks />
          <CategoriesSection />
          <ReminderForm />
          <AssistantForm />
          <PreferencesForm />
          <Section id="security" title={t('security.title')} description={t('security.intro')}>
            <PasswordForm />
            <SessionsList />
          </Section>
        </Box>
      </Box>
    </>
  );
}
