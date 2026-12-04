import { Box, Button, Stack, TextField } from '@mui/material';
import Check from 'lucide-react/icons/check';
import ChevronDown from 'lucide-react/icons/chevron-down';
import ChevronUp from 'lucide-react/icons/chevron-up';
import TriangleAlert from 'lucide-react/icons/triangle-alert';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppDispatch, useAppSelector } from '@/app/hooks';
import { showSnackbar } from '@/app/uiSlice';
import ConfirmDialog from '@/components/ConfirmDialog';
import MoneyText from '@/components/MoneyText';
import { categoryName, useGetCategoriesQuery } from '@/features/categories/categoriesApi';
import { apiErrorMessage } from '@/features/categories/helpers';
import { Dot, SignedMoney, SourceMark } from '@/features/dashboard/bits';
import { clock, dayBefore, dayMonth, dayWord, SMALL_ICON as SMALL, vnDay } from '@/features/dashboard/today';
import { formatNumber, fromDateTimeInput, isOverMax, MAX_MONEY, parseAmount, toDateTimeInput } from '@/features/transactions/helpers';
import { useDeleteTransactionMutation, type TransactionInput, type TransactionType } from '@/features/transactions/transactionsApi';
import { useGetWalletsQuery } from '@/features/wallets/walletsApi';
import { formatMoney } from '@/i18n/format';
import { FONT_MONO, needsYouSx, RADIUS } from '@/theme/theme';
import { vnToday } from '@/utils/vnToday';
import { useConfirmDraftMutation, type Draft } from './botApi';

