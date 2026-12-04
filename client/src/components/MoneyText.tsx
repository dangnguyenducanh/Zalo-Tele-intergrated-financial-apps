import { Box } from '@mui/material';
import { useAppSelector } from '@/app/hooks';
import { formatMoney } from '@/i18n/format';
import { moneySx } from '@/theme/theme';

// Formats whole VND in the current language: "45.000 ₫" (vi) or "₫45,000" (en), in JetBrains Mono. An amount never
// wraps: a line break inside "-1.234.567.890 ₫" or after the minus sign would read as a different number (BUG-021).
// `flow` colours money by direction (user, 2026-12-04): "out" (spent) is red, "in" (received) is green. Leave it out
// for a balance or a limit. The sign stays in the text, so colour is never the only signal.
export default function MoneyText({ amount, flow }: { amount: number; flow?: 'in' | 'out' }) {
  const language = useAppSelector((s) => s.ui.language);
  return (
    <Box component="span" sx={{ ...moneySx, whiteSpace: 'nowrap', ...(flow && { color: flow === 'in' ? 'income' : 'spend' }) }}>
      {formatMoney(amount, language)}
    </Box>
  );
}
