// What the agent's /v1/receipt read (docs/04 §4.11 "The shapes of /v1/receipt") → the draft's fields (docs/02 §2.6). Pure, like receiptToDraft.
// The agent's total is final: an integer of VND that check_total already passed, so there is no digit-picking here, only a check that it is money.
// The category is the longest keyword match (the text parser's rule) on the merchant and item names, else Khác.
import { bestCategory } from '../bot/parser.js';
import { MAX_MONEY } from '../models/Transaction.js';
import { normalize } from '../utils/normalize.js';
import { receiptDate, unreadable } from './receipts.js';

export function qwenToDraft(answer, { categories, now = new Date() }) {
  const { total } = answer; // NO_TOTAL and UNREADABLE (`{ error }`) have none
  if (!Number.isSafeInteger(total) || total <= 0 || total > MAX_MONEY) throw unreadable();

  const merchant = String(answer.merchant ?? '').trim();
  const items = (Array.isArray(answer.items) ? answer.items : []).map((item) => ({ name: item.name, quantity: item.quantity, unitPrice: item.unitPrice, amount: item.amount }));
  const words = normalize([merchant, ...items.map((item) => item.name)].join(' ')).replace(/[^a-z0-9]+/g, ' ');
  const category = bestCategory(categories, ` ${words.trim()} `) ?? categories.find((c) => c.isFallback);

  return {
    type: 'expense',
    amount: total,
    categoryId: category?._id,
    occurredAt: receiptDate(answer.date, now),
    note: merchant.slice(0, 200),
    receipt: {
      merchant,
      date: answer.date,
      total,
      items,
      reconciled: answer.reconciliation?.isConsistent === true, // the line items add up to the total
      kieMs: Math.round(answer.ms) || 0, // how long the reader took (the field keeps the name it had when KIE was the reader)
    },
  };
}
