import { Box } from '@mui/material';
import { useAppSelector } from '@/app/hooks';
import { formatMoney } from '@/i18n/format';
import { moneySx } from '@/theme/theme';

type Props = {
  amount: number; // whole VND; with `type` it is the positive amount and the type gives the sign
  type?: 'expense' | 'income'; // spend: ink with a true minus "−"; income: the income colour with "+"
  draft?: boolean; // a draft is not counted yet: ink3, the sign stays
  fit?: boolean; // the figure shrinks to its block instead of overflowing it (a 14-digit amount at 360 px)
};

// Formats whole VND in the current language: "45.000 ₫" (vi) or "₫45,000" (en). An amount never wraps: a line break inside
// "−1.234.567.890 ₫" or after the minus sign would read as a different number (BUG-021). Without `type` it is a plain amount in the
// text colour around it (a balance), with a true minus when it is negative; zero never has a sign.
//
//   <MoneyText amount={45000} type="expense" />            −45.000 ₫
//   <MoneyText amount={15000000} type="income" />          +15.000.000 ₫ in the income colour
//   <MoneyText amount={212000} type="expense" draft />     −212.000 ₫ in ink3
//   <MoneyText amount={balance} fit />                     never wider than the block it sits in
//
// `fit` measures the width of its parent (a container query), so the parent must give it one: a block does, and so does a flex row, where the
// block takes the room the other items leave (flex: 1 1 auto, min-width: 0) and the row's text-align puts the figure at its start or end. The
// block has no width of its own, so never put it in a shrink-to-fit parent (an inline-flex, a float, an auto table column).
export default function MoneyText({ amount, type, draft = false, fit = false }: Props) {
  const language = useAppSelector((s) => s.ui.language);
  // With a type the amount is positive and the type gives the sign; without one formatMoney writes the minus of a negative.
  const text = type ? `${amount === 0 ? '' : type === 'income' ? '+' : '−'}${formatMoney(Math.abs(amount), language)}` : formatMoney(amount, language);
  const color = draft ? 'ink3' : type === 'income' ? 'income' : type === 'expense' ? 'text.primary' : undefined;
  const figure = (
    <Box
      component="span"
      // A character is at most about 0.6 em wide, so a font of 160 / length % of the block (cqi) fits it, up to the size around it.
      style={fit ? ({ '--money-fit': `${(160 / text.length).toFixed(2)}cqi` } as React.CSSProperties) : undefined}
      sx={{ ...moneySx, color, fontWeight: type ? 500 : undefined, ...(fit && { fontSize: 'min(1em, var(--money-fit))' }) }}
    >
      {text}
    </Box>
  );
  // The block that measures the width the figure may use; cqi is a share of its width.
  return fit ? (
    <Box component="span" data-fit="true" sx={{ display: 'block', containerType: 'inline-size', flex: '1 1 auto', minWidth: 0 }}>
      {figure}
    </Box>
  ) : (
    figure
  );
}
