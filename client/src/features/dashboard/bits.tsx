import { Box, Stack } from '@mui/material';
import Camera from 'lucide-react/icons/camera';
import Pencil from 'lucide-react/icons/pencil';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import ChatLogo from '@/components/ChatLogo';
import MoneyText from '@/components/MoneyText';
import { DEFAULT_COLOR } from '@/features/categories/icons';
import type { Transaction, TransactionType } from '@/features/transactions/transactionsApi';
import { SMALL_ICON as SMALL, visuallyHidden } from './today';

// Small pieces the "Hôm nay" page shares between the hero, the composer, the drafts and today's list.

// "−45.000 ₫" in red for money out, "+45.000 ₫" in green for money in: the sign says it, not only the colour.
export function SignedMoney({ type, amount }: { type: TransactionType; amount: number }) {
  const income = type === 'income';
  return (
    <Box component="span" sx={{ whiteSpace: 'nowrap', color: income ? 'income' : 'spend', fontFamily: 'var(--font-mono)', fontWeight: 500 }}>
      {income && '+'}
      <MoneyText amount={income ? amount : -amount} flow={income ? 'in' : 'out'} />
    </Box>
  );
}

// The category's colour as an 8px dot before its name. Decorative: the name follows.
export function Dot({ color }: { color?: string }) {
  return <Box component="span" aria-hidden sx={{ width: 8, height: 8, borderRadius: '50%', flexShrink: 0, display: 'inline-block', bgcolor: color || DEFAULT_COLOR }} />;
}

// Where an entry came from: the chat app's own mark (its name for screen readers, or beside it when `named`), a camera and
// "Ảnh" for a receipt photo, a pencil and "Web" for the web app. `children` follows (a time).
export function SourceMark({ source, named = false, children }: { source: Transaction['source']; named?: boolean; children?: ReactNode }) {
  const { t } = useTranslation('bot');
  const chat = source === 'telegram' || source === 'zalo' || source === 'whatsapp';
  const name = chat ? t(`sources.${source}`) : t(source === 'receipt' ? 'dashboard:source.photo' : 'dashboard:source.web');
  return (
    <Stack component="span" direction="row" sx={{ alignItems: 'center', gap: 0.75, color: 'text.secondary', fontSize: '0.84375rem', whiteSpace: 'nowrap', minWidth: 0 }}>
      {chat ? <ChatLogo app={source} size={16} /> : source === 'receipt' ? <Camera {...SMALL} /> : <Pencil {...SMALL} />}
      {/* The zalo mark is a wordmark: it already reads "Zalo". */}
      <Box component="span" sx={chat && (!named || source === 'zalo') ? visuallyHidden : undefined}>
        {name}
      </Box>
      {children && (
        <Box component="span">
          {!chat && '· '}
          {children}
        </Box>
      )}
    </Stack>
  );
}
