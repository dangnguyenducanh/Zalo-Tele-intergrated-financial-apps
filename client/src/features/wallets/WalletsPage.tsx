import { Alert, Box, Button, ButtonBase, CircularProgress, Stack, Typography } from '@mui/material';
import Plus from 'lucide-react/icons/plus';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppDispatch, useAppSelector } from '@/app/hooks';
import { showSnackbar } from '@/app/uiSlice';
import { getAccessToken, setSession } from '@/auth/session';
import { useAuth } from '@/auth/useAuth';
import ConfirmDialog from '@/components/ConfirmDialog';
import { ChevronDown } from '@/components/icons';
import MoneyText from '@/components/MoneyText';
import { apiErrorMessage } from '@/features/categories/helpers';
import { fitFontSize } from '@/features/transactions/helpers';
import { formatMoney } from '@/i18n/format';
import { displaySx } from '@/theme/theme';
import type { Language } from '@/types/api';
import WalletDialog from './WalletDialog';
import { useDeleteWalletMutation, useGetWalletsQuery, useUpdateWalletMutation, type Wallet } from './walletsApi';

// "17.820.000 ₫" with the ₫ as a small raised sign, where the language puts it (after in vi, before in en).
function BigMoney({ amount, language }: { amount: number; language: Language }) {
  const text = formatMoney(amount, language);
  const parts = new Intl.NumberFormat(language === 'vi' ? 'vi-VN' : 'en-US', { style: 'currency', currency: 'VND', maximumFractionDigits: 0 }).formatToParts(amount);
  return (
    <Box sx={{ containerType: 'inline-size', mt: 0.75 }}>
      <Typography
        component="p"
        sx={{
          ...displaySx,
          fontWeight: 500,
          lineHeight: 1,
          letterSpacing: '-0.045em',
          whiteSpace: 'nowrap',
          fontVariantNumeric: 'tabular-nums',
          fontSize: { xs: fitFontSize(text, 56, 0.62), md: fitFontSize(text, 64, 0.62) },
          color: amount < 0 ? 'spend' : 'ink',
        }}
      >
        {parts.map((part, i) =>
          part.type === 'currency' ? (
            <Box key={i} component="span" sx={{ fontSize: '0.5em', letterSpacing: 0, verticalAlign: '0.62em', mx: '0.12em', color: amount < 0 ? 'spend' : 'text.secondary' }}>
              {part.value}
            </Box>
          ) : part.type === 'literal' ? null : (
            part.value
          ),
        )}
      </Typography>
    </Box>
  );
}

