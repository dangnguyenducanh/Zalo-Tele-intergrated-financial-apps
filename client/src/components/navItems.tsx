import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { matchPath } from 'react-router';
import { useGetTransactionsQuery } from '@/features/transactions/transactionsApi';
import { Activity, BookOpen, ChartLine, CircleAlert, FileText, HeartPulse, ListTree, ShieldUser, SlidersHorizontal, Sun, Wallet, Wrench } from '@/components/icons';

// Line icons, one weight everywhere.
export const ICON = { size: 18, strokeWidth: 1.75, 'aria-hidden': true } as const;

export type NavItem = {
  to: string;
  labelKey: string; // key in i18n common.json
  icon: ReactElement;
  drafts?: boolean; // shows the count of drafts waiting (Hôm nay)
};

// The four places of the app: the desktop rail and the phone tabs (docs/05 §5.4).
export const MAIN_NAV: NavItem[] = [
  { to: '/', labelKey: 'nav.today', icon: <Sun {...ICON} />, drafts: true },
  { to: '/transactions', labelKey: 'nav.transactions', icon: <BookOpen {...ICON} /> },
  { to: '/month', labelKey: 'nav.month', icon: <ChartLine {...ICON} /> },
  { to: '/wallets', labelKey: 'nav.wallets', icon: <Wallet {...ICON} /> },
];

export const SETTINGS_NAV: NavItem = { to: '/settings', labelKey: 'nav.settings', icon: <SlidersHorizontal {...ICON} /> };

// Only for user.role === 'admin': under "Quản trị" in the rail, in the account sheet on phones.
export const ADMIN_NAV: NavItem[] = [
  { to: '/admin/users', labelKey: 'nav.adminUsers', icon: <ShieldUser {...ICON} /> },
  { to: '/admin/categories', labelKey: 'nav.adminCategories', icon: <ListTree {...ICON} /> },
  { to: '/admin/traces', labelKey: 'nav.adminTraces', icon: <Activity {...ICON} /> },
  { to: '/admin/errors', labelKey: 'nav.adminErrors', icon: <CircleAlert {...ICON} /> },
  { to: '/admin/health', labelKey: 'nav.adminHealth', icon: <HeartPulse {...ICON} /> },
  { to: '/admin/prompts', labelKey: 'nav.adminPrompts', icon: <FileText {...ICON} /> },
  { to: '/admin/skills', labelKey: 'nav.adminSkills', icon: <Wrench {...ICON} /> },
];

// Drafts the bots made that wait for the user. The same query as the Today page, so one request serves both.
// The bots add drafts while the web app is open, so it also refreshes when the tab comes back and every minute.
export function useDraftCount(): number {
  const { data } = useGetTransactionsQuery({ status: 'draft' }, { refetchOnFocus: true, pollingInterval: 60_000, skipPollingIfUnfocused: true });
  return data?.total ?? 0;
}

// NavLink's own rule for aria-current, so the highlighter and aria-current always agree.
export const isCurrent = (to: string, pathname: string) => matchPath({ path: to, end: to === '/' }, pathname) !== null;

// "Hôm nay" or "Hôm nay, 3 bản nháp chờ": the name starts with the visible text (WCAG 2.5.3).
export function useNavLabel() {
  const { t } = useTranslation();
  return (item: NavItem, drafts: number) => {
    const label = t(item.labelKey);
    return { label, name: item.drafts && drafts > 0 ? t('nav.todayDrafts', { label, count: drafts }) : undefined };
  };
}
