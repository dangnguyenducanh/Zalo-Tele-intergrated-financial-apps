import { Alert, Box, Button, Chip, CircularProgress, IconButton, InputAdornment, Stack, TextField, Typography } from '@mui/material';
import Camera from 'lucide-react/icons/camera';
import Plus from 'lucide-react/icons/plus';
import { useId, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppDispatch, useAppSelector } from '@/app/hooks';
import { assistantAsked, showSnackbar } from '@/app/uiSlice';
import MoneyText from '@/components/MoneyText';
import { isComplete, toInput } from '@/features/assistant/drafts';
import { useReceiptUpload } from '@/features/bot/ReceiptUpload';
import { categoryName, useGetCategoriesQuery } from '@/features/categories/categoriesApi';
import { apiErrorMessage } from '@/features/categories/helpers';
import { Dot } from '@/features/dashboard/bits';
import { dayWord, ICON, visuallyHidden } from '@/features/dashboard/today';
import TransactionDialog from '@/features/transactions/TransactionDialog';
import {
  useCreateTransactionMutation,
  useLazyParseTransactionsQuery,
  useParseTransactionsQuery,
  type DraftHint,
  type ParsedDraft,
  type ParseResult,
  type TransactionInput,
} from '@/features/transactions/transactionsApi';
import { useDebounced } from '@/features/transactions/useDebounced';
import { useGetWalletsQuery } from '@/features/wallets/walletsApi';
import { errorMessage } from '@/i18n/errors';
import { formatMoney } from '@/i18n/format';
import { FONT_MONO } from '@/theme/theme';
import { vnToday } from '@/utils/vnToday';

// Which dialog is open: "apply" edits one preview line, "save" is the full add form (Shift+Enter).
type OpenForm = { mode: 'apply'; index: number; draft: ParsedDraft } | { mode: 'save'; draft: Partial<ParsedDraft> };