// /wallets, "Ví" (docs/05 §5.7, Highlighter ledger): the total of the active wallets, one ruled row per wallet with the balance
// the server computed (a row opens the edit dialog, which also archives and deletes), and archived wallets folded away.
// Delete is refused by the server with WALLET_IN_USE while transactions use the wallet.
export default function WalletsPage() {
  const { t } = useTranslation('wallets');
  const dispatch = useAppDispatch();
  const language = useAppSelector((s) => s.ui.language);
  const { data: wallets = [], isLoading, isError, refetch } = useGetWalletsQuery({ includeArchived: true });
  const [updateWallet] = useUpdateWalletMutation();
  const [deleteWallet] = useDeleteWalletMutation();
  const [editing, setEditing] = useState<Wallet | 'new' | null>(null); // which dialog is open
  const [deleting, setDeleting] = useState<Wallet | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const { user } = useAuth();

  const active = wallets.filter((wallet) => !wallet.archived);
  const archived = wallets.filter((wallet) => wallet.archived);
  const total = active.reduce((sum, wallet) => sum + wallet.balance, 0);
  const debt = active.filter((wallet) => wallet.type === 'credit' && wallet.balance < 0).reduce((sum, wallet) => sum - wallet.balance, 0);

  // Runs a mutation; a failure (e.g. WALLET_IN_USE) is explained in the snackbar in the user's language.
  async function run(action: () => Promise<unknown>, success?: string) {
    try {
      await action();
      if (success) dispatch(showSnackbar({ message: success, severity: 'success' }));
    } catch (error) {
      dispatch(showSnackbar({ message: apiErrorMessage(error), severity: 'error' }));
    }
  }

  // The server clears the default wallet when it is archived or deleted; the signed-in user is updated to match,
  // so the Add form and Settings stop offering it without a reload.
  function forgetIfDefault(walletId: string) {
    const accessToken = getAccessToken();
    if (user && accessToken && user.defaultWalletId === walletId) setSession({ accessToken, user: { ...user, defaultWalletId: null } });
  }

  async function toggleArchive(wallet: Wallet) {
    await updateWallet({ id: wallet.id, archived: !wallet.archived }).unwrap();
    if (!wallet.archived) forgetIfDefault(wallet.id);
  }

  async function remove(wallet: Wallet) {
    await deleteWallet(wallet.id).unwrap();
    forgetIfDefault(wallet.id);
  }

  const row = (wallet: Wallet) => (
    <li key={wallet.id}>
      <ButtonBase
        onClick={() => setEditing(wallet)}
        sx={{ width: '100%', display: 'block', textAlign: 'left', font: 'inherit', color: 'text.primary', py: 2, borderBottom: 1, borderColor: 'rule', '&:hover': { bgcolor: 'panel2' } }}
      >
        <Box component="span" sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 1.5, flexWrap: 'wrap' }}>
          <Box component="span" sx={{ fontWeight: 600, fontSize: 16.5, overflowWrap: 'anywhere', minWidth: 0 }}>
            {wallet.name}
            {user?.defaultWalletId === wallet.id && (
              <Box component="span" sx={{ font: '600 11.5px/18px inherit', border: 1, borderColor: 'rule2', borderRadius: '3px', px: 0.625, ml: 0.75, color: 'text.secondary', verticalAlign: 2 }}>
                {t('default')}
              </Box>
            )}
          </Box>
          <Box component="span" sx={{ fontSize: 18, ml: 'auto' }}>
            <MoneyText amount={wallet.balance} flow={wallet.balance < 0 ? 'out' : undefined} />
          </Box>
        </Box>
        <Box component="span" sx={{ display: 'block', fontSize: 13.5, color: 'text.secondary', mt: 0.375 }}>
          {[t(`types.${wallet.type}`), wallet.type === 'credit' && wallet.balance < 0 && t('debt')].filter(Boolean).join(' · ')}
        </Box>
      </ButtonBase>
    </li>
  );

  return (
    <Box sx={{ maxWidth: 760 }}>
      <title>{`${t('title')} · ${t('common:appName')}`}</title>
      <Stack direction="row" sx={{ alignItems: 'flex-start', justifyContent: 'space-between', gap: 1.5 }}>
        <Typography component="h1" sx={{ ...displaySx, fontSize: { xs: 36, md: 40 }, lineHeight: 1.05, letterSpacing: '-0.035em' }}>
          {t('title')}
        </Typography>
        <Button variant="outlined" size="small" startIcon={<Plus size={18} strokeWidth={1.75} aria-hidden />} onClick={() => setEditing('new')} sx={{ mt: 0.5 }}>
          {t('add')}
        </Button>
      </Stack>

      {isLoading && <CircularProgress aria-label={t('common:loading')} sx={{ display: 'block', mx: 'auto', my: 4 }} />}
      {isError && (
        <Alert severity="error" sx={{ mt: 3 }} action={<Button onClick={() => void refetch()}>{t('retry')}</Button>}>
          {t('loadError')}
        </Alert>
      )}
      {!isLoading && !isError && wallets.length === 0 && (
        <Typography sx={{ mt: 3, color: 'text.secondary' }}>{t('empty')}</Typography>
      )}

      {active.length > 0 && (
        <>
          <Typography sx={{ mt: 2.25, fontSize: 15, fontWeight: 500, color: 'text.secondary' }}>{t('totalIn', { count: active.length })}</Typography>
          <BigMoney amount={total} language={language} />
          {debt > 0 && <Typography sx={{ mt: 1, fontSize: 14.5, color: 'text.secondary' }}>{t('debtNote', { amount: formatMoney(debt, language) })}</Typography>}
          <Box component="ul" aria-label={t('title')} sx={{ listStyle: 'none', p: 0, m: 0, mt: 3.25, borderTop: '1.5px solid', borderColor: 'ink' }}>
            {active.map(row)}
          </Box>
        </>
      )}

      {archived.length > 0 && (
        <>
          <Button
            aria-expanded={showArchived}
            aria-controls="archived-wallets"
            startIcon={<ChevronDown size={16} strokeWidth={1.75} aria-hidden style={{ transform: showArchived ? 'rotate(180deg)' : undefined }} />}
            onClick={() => setShowArchived((open) => !open)}
            sx={{ mt: 1.75, pl: 0 }}
          >
            {t('archivedToggle', { count: archived.length })}
          </Button>
          {showArchived && (
            <Box component="ul" id="archived-wallets" aria-label={t('archived')} sx={{ listStyle: 'none', p: 0, m: 0, opacity: 0.8 }}>
              {archived.map(row)}
            </Box>
          )}
        </>
      )}

      {editing && (
        <WalletDialog
          wallet={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onToggleArchive={
            editing === 'new'
              ? undefined
              : () => {
                  setEditing(null);
                  void run(() => toggleArchive(editing));
                }
          }
          onDelete={
            editing === 'new'
              ? undefined
              : () => {
                  setEditing(null);
                  setDeleting(editing);
                }
          }
        />
      )}
      <ConfirmDialog
        open={deleting !== null}
        title={t('deleteConfirm.title')}
        message={t('deleteConfirm.message', { name: deleting?.name ?? '' })}
        confirmLabel={t('deleteConfirm.confirm')}
        destructive
        onConfirm={() => {
          const wallet = deleting;
          setDeleting(null);
          if (wallet) void run(() => remove(wallet), t('deleted'));
        }}
        onCancel={() => setDeleting(null)}
      />
    </Box>
  );
}
