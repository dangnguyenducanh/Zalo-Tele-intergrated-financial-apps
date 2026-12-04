import { Alert, Box, Button, IconButton, InputAdornment, Menu, MenuItem, Stack, Table, TableBody, TableCell, TableHead, TableRow, TextField } from '@mui/material';
import MoreHorizontal from 'lucide-react/icons/ellipsis';
import RefreshCw from 'lucide-react/icons/refresh-cw';
import Search from 'lucide-react/icons/search';
import { useId, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppDispatch } from '@/app/hooks';
import { showSnackbar } from '@/app/uiSlice';
import { useAuth } from '@/auth/useAuth';
import ConfirmDialog from '@/components/ConfirmDialog';
import { ChevronLeft, ChevronRight } from '@/components/icons';
import { errorMessage } from '@/i18n/errors';
import { needsYouSx, squareButtonSx } from '@/theme/theme';
import type { User } from '@/types/api';
import { errorCodeOf, useGetAdminStatsQuery, useGetAdminUsersQuery, useRunDailyCronMutation, useUpdateAdminUserMutation, type UserFilters } from './adminApi';
import { Figures, PageHeader, Tag } from './ledger';
import ModelSwitch from './ModelSwitch';
import { tableWrapperSx } from './tableSx';
import { visuallyHidden } from './traceUtils';

const PAGE_SIZE = 20;

// The four things an admin can do to an account, and the PATCH /admin/users/:id body for each.
type Action = 'lock' | 'unlock' | 'makeAdmin' | 'removeAdmin';
const CHANGES: Record<Action, Partial<Pick<User, 'role' | 'status'>>> = {
  lock: { status: 'locked' },
  unlock: { status: 'active' },
  makeAdmin: { role: 'admin' },
  removeAdmin: { role: 'user' },
};
const DESTRUCTIVE: Action[] = ['lock', 'removeAdmin'];