// The composer on "Hôm nay" (docs/05 §5.7, F13): type "phở 45k" like in the chat. After a 300 ms pause the server parser
// (POST /transactions/parse, saves nothing) shows "Sẽ lưu: …"; Enter saves every line, Shift+Enter opens the full form.
// Each part of a preview line is a button that opens that line in the form, to change it before saving.
// A question ("tháng 10 thu bao nhiêu") is not money: the server answers question: true, the preview becomes a notice,
// and Enter, Save, Shift+Enter and "Open full form" do nothing (docs/05 §5.10.2). Only the chip that replaces the preview asks it:
// it opens the Copilot drawer, mounted in AppLayout, and sends the text.
// The camera button inside the field uploads a receipt photo (F10): the draft it makes waits under "Chờ bạn xác nhận".
export default function QuickAdd() {
  const { t } = useTranslation('transactions');
  const dispatch = useAppDispatch();
  const language = useAppSelector((s) => s.ui.language);
  const fieldId = useId();
  const [text, setText] = useState('');
  const value = text.trim();
  const settled = useDebounced(value, 300);
  const preview = useParseTransactionsQuery(settled, { skip: !settled });
  const [parse] = useLazyParseTransactionsQuery();
  const [createTransaction, { isLoading: saving }] = useCreateTransactionMutation();
  const { data: categories = [] } = useGetCategoriesQuery();
  const { data: wallets = [] } = useGetWalletsQuery({ includeArchived: true });
  const receipt = useReceiptUpload();
  const photoInput = useRef<HTMLInputElement>(null);
  // Lines changed through the preview, by line number; they only count while the text is still the same.
  const [edits, setEdits] = useState<{ text: string; drafts: Record<number, ParsedDraft> }>({ text: '', drafts: {} });
  const [error, setError] = useState<string | null>(null); // from the last Enter; cleared when typing
  const [form, setForm] = useState<OpenForm | null>(null);
  // Set before the parse request, not when the save starts, so a second Enter or click during the parse
  // cannot save the same lines twice. A ref, because it must change at once, not on the next render.
  const busy = useRef(false);

  const withEdits = (drafts: ParsedDraft[], forText: string) =>
    drafts.map((draft, i) => (edits.text === forText && edits.drafts[i]) || draft);
  const shown = value ? withEdits(preview.currentData?.drafts ?? [], settled) : []; // an emptied box hides it at once
  // Lines the parser could not use. Saving only the others would silently lose them, so they are named and Enter waits.
  const skipped = ({ noAmountLines, truncated }: ParseResult) =>
    noAmountLines.length > 0 ? t('quickAdd.noAmountLines', { lines: noAmountLines.join(', ') }) : truncated ? t('quickAdd.tooManyLines') : null;
  const isQuestion = Boolean(preview.currentData?.question) && value === settled;
  const warning = preview.currentData && value === settled ? skipped(preview.currentData) : null;
  const notice = preview.error && value === settled ? apiErrorMessage(preview.error) : isQuestion ? t('quickAdd.questionHint') : warning;
  const today = vnToday();

  function reset(count: number) {
    setText('');
    dispatch(showSnackbar({ message: t('quickAdd.saved', { count }), severity: 'success' }));
  }

  // Runs one Enter / Shift+Enter at a time; a press while one is still running is ignored.
  async function once(work: () => Promise<void>) {
    if (busy.current) return;
    busy.current = true;
    try {
      await work();
    } finally {
      busy.current = false;
    }
  }

  // Enter: parse (from the cache when the preview already did) and save each line in order.
  async function saveAll() {
    if (!value) return;
    try {
      const result = await parse(value, true).unwrap();
      if (result.question) return; // a question has no drafts: saving "nothing" must not clear the box or say "saved"
      const problem = skipped(result);
      if (problem) return setError(problem);
      const drafts = withEdits(result.drafts, value);
      if (!drafts.every(isComplete)) return setError(t('quickAdd.incomplete'));
      // ponytail: one request per line; if one fails midway the earlier lines stay saved and the text stays.
      for (const draft of drafts) await createTransaction(toInput(draft)).unwrap();
      reset(drafts.length);
    } catch (failure) {
      setError(apiErrorMessage(failure)); // e.g. NO_AMOUNT_FOUND, in the user's language
    }
  }

  // Shift+Enter or the button: the full form, pre-filled with the first line (or the text as a note).
  async function openFullForm() {
    let draft: Partial<ParsedDraft> = { note: value };
    if (value) {
      try {
        const result = await parse(value, true).unwrap();
        if (result.question) return; // no form with the question as its note
        draft = withEdits(result.drafts, value)[0] ?? draft;
      } catch {
        // no amount: the form starts from the text alone
      }
    }
    setForm({ mode: 'save', draft });
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'Enter') return;
    event.preventDefault(); // no new line; pasted text keeps its lines
    if (event.nativeEvent.isComposing || event.keyCode === 229) return; // an IME is confirming a word
    void once(event.shiftKey ? openFullForm : saveAll);
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    void once(saveAll);
  }

  async function onFormSubmit(fields: TransactionInput) {
    if (form?.mode === 'apply') {
      const index = form.index;
      setEdits((old) => ({ text: settled, drafts: { ...(old.text === settled ? old.drafts : {}), [index]: fields } }));
      return;
    }
    await createTransaction(fields).unwrap();
    reset(1); // the full form saves one line, so the box is cleared
  }

  // One part of a preview line: its visible text is its name; a click opens the line in the form.
  const part = (label: ReactNode, title: string, index: number, draft: ParsedDraft) => (
    <Button
      variant="text"
      size="small"
      title={t('quickAdd.change', { value: title })}
      onClick={() => setForm({ mode: 'apply', index, draft })}
      sx={{ minHeight: 0, minWidth: 0, px: 0.5, py: 0, fontSize: 'inherit', fontWeight: 'inherit', color: 'inherit', gap: 0.75, textDecoration: 'underline dotted', textDecorationColor: (theme) => theme.palette.rule2, textUnderlineOffset: 4 }}
    >
      {label}
    </Button>
  );
  const sep = (
    <Box component="span" aria-hidden sx={{ color: 'rule2' }}>
      ·
    </Box>
  );

  return (
    <Box sx={{ mt: { xs: 3.75, md: 5 }, maxWidth: 680 }}>
      <Stack direction="row" sx={{ justifyContent: 'space-between', alignItems: 'baseline', gap: 2, mb: 1 }}>
        <Box component="label" htmlFor={fieldId} sx={{ fontWeight: 600, fontSize: '0.875rem', '@media (max-width:599.95px)': visuallyHidden }}>
          {t('dashboard:composer.label')}
        </Box>
        <Typography component="span" sx={{ fontSize: '0.875rem', color: 'ink3', display: { xs: 'none', sm: 'inline' } }}>
          {t('dashboard:composer.hint')}
        </Typography>
      </Stack>

      <Box component="form" noValidate onSubmit={onSubmit}>
        <TextField
          id={fieldId}
          placeholder={t('dashboard:composer.placeholder')}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setError(null);
          }}
          onKeyDown={onKeyDown}
          error={error !== null}
          helperText={error ?? notice ?? t('quickAdd.hint')}
          multiline
          maxRows={6}
          fullWidth
          slotProps={{
            htmlInput: { enterKeyHint: 'done', autoComplete: 'off' },
            input: {
              startAdornment: (
                <InputAdornment position="start" sx={{ color: 'ink', alignSelf: 'center' }}>
                  <Plus {...ICON} />
                </InputAdornment>
              ),
              endAdornment: (
                <InputAdornment position="end" sx={{ alignSelf: 'center' }}>
                  <IconButton aria-label={t('dashboard:composer.photo')} title={t('dashboard:composer.photo')} disabled={receipt.busy} onClick={() => photoInput.current?.click()}>
                    {receipt.busy ? <CircularProgress size={18} aria-hidden /> : <Camera {...ICON} />}
                  </IconButton>
                </InputAdornment>
              ),
            },
            // The usual hint is read with the field but not shown: the preview line and "Enter để lưu" say it.
            formHelperText: { sx: error || notice ? { mx: 0, mt: 1 } : visuallyHidden },
          }}
          sx={{
            '& .MuiOutlinedInput-root': { minHeight: { xs: 52, sm: 56 }, py: 1, pl: 2, pr: 1, borderRadius: '8px', fontSize: { xs: '1rem', sm: '1.0625rem' }, fontWeight: 500 },
            '& .MuiOutlinedInput-root .MuiOutlinedInput-notchedOutline, & .MuiOutlinedInput-root:hover .MuiOutlinedInput-notchedOutline': { borderWidth: 1.5, borderColor: 'ink' },
          }}
        />
        {/* accept="image/*" lets a phone offer its camera; whatever the format, it is re-encoded as JPEG */}
        <input
          ref={photoInput}
          type="file"
          accept="image/*"
          hidden
          aria-label={t('bot:upload.button')}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = ''; // so choosing the same photo again still uploads it
            if (file) void receipt.upload(file);
          }}
        />

        <Stack direction="row" sx={{ alignItems: 'flex-start', gap: 1, mt: 1.25, flexWrap: 'wrap' }}>
          <Box sx={{ flex: '1 1 260px', minWidth: 0, fontSize: '0.90625rem', color: 'text.secondary' }}>
            {shown.length > 0 && (
              <Stack direction="row" sx={{ gap: 0.5, alignItems: 'baseline' }}>
                <Box component="span" sx={{ whiteSpace: 'nowrap', py: '1px' }}>
                  {t('dashboard:composer.willSave')}
                </Box>
                <Stack component="ul" aria-label={t('quickAdd.preview')} sx={{ listStyle: 'none', p: 0, m: 0, gap: 0.5, minWidth: 0 }}>
                  {shown.map((draft, i) => {
                    const category = categories.find((c) => c.id === draft.categoryId);
                    const wallet = wallets.find((w) => w.id === draft.walletId);
                    const name = category ? categoryName(category, language) : '';
                    const income = draft.type === 'income';
                    const money = formatMoney(draft.amount, language);
                    const kind = t(income ? 'dashboard:composer.income' : 'dashboard:composer.expense');
                    const hintText = (hint: DraftHint) =>
                      hint.code === 'big'
                        ? t('quickAdd.hintBig', { times: hint.times, category: name, median: formatMoney(hint.median, language) })
                        : t('quickAdd.hintDuplicate', { category: name });
                    return (
                      <Stack component="li" key={i} direction="row" useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center', columnGap: 0.5 }}>
                        <Box component="span" sx={{ color: income ? 'income' : 'spend', fontWeight: 600 }}>
                          {part(
                            <>
                              {kind} <MoneyText amount={draft.amount} flow={income ? 'in' : 'out'} />
                            </>,
                            `${kind} ${money}`,
                            i,
                            draft,
                          )}
                        </Box>
                        {sep}
                        {part(
                          <>
                            {category && <Dot color={category.color} />}
                            {name || t('quickAdd.noCategory')}
                          </>,
                          name || t('quickAdd.noCategory'),
                          i,
                          draft,
                        )}
                        {sep}
                        {part(wallet?.name ?? t('quickAdd.noWallet'), wallet?.name ?? t('quickAdd.noWallet'), i, draft)}
                        {sep}
                        {part(dayWord(draft.occurredAt, today, language, t), dayWord(draft.occurredAt, today, language, t), i, draft)}
                        {draft.hints?.map((hint) => (
                          <Typography key={hint.code} variant="caption" sx={{ flexBasis: '100%', color: 'warning.main' }}>
                            {hintText(hint)}
                          </Typography>
                        ))}
                      </Stack>
                    );
                  })}
                </Stack>
              </Stack>
            )}
            <Box role="status" aria-label={t('dashboard:composer.questionStatus')}>
              {isQuestion && <Chip label={t('quickAdd.question')} onClick={() => dispatch(assistantAsked(value))} variant="outlined" sx={{ mt: 0.5 }} />}
            </Box>
            <Typography role="status" aria-label={t('dashboard:composer.photoStatus')} sx={{ fontSize: 'inherit', color: 'text.secondary', '&:empty': { display: 'none' } }}>
              {receipt.status && t(`bot:upload.${receipt.status}`)}
            </Typography>
          </Box>
          <Stack direction="row" sx={{ alignItems: 'center', gap: 1, ml: 'auto', flexShrink: 0 }}>
            {value && (
              <Box component="span" sx={{ display: { xs: 'none', sm: 'inline-flex' }, alignItems: 'center', gap: 0.75, fontSize: '0.8125rem', color: 'ink3' }}>
                <Box
                  component="kbd"
                  sx={{ fontFamily: FONT_MONO, fontWeight: 500, fontSize: '0.75rem', border: 1, borderColor: 'rule2', borderBottomWidth: 2, borderRadius: '4px', px: 0.75, lineHeight: '18px' }}
                >
                  Enter
                </Box>
                {t('dashboard:composer.enterToSave')}
              </Box>
            )}
            {value && (
              <Button type="submit" variant="contained" size="small" loading={saving} sx={{ display: { sm: 'none' } }}>
                {t('quickAdd.save')}
              </Button>
            )}
            <Button type="button" size="small" onClick={() => void once(openFullForm)}>
              {t('quickAdd.fullForm')}
            </Button>
          </Stack>
        </Stack>
      </Box>

      {receipt.error && (
        <Alert severity="error" sx={{ mt: 1 }}>
          {errorMessage(receipt.error)}
        </Alert>
      )}

      {form && (
        <TransactionDialog
          title={t(form.mode === 'apply' ? 'dialog.draftTitle' : 'dialog.addTitle')}
          submitLabel={t(form.mode === 'apply' ? 'dialog.apply' : 'dialog.save')}
          initial={form.draft}
          onSubmit={onFormSubmit}
          onClose={() => setForm(null)}
        />
      )}
    </Box>
  );
}
