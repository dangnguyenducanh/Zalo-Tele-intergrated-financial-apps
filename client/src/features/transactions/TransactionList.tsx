import { Box, ButtonBase, Typography, useMediaQuery, useTheme } from '@mui/material';
import { useTranslation } from 'react-i18next';
import ReceiptText from 'lucide-react/icons/receipt-text';
import { useAppSelector } from '@/app/hooks';
import ChatLogo from '@/components/ChatLogo';
import { Pencil } from '@/components/icons';
import MoneyText from '@/components/MoneyText';
import { categoryName, useGetCategoriesQuery } from '@/features/categories/categoriesApi';
import { DEFAULT_COLOR } from '@/features/categories/icons';
import { useGetWalletsQuery } from '@/features/wallets/walletsApi';
import { formatDate } from '@/i18n/format';
import { moneySx, needsYouSx } from '@/theme/theme';
import { relativeDay, shortDay, vnDay } from './helpers';
import type { Transaction, TransactionType } from './transactionsApi';

type Props = {
  items: Transaction[];
  dayNets?: Map<string, number>; // confirmed income − expense per day (stats); absent when the list is filtered
  onEdit: (transaction: Transaction) => void;
};

// "−45.000 ₫" in red or "+15.000.000 ₫" in green: the sign says the direction, so colour is never the only signal.
export function SignedMoney({ type, amount }: { type: TransactionType; amount: number }) {
  const flow = type === 'income' ? 'in' : 'out';
  return (
    <Box component="span" sx={{ ...moneySx, whiteSpace: 'nowrap', color: flow === 'in' ? 'income' : 'spend' }}>
      {flow === 'in' ? '+' : '−'}
      <MoneyText amount={amount} flow={flow} />
    </Box>
  );
}

// The small yellow "Nháp" tag of a draft (dark ink on yellow in both themes).
export function DraftTag({ label }: { label: string }) {
  return (
    <Box component="span" sx={{ font: '600 11.5px/18px inherit', color: '#0d2a1c', bgcolor: 'mark', px: 0.75, borderRadius: '3px', whiteSpace: 'nowrap' }}>
      {label}
    </Box>
  );
}

// Where a transaction came from: the chat app's mark (its name for screen readers), a receipt icon, or the pen for the web.
function Source({ source, withLabel }: { source: Transaction['source']; withLabel: boolean }) {
  const { t } = useTranslation('transactions');
  const label = t(`sources.${source}`);
  const chat = source === 'telegram' || source === 'zalo' || source === 'whatsapp';
  const Icon = source === 'receipt' ? ReceiptText : Pencil;
  // Zalo's mark is its wordmark, so its name is not written twice.
  const showLabel = withLabel && source !== 'zalo';
  return (
    <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, whiteSpace: 'nowrap' }}>
      {chat ? <ChatLogo app={source} size={14} /> : <Icon size={14} strokeWidth={1.75} aria-hidden />}
      <Box component="span" sx={showLabel ? undefined : visuallyHidden}>
        {label}
      </Box>
    </Box>
  );
}