// /admin/users (docs/05 §5.7): system figures, search and filters, role/status chips, and lock/unlock on the row and
// promote/demote in its "⋯" menu, each behind a confirm dialog.
export default function AdminUsersPage() {
  const { t, i18n } = useTranslation('admin');
  const dispatch = useAppDispatch();
  const { user: me } = useAuth();
  const captionId = useId();
  const [filters, setFilters] = useState<UserFilters>({});
  const [page, setPage] = useState(1);
  const [pending, setPending] = useState<{ user: User; action: Action } | null>(null);
  const [menu, setMenu] = useState<{ anchor: HTMLElement; user: User } | null>(null);
  const { data: lastData, isError, isFetching, refetch } = useGetAdminUsersQuery({ ...filters, page, limit: PAGE_SIZE });
  const data = isError ? undefined : lastData; // after a failed load, lastData is an older answer: don't show it
  const [updateUser] = useUpdateAdminUserMutation();
  const pageCount = Math.ceil((data?.total ?? 0) / PAGE_SIZE);
  // An action can shrink the filtered list (e.g. locking the last user on page 2 of "active"):
  // go back to the last page that still exists instead of showing "no users".
  const lastPage = Math.max(pageCount, 1);
  if (data && page > lastPage) setPage(lastPage);
  const n = (value: number) => value.toLocaleString(i18n.language);

  // Filters apply when the form is submitted (Enter or the Lọc button), not on every keystroke.
  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const value = (name: string) => String(form.get(name) ?? '').trim() || undefined; // "" = no filter
    const next: UserFilters = { q: value('q'), role: value('role') as UserFilters['role'], status: value('status') as UserFilters['status'] };
    // The same search again: RTK Query sees the same arguments and would not ask again, so ask explicitly (BUG-015).
    if (page === 1 && JSON.stringify(next) === JSON.stringify(filters)) void refetch();
    setFilters(next);
    setPage(1);
  }

  async function runPending() {
    if (!pending) return;
    const { user, action } = pending;
    setPending(null);
    try {
      await updateUser({ id: user.id, changes: CHANGES[action] }).unwrap();
      dispatch(showSnackbar({ message: t(`users.done.${action}`, { name: user.name }), severity: 'success' }));
    } catch (error) {
      dispatch(showSnackbar({ message: errorMessage(errorCodeOf(error)), severity: 'error' }));
    }
  }

  // A select with its name in front ("Vai trò: Tất cả"); the name is also the select's accessible name.
  const select = (name: 'role' | 'status', options: [string, string][]) => (
    <TextField
      name={name}
      select
      size="small"
      defaultValue=""
      slotProps={{
        select: { native: true },
        htmlInput: { 'aria-label': t(`users.${name}`) },
        input: {
          startAdornment: (
            <InputAdornment position="start" sx={{ mr: 0.5, '&, & p': { color: 'text.primary' } }}>
              {`${t(`users.${name}`)}:`}
            </InputAdornment>
          ),
        },
      }}
      sx={{ '& select': { fontWeight: 600 } }}
    >
      <option value="">{t('users.all')}</option>
      {options.map(([value, label]) => (
        <option key={value} value={value}>
          {label}
        </option>
      ))}
    </TextField>
  );

  return (
    <>
      <title>{`${t('users.title')} · ${t('common:appName')}`}</title>
      <PageHeader title={t('users.title')}>
        <ModelSwitch />
        <RunDailyCron />
      </PageHeader>
      <StatsStrip />

      <Box component="search" sx={{ mt: 3.25, mb: 2.25 }}>
        <Stack component="form" onSubmit={search} direction="row" useFlexGap sx={{ flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>
          <TextField
            name="q"
            type="search"
            size="small"
            placeholder={t('users.search')}
            sx={{ width: { xs: '100%', sm: 300 } }}
            slotProps={{
              htmlInput: { 'aria-label': t('users.search'), maxLength: 100, autoCapitalize: 'none', autoCorrect: 'off', spellCheck: false },
              input: {
                startAdornment: (
                  <InputAdornment position="start">
                    <Search size={16} aria-hidden />
                  </InputAdornment>
                ),
              },
            }}
          />
          {select('role', [
            ['user', t('users.roles.user')],
            ['admin', t('users.roles.admin')],
          ])}
          {select('status', [
            ['active', t('users.statuses.active')],
            ['locked', t('users.statuses.locked')],
          ])}
          <Button type="submit" variant="outlined">
            {t('users.apply')}
          </Button>
        </Stack>
      </Box>

      {isError ? (
        <Alert
          severity="error"
          action={
            <Button color="inherit" size="small" loading={isFetching} onClick={() => void refetch()}>
              {t('retry')}
            </Button>
          }
        >
          {errorMessage('GENERIC')}
        </Alert>
      ) : (
        <Box role="region" aria-labelledby={captionId} tabIndex={0} sx={tableWrapperSx}>
          <Table sx={{ tableLayout: { sm: 'fixed' } }}>
            {/* The pager line under the table says the count; the caption names the region for a screen reader. */}
            <caption id={captionId} style={visuallyHidden}>
              {data ? t('users.caption', { count: data.total }) : t('common:loading')}
            </caption>
            <colgroup>
              <col style={{ width: '42%' }} />
              <col style={{ width: '16%' }} />
              <col style={{ width: '17%' }} />
              <col style={{ width: '25%' }} />
            </colgroup>
            <TableHead>
              <TableRow>
                <TableCell>{t('users.user')}</TableCell>
                <TableCell>{t('users.role')}</TableCell>
                <TableCell>{t('users.status')}</TableCell>
                <TableCell>
                  <Box component="span" sx={visuallyHidden}>
                    {t('users.actions')}
                  </Box>
                </TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {data?.items.length === 0 && (
                <TableRow>
                  <TableCell colSpan={4}>{t('users.empty')}</TableCell>
                </TableRow>
              )}
              {data?.items.map((user) => {
                const own = user.id === me?.id;
                const lockOrUnlock = allowed(user, 'lock') ? 'lock' : 'unlock';
                return (
                  <TableRow key={user.id}>
                    <TableCell component="th" scope="row" sx={own ? { ...needsYouSx, '&&': { pl: 1.75 } } : undefined}>
                      <Box component="span" sx={{ display: 'block', fontWeight: 600, overflowWrap: 'anywhere' }}>
                        {user.name}
                        {own && (
                          <>
                            {' '}
                            <Box component="span" sx={{ fontWeight: 400, color: 'ink3' }}>
                              {`(${t('users.you')})`}
                            </Box>
                          </>
                        )}
                      </Box>
                      <Box component="span" sx={{ display: 'block', fontSize: '0.84375rem', color: 'ink3', overflowWrap: 'anywhere' }}>
                        {user.email}
                      </Box>
                    </TableCell>
                    <TableCell data-label={t('users.role')}>
                      <Tag tone={user.role === 'admin' ? 'adm' : 'plain'} label={t(`users.roles.${user.role}`)} />
                    </TableCell>
                    <TableCell data-label={t('users.status')}>
                      <Tag tone={user.status === 'locked' ? 'bad' : 'ok'} label={t(`users.statuses.${user.status}`)} />
                    </TableCell>
                    <TableCell>
                      <Stack direction="row" spacing={1} sx={{ justifyContent: { sm: 'flex-end' }, alignItems: 'center' }}>
                        <Button size="small" variant="outlined" aria-label={`${t(`users.${lockOrUnlock}`)} ${user.name}`} onClick={() => setPending({ user, action: lockOrUnlock })}>
                          {t(`users.${lockOrUnlock}`)}
                        </Button>
                        <IconButton
                          size="small"
                          aria-label={t('users.more', { name: user.name })}
                          aria-haspopup="menu"
                          aria-expanded={menu?.user.id === user.id ? 'true' : undefined}
                          onClick={(event) => setMenu({ anchor: event.currentTarget, user })}
                        >
                          <MoreHorizontal size={18} aria-hidden />
                        </IconButton>
                      </Stack>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </Box>
      )}
      {data && data.total > 0 && (
        <Stack direction="row" sx={{ mt: 1.75, alignItems: 'center', justifyContent: 'space-between', gap: 1, color: 'text.secondary', fontSize: '0.875rem' }}>
          <span>{t('users.range', { count: data.total, total: n(data.total), from: n((page - 1) * PAGE_SIZE + 1), to: n(Math.min(page * PAGE_SIZE, data.total)) })}</span>
          {pageCount > 1 && (
            <Stack component="nav" aria-label={t('users.pagination.label')} direction="row" spacing={1}>
              <IconButton aria-label={t('users.pagination.previous')} disabled={page <= 1} onClick={() => setPage(page - 1)} sx={squareButtonSx}>
                <ChevronLeft size={18} aria-hidden />
              </IconButton>
              <IconButton aria-label={t('users.pagination.next')} disabled={page >= pageCount} onClick={() => setPage(page + 1)} sx={squareButtonSx}>
                <ChevronRight size={18} aria-hidden />
              </IconButton>
            </Stack>
          )}
        </Stack>
      )}

      <Menu anchorEl={menu?.anchor} open={menu !== null} onClose={() => setMenu(null)} anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }} transformOrigin={{ vertical: 'top', horizontal: 'right' }}>
        {menu &&
          (['makeAdmin', 'removeAdmin'] as const)
            .filter((action) => allowed(menu.user, action))
            .map((action) => (
              <MenuItem
                key={action}
                sx={DESTRUCTIVE.includes(action) ? { color: 'error.main' } : undefined}
                onClick={() => {
                  setPending({ user: menu.user, action });
                  setMenu(null);
                }}
              >
                {t(`users.${action}`)}
              </MenuItem>
            ))}
      </Menu>

      <ConfirmDialog
        open={pending !== null}
        title={pending ? t(`users.confirm.${pending.action}.title`) : ''}
        message={pending ? t(`users.confirm.${pending.action}.message`, { name: pending.user.name, email: pending.user.email }) : ''}
        confirmLabel={pending ? t(`users.${pending.action}`) : undefined}
        destructive={pending ? DESTRUCTIVE.includes(pending.action) : false}
        onConfirm={() => void runPending()}
        onCancel={() => setPending(null)}
      />
    </>
  );
}

// "Chạy nhắc nhở hằng ngày" (docs/05 §5.10.5): runs the daily cron now, for the demo. The button waits while the run lasts, and a second run
// the same day sends nothing again (the server writes a `notices` row before each send). The snackbar shows the counts.
function RunDailyCron() {
  const { t } = useTranslation('admin');
  const dispatch = useAppDispatch();
  const [run, { isLoading }] = useRunDailyCronMutation();
  const helpId = useId();

  async function runNow() {
    try {
      const { users, ...counts } = await run().unwrap();
      dispatch(showSnackbar({ message: t('users.cron.done', { count: users, ...counts }), severity: counts.failed > 0 ? 'warning' : 'success' }));
    } catch (error) {
      dispatch(showSnackbar({ message: errorMessage(errorCodeOf(error)), severity: 'error' }));
    }
  }

  return (
    <>
      <Button variant="outlined" loading={isLoading} loadingPosition="start" startIcon={<RefreshCw size={16} aria-hidden />} aria-describedby={helpId} title={t('users.cron.help')} onClick={() => void runNow()}>
        {t('users.cron.run')}
      </Button>
      <Box component="span" id={helpId} sx={visuallyHidden}>
        {t('users.cron.help')}
      </Box>
    </>
  );
}

// Only the actions that change something are offered (no "Lock" on a locked account).
function allowed(user: User, action: Action): boolean {
  const change = CHANGES[action];
  return (change.role ?? user.role) !== user.role || (change.status ?? user.status) !== user.status;
}

// Counts for the whole system (GET /admin/stats), as the figures strip. No one's transactions, only how many there are.
function StatsStrip() {
  const { t, i18n } = useTranslation('admin');
  const { data } = useGetAdminStatsQuery();
  if (!data) return null;
  const n = (value: number) => value.toLocaleString(i18n.language);
  const sum = (counts: Record<string, number>) => n(Object.values(counts).reduce((total, count) => total + count, 0));
  return (
    <Figures
      items={[
        { label: t('stats.users'), value: n(data.users) },
        { label: t('stats.activeUsers7d'), value: n(data.activeUsers7d) },
        { label: t('stats.chatLinks'), value: sum(data.chatLinks), detail: t('stats.chatLinksDetail', mapValues(data.chatLinks, n)) },
        { label: t('stats.transactions'), value: sum(data.transactionsBySource), detail: t('stats.transactionsDetail', mapValues(data.transactionsBySource, n)) },
      ]}
    />
  );
}

const mapValues = <T extends Record<string, number>>(counts: T, format: (value: number) => string) =>
  Object.fromEntries(Object.entries(counts).map(([key, value]) => [key, format(value)]));
