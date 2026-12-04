import { Box, Stack, Typography } from '@mui/material';
import { useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useGetDraftsQuery } from './botApi';
import DraftCard from './DraftCard';

// "Chờ bạn xác nhận (n)" on "Hôm nay": drafts from every source (Telegram, Zalo, WhatsApp, receipts) waiting for OK,
// GET /transactions?status=draft. Hidden when there are none; a failed request shows in the page's one error with Retry.
// `onEmpty` gets focus when the last slip leaves with the button that had it (the heading leaves too).
export default function DraftList({ onEmpty }: { onEmpty?: () => void }) {
  const { t } = useTranslation('bot');
  const titleId = useId();
  // Drafts also change in the chats (✅ / "ok" / "huy"), which the web's tags never hear about, so the list asks the
  // server again each time the page opens or the tab comes back, instead of showing a cached list (BUG-004).
  const { data } = useGetDraftsQuery(undefined, { refetchOnMountOrArgChange: true, refetchOnFocus: true });
  const heading = useRef<HTMLHeadingElement>(null);
  if (!data || data.items.length === 0) return null;

  const gone = () => (data.items.length > 1 ? heading.current?.focus() : onEmpty?.());

  return (
    <Box component="section" aria-labelledby={titleId} sx={{ mt: { xs: 5, md: 6.5 } }}>
      <Stack direction="row" sx={{ alignItems: 'baseline', gap: 1.5, pb: 1.375, borderBottom: '1.5px solid', borderColor: 'ink' }}>
        <Typography id={titleId} ref={heading} tabIndex={-1} variant="h5" component="h2" sx={{ fontSize: { xs: '1.25rem', sm: '1.375rem' } }}>
          {t('drafts.title')}{' '}
          <Box component="span" sx={{ fontFamily: 'var(--font-mono)', fontWeight: 600, fontSize: '0.9375rem', letterSpacing: 0, ml: 0.5 }}>
            {data.total}
          </Box>
        </Typography>
      </Stack>
      <Stack sx={{ mt: 1.5, gap: 1 }}>
        {data.items.map((draft) => (
          // A confirmed or discarded slip leaves with the button that had focus: focus goes to the heading, not <body>.
          <DraftCard key={draft.id} draft={draft} onGone={gone} />
        ))}
      </Stack>
    </Box>
  );
}