// Read by screen readers, not shown.
const visuallyHidden = { position: 'absolute', width: '1px', height: '1px', margin: '-1px', overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' } as const;

const dotSx = (color: string) => ({ width: 8, height: 8, borderRadius: '50%', flex: 'none', display: 'inline-block', bgcolor: color });

// The list grouped by Vietnamese calendar day: a day heading with the day's net, then one row per transaction.
// Phones get two lines per row, wider screens aligned columns (draft 3, ledger-phone / today-desktop). A row opens the edit dialog.
export default function TransactionList({ items, dayNets, onEdit }: Props) {
  const { t } = useTranslation('transactions');
  const language = useAppSelector((s) => s.ui.language);
  const phone = useMediaQuery(useTheme().breakpoints.down('sm'));
  const { data: categories = [] } = useGetCategoriesQuery();
  const { data: wallets = [] } = useGetWalletsQuery({ includeArchived: true });

  const days: { day: string; items: Transaction[] }[] = [];
  for (const transaction of items) {
    const day = vnDay(transaction.occurredAt);
    const last = days.at(-1);
    if (last?.day === day) last.items.push(transaction);
    else days.push({ day, items: [transaction] });
  }

  function heading(day: string) {
    const noon = `${day}T12:00:00+07:00`;
    const weekday = formatDate(noon, language, { weekday: 'long' });
    const date = shortDay(day, language);
    const relative = relativeDay(day);
    return [`${weekday.charAt(0).toUpperCase()}${weekday.slice(1)} ${date}`, relative && t(`days.${relative}`)].filter(Boolean).join(' · ');
  }

  function row(transaction: Transaction) {
    const category = categories.find((c) => c.id === transaction.categoryId);
    const categoryLabel = category ? categoryName(category, language) : t('quickAdd.noCategory');
    const wallet = wallets.find((w) => w.id === transaction.walletId)?.name ?? '';
    const time = formatDate(transaction.occurredAt, language, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    const draft = transaction.status === 'draft';
    const title = transaction.note || categoryLabel;
    const where = (
      <>
        <Box component="span" aria-hidden sx={dotSx(category?.color || DEFAULT_COLOR)} />
        <span>{[categoryLabel, wallet].filter(Boolean).join(' · ')}</span>
      </>
    );
    const rowSx = {
      width: '100%',
      textAlign: 'left',
      font: 'inherit',
      color: 'text.primary',
      borderBottom: 1,
      borderColor: 'rule',
      '&:hover': { bgcolor: 'panel2' },
      ...(draft && { ...needsYouSx, pl: 1.5 }),
    } as const;

    if (phone) {
      return (
        <ButtonBase onClick={() => onEdit(transaction)} sx={{ ...rowSx, display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: '4px 12px', py: 1.5 }}>
          <Box component="span" sx={{ fontWeight: 600, fontSize: 15.5, overflowWrap: 'anywhere' }}>
            {title}
          </Box>
          <Box component="span" sx={{ gridRow: 1, gridColumn: 2, fontSize: 15.5, textAlign: 'right' }}>
            <SignedMoney type={transaction.type} amount={transaction.amount} />
          </Box>
          <Box component="span" sx={{ gridColumn: 1, display: 'flex', alignItems: 'center', gap: 0.75, flexWrap: 'wrap', fontSize: 13.5, color: 'text.secondary', overflowWrap: 'anywhere' }}>
            {draft && <DraftTag label={t('draft')} />}
            {where}
            <span aria-hidden>·</span>
            <span>{time}</span>
            {transaction.source !== 'web' && (
              <>
                <span aria-hidden>·</span>
                <Source source={transaction.source} withLabel={false} />
              </>
            )}
          </Box>
        </ButtonBase>
      );
    }

    return (
      <ButtonBase
        onClick={() => onEdit(transaction)}
        sx={{ ...rowSx, display: 'grid', gridTemplateColumns: '46px minmax(0, 1fr) minmax(0, 200px) 104px auto', columnGap: 2, alignItems: 'center', py: 1.5 }}
      >
        <Box component="span" sx={{ gridColumn: 2, gridRow: 1, display: 'flex', alignItems: 'center', gap: 1, fontWeight: 600, overflowWrap: 'anywhere', minWidth: 0 }}>
          {title}
          {draft && <DraftTag label={t('draft')} />}
        </Box>
        <Box component="span" sx={{ gridColumn: 1, gridRow: 1, ...moneySx, fontSize: 13, color: 'ink3' }}>
          {time}
        </Box>
        <Box component="span" sx={{ display: 'flex', alignItems: 'center', gap: 1, fontSize: 14, color: 'text.secondary', overflowWrap: 'anywhere', minWidth: 0 }}>
          {where}
        </Box>
        <Box component="span" sx={{ fontSize: 13.5, color: 'text.secondary' }}>
          <Source source={transaction.source} withLabel />
        </Box>
        <Box component="span" sx={{ fontSize: 15.5, textAlign: 'right' }}>
          <SignedMoney type={transaction.type} amount={transaction.amount} />
        </Box>
      </ButtonBase>
    );
  }

  return (
    <Box role="region" aria-label={t('listLabel')}>
      {days.map(({ day, items: dayItems }) => {
        const net = dayNets?.get(day);
        const id = `day-${day}`;
        return (
          <Box component="section" key={day} aria-labelledby={id} sx={{ mt: 3.25 }}>
            <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 2, pb: 1, borderBottom: '1.5px solid', borderColor: 'ink' }}>
              <Typography component="h2" id={id} sx={{ fontWeight: 600, fontSize: 14.5 }}>
                {heading(day)}
              </Typography>
              {net !== undefined && (
                <Box component="span" sx={{ fontSize: 14 }}>
                  <SignedMoney type={net < 0 ? 'expense' : 'income'} amount={Math.abs(net)} />
                </Box>
              )}
            </Box>
            <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
              {dayItems.map((transaction) => (
                <li key={transaction.id}>{row(transaction)}</li>
              ))}
            </Box>
          </Box>
        );
      })}
    </Box>
  );
}