// One draft as a white slip with the yellow "needs you" marker (docs/design/highlighter-ledger, "Hôm nay"): where it came
// from and when, what the user wrote, what the parser made of it, the amount, and OK / Sửa / Bỏ.
// OK = POST /transactions/:id/confirm, with the fields changed under Sửa (if any): one step, so a draft confirmed in
// the chat meanwhile is refused (409) without its saved amount being overwritten.
// Bỏ = DELETE /transactions/:id, after asking. Either way the list refetches and the slip goes away, so onGone()
// moves focus out of it first.
export default function DraftCard({ draft, onGone }: { draft: Draft; onGone: () => void }) {
  const { t } = useTranslation('bot');
  const dispatch = useAppDispatch();
  const language = useAppSelector((s) => s.ui.language);
  const { data: categories = [] } = useGetCategoriesQuery();
  const { data: wallets = [] } = useGetWalletsQuery({ includeArchived: true });
  const [deleteTransaction] = useDeleteTransactionMutation();
  const [confirmDraft] = useConfirmDraftMutation();
  const editorId = useId();
  const itemsId = useId();
  const form = useRef<HTMLFormElement>(null);
  const focusNext = useRef<string | null>(null); // a field to focus once the editor has opened

  const startTime = toDateTimeInput(draft.occurredAt);
  const startAmount = formatNumber(draft.amount, language);
  const [editing, setEditing] = useState(false);
  const [showItems, setShowItems] = useState(false);
  const [type, setType] = useState<TransactionType>(draft.type);
  const [amountText, setAmountText] = useState(startAmount);
  const [categoryId, setCategoryId] = useState(draft.categoryId);
  const [walletId, setWalletId] = useState(draft.walletId);
  const [dateTime, setDateTime] = useState(startTime);
  const [note, setNote] = useState(draft.note);
  const [submitted, setSubmitted] = useState(false); // errors show after the first OK
  const [busy, setBusy] = useState(false);
  const [askDiscard, setAskDiscard] = useState(false);

  useEffect(() => {
    if (!editing || !focusNext.current) return;
    (form.current?.elements.namedItem(focusNext.current) as HTMLElement | null)?.focus();
    focusNext.current = null;
  }, [editing]);

  const categoryOptions = categories.filter((c) => c.type === type);
  const walletOptions = wallets.filter((w) => !w.archived || w.id === draft.walletId);
  const amount = parseAmount(amountText);
  const wrong = {
    amount: amount === null,
    categoryId: !categoryOptions.some((c) => c.id === categoryId),
    walletId: !walletOptions.some((w) => w.id === walletId),
    occurredAt: !dateTime,
  };
  const errors: Partial<typeof wrong> = submitted ? wrong : {};
  const title = draft.note || draft.receipt?.merchant || t('transactions:noNote');
  const category = categories.find((c) => c.id === draft.categoryId);
  const wallet = wallets.find((w) => w.id === draft.walletId);
  const items = draft.receipt?.items ?? [];
  const today = vnToday();
  const day = vnDay(draft.occurredAt);
  // "08:02" today, "hôm qua 21:14", else "19/11 21:14".
  const time = clock(draft.occurredAt, language);
  const when =
    day === today
      ? time
      : `${day === dayBefore(today) ? t('dashboard:day.yesterday') : dayMonth(draft.occurredAt, language)} ${time}`;

  const say = (message: string, severity: 'success' | 'warning' | 'error') => dispatch(showSnackbar({ message, severity }));

  // Closing the editor drops its changes: OK must never send edits the user can no longer see.
  function toggleEditor() {
    if (editing) {
      setType(draft.type);
      setAmountText(startAmount);
      setCategoryId(draft.categoryId);
      setWalletId(draft.walletId);
      setDateTime(startTime);
      setNote(draft.note);
      setSubmitted(false);
    }
    setEditing(!editing);
  }

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitted(true);
    const firstWrong = (Object.keys(wrong) as (keyof typeof wrong)[]).find((key) => wrong[key]);
    if (firstWrong || amount === null) {
      // e.g. its category was deleted meanwhile: the editor opens on the field to fix, and nothing is sent.
      if (editing) (event.currentTarget.elements.namedItem(firstWrong ?? 'amount') as HTMLElement | null)?.focus();
      else {
        focusNext.current = firstWrong ?? 'amount';
        setEditing(true);
      }
      return;
    }
    const fields: TransactionInput = {
      type,
      amount,
      categoryId,
      walletId,
      occurredAt: dateTime === startTime ? draft.occurredAt : fromDateTimeInput(dateTime), // unchanged: keep the seconds
      note: note.trim(),
    };
    const changed = (Object.keys(fields) as (keyof TransactionInput)[]).some((key) => fields[key] !== draft[key]);
    setBusy(true);
    try {
      const { budgetWarning } = await confirmDraft({ id: draft.id, changes: changed ? fields : undefined }).unwrap();
      if (budgetWarning) say(t('drafts.budgetWarning', { percent: budgetWarning.percent }), 'warning');
      else say(t('drafts.confirmed'), 'success');
      onGone();
    } catch (error) {
      say(apiErrorMessage(error), 'error');
      setBusy(false);
      // 409 ALREADY_CONFIRMED (confirmed in the chat meanwhile) or 404 (deleted): the slip leaves the list too.
      const { status } = error as { status?: unknown };
      if (status === 404 || status === 409) onGone();
    }
  }

  async function discard() {
    setAskDiscard(false);
    try {
      await deleteTransaction(draft.id).unwrap();
      say(t('drafts.discarded'), 'success');
      onGone();
    } catch (error) {
      say(apiErrorMessage(error), 'error');
    }
  }

  const select = { select: { native: true }, inputLabel: { shrink: true } }; // the phone's own picker

  return (
    <Box
      component="form"
      ref={form}
      noValidate
      onSubmit={confirm}
      aria-label={title}
      sx={{
        ...needsYouSx,
        display: 'grid',
        gridTemplateColumns: { xs: 'minmax(0, 1fr) auto', sm: '132px minmax(0, 1fr) auto auto' },
        gridTemplateAreas: {
          xs: '"src amt" "body body" "items items" "edit edit" "acts acts"',
          sm: '"src body amt acts" ". items items ." "edit edit edit edit"',
        },
        columnGap: 2,
        rowGap: 0.75,
        alignItems: 'start',
        p: { xs: '13px 12px 13px 18px', sm: '14px 14px 14px 20px' },
        bgcolor: 'background.paper',
        border: 1,
        borderColor: 'rule',
        borderRadius: `${RADIUS.control}px`,
      }}
    >
      <Box sx={{ gridArea: 'src', pt: '2px', minWidth: 0 }}>
        <SourceMark source={draft.source}>{when}</SourceMark>
      </Box>

      <Box sx={{ gridArea: 'body', minWidth: 0 }}>
        {/* What the user sent, as they wrote it (a chat line in quotes), or the shop a receipt came from. */}
        {draft.receipt?.merchant || !draft.note ? (
          <Box sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{draft.receipt?.merchant || title}</Box>
        ) : (
          <Box sx={{ fontFamily: FONT_MONO, fontWeight: 500, letterSpacing: '-0.01em', overflowWrap: 'anywhere' }}>“{draft.note}”</Box>
        )}
        <Stack direction="row" sx={{ flexWrap: 'wrap', alignItems: 'center', columnGap: 1, rowGap: 0.25, mt: 0.375, fontSize: '0.875rem', color: 'text.secondary' }}>
          <Dot color={category?.color} />
          <span>{[category ? categoryName(category, language) : '', wallet?.name ?? '', dayWord(draft.occurredAt, today, language, t)].filter(Boolean).join(' · ')}</span>
          {items.length > 0 && (
            <Button
              type="button"
              size="small"
              aria-expanded={showItems}
              aria-controls={itemsId}
              onClick={() => setShowItems(!showItems)}
              endIcon={showItems ? <ChevronUp {...SMALL} /> : <ChevronDown {...SMALL} />}
              sx={{ minHeight: 0, px: 0.5, py: 0, color: 'ink', fontSize: 'inherit', '& .MuiButton-endIcon': { ml: 0.25 } }}
            >
              {t('drafts.itemsShort', { count: items.length })}
            </Button>
          )}
        </Stack>
      </Box>

      <Box sx={{ gridArea: 'amt', textAlign: 'right', pt: '1px', fontSize: '0.96875rem' }}>
        <SignedMoney type={draft.type} amount={draft.amount} />
      </Box>

      <Stack direction="row" sx={{ gridArea: 'acts', gap: 0.75, mt: { xs: 0.75, sm: 0 }, '& > *': { flex: { xs: 1, sm: 'none' } } }}>
        <Button type="submit" variant="contained" size="small" loading={busy}>
          {t('drafts.confirm')}
        </Button>
        <Button type="button" variant="outlined" size="small" aria-expanded={editing} aria-controls={editorId} disabled={busy} onClick={toggleEditor}>
          {t('drafts.edit')}
        </Button>
        <Button type="button" size="small" disabled={busy} onClick={() => setAskDiscard(true)}>
          {t('drafts.discard')}
        </Button>
      </Stack>

      {items.length > 0 && (
        <Box
          id={itemsId}
          hidden={!showItems}
          sx={{ gridArea: 'items', mt: 1.25, pt: 1, borderTop: '1px dashed', borderColor: 'rule2', fontSize: '0.84375rem', color: 'text.secondary' }}
        >
          <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
            {items.map((item, index) => (
              <Stack component="li" key={index} direction="row" sx={{ justifyContent: 'space-between', gap: 2, py: 0.25 }}>
                <Box component="span" sx={{ overflowWrap: 'anywhere', minWidth: 0 }}>
                  {item.name}
                  {item.quantity && item.unitPrice ? ` · ${item.quantity} × ${formatMoney(item.unitPrice, language)}` : ''}
                </Box>
                {item.amount !== undefined && <MoneyText amount={item.amount} />}
              </Stack>
            ))}
          </Box>
          {/* The draft's amount is the payable total the reader found; the items are only checked against it. */}
          <Stack direction="row" sx={{ gap: 0.75, alignItems: 'flex-start', mt: 0.75, fontWeight: 500, color: draft.receipt?.reconciled ? 'income' : 'warning.main' }}>
            {draft.receipt?.reconciled ? <Check {...SMALL} /> : <TriangleAlert {...SMALL} />}
            <span>{t(draft.receipt?.reconciled ? 'drafts.reconciledLine' : 'drafts.notReconciledLine')}</span>
          </Stack>
        </Box>
      )}

      {editing && (
        <Box id={editorId} sx={{ gridArea: 'edit', mt: 1.5, display: 'grid', gap: 2, gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, 1fr)', lg: 'repeat(3, 1fr)' } }}>
          <TextField name="type" select label={t('transactions:fields.type')} value={type} onChange={(event) => setType(event.target.value as TransactionType)} slotProps={select}>
            <option value="expense">{t('transactions:types.expense')}</option>
            <option value="income">{t('transactions:types.income')}</option>
          </TextField>
          <TextField
            name="amount"
            label={t('transactions:fields.amount')}
            value={amountText}
            onChange={(event) => setAmountText(event.target.value)}
            onBlur={() => amount !== null && setAmountText(formatNumber(amount, language))}
            error={errors.amount}
            helperText={
              errors.amount
                ? isOverMax(amountText)
                  ? t('transactions:validation.amountMax', { max: formatMoney(MAX_MONEY, language) })
                  : t('transactions:validation.amount')
                : amount !== null
                  ? `= ${formatMoney(amount, language)}`
                  : ' '
            }
            required
            slotProps={{ htmlInput: { autoComplete: 'off' } }}
          />
          <TextField
            name="categoryId"
            select
            label={t('transactions:fields.category')}
            value={categoryOptions.some((c) => c.id === categoryId) ? categoryId : ''}
            onChange={(event) => setCategoryId(event.target.value)}
            error={errors.categoryId}
            helperText={errors.categoryId ? t('transactions:validation.category') : undefined}
            required
            slotProps={select}
          >
            <option value="" disabled />
            {categoryOptions.map((c) => (
              <option key={c.id} value={c.id}>
                {categoryName(c, language)}
              </option>
            ))}
          </TextField>
          <TextField
            name="walletId"
            select
            label={t('transactions:fields.wallet')}
            value={walletOptions.some((w) => w.id === walletId) ? walletId : ''}
            onChange={(event) => setWalletId(event.target.value)}
            error={errors.walletId}
            helperText={errors.walletId ? t('transactions:validation.wallet') : undefined}
            required
            slotProps={select}
          >
            <option value="" disabled />
            {walletOptions.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </TextField>
          <TextField
            name="occurredAt"
            type="datetime-local"
            label={t('transactions:fields.occurredAt')}
            value={dateTime}
            onChange={(event) => setDateTime(event.target.value)}
            error={errors.occurredAt}
            helperText={errors.occurredAt ? t('transactions:validation.occurredAt') : undefined}
            required
            slotProps={{ inputLabel: { shrink: true } }}
          />
          <TextField name="note" label={t('transactions:fields.note')} value={note} onChange={(event) => setNote(event.target.value)} slotProps={{ htmlInput: { maxLength: 200 } }} />
        </Box>
      )}

      <ConfirmDialog
        open={askDiscard}
        title={t('drafts.discardTitle')}
        message={t('drafts.discardMessage', { name: title })}
        confirmLabel={t('drafts.discard')}
        destructive
        onConfirm={() => void discard()}
        onCancel={() => setAskDiscard(false)}
      />
    </Box>
  );
}
