import { Activity, CircleAlert, FileText, Gauge, HeartPulse, Inbox, LayoutDashboard, ReceiptText, Settings, ShieldUser, Tags, Wallet, ListTree, Wrench } from '@/components/icons';
import type { ReactElement } from 'react';
import type { User } from '@/types/api';

// Line icons, one weight everywhere (no filled glyphs).
export const ICON = { size: 18, strokeWidth: 1.75, 'aria-hidden': true } as const;

export type NavItem = {
  to: string;
  labelKey: string; // key in i18n common.json
  shortKey?: string; // the shorter name a phone tab has room for
  icon: ReactElement;
  inBottomNav?: boolean; // one of the four phone tabs (docs/05 §5.4); the rest go under "Thêm" (More)
  month?: boolean; // the page works on the shared month, so the top bar shows the month switcher
  adminOnly?: boolean;
  drafts?: boolean; // carries the count of drafts waiting
};

// Every page in the side drawer, in order (docs/05 §5.2).
const NAV_ITEMS: NavItem[] = [
  { to: '/', labelKey: 'nav.dashboard', icon: <LayoutDashboard {...ICON} />, inBottomNav: true, month: true },
  { to: '/transactions', labelKey: 'nav.transactions', shortKey: 'nav.transactionsShort', icon: <ReceiptText {...ICON} />, inBottomNav: true },
  { to: '/bot', labelKey: 'nav.bot', shortKey: 'nav.botShort', icon: <Inbox {...ICON} />, inBottomNav: true, drafts: true },
  { to: '/budgets', labelKey: 'nav.budgets', icon: <Gauge {...ICON} />, inBottomNav: true, month: true },
  { to: '/wallets', labelKey: 'nav.wallets', icon: <Wallet {...ICON} /> },
  { to: '/categories', labelKey: 'nav.categories', icon: <Tags {...ICON} /> },
  { to: '/settings', labelKey: 'nav.settings', icon: <Settings {...ICON} /> },
  { to: '/admin/users', labelKey: 'nav.adminUsers', icon: <ShieldUser {...ICON} />, adminOnly: true },
  { to: '/admin/categories', labelKey: 'nav.adminCategories', icon: <ListTree {...ICON} />, adminOnly: true },
  { to: '/admin/traces', labelKey: 'nav.adminTraces', icon: <Activity {...ICON} />, adminOnly: true },
  { to: '/admin/errors', labelKey: 'nav.adminErrors', icon: <CircleAlert {...ICON} />, adminOnly: true },
  { to: '/admin/health', labelKey: 'nav.adminHealth', icon: <HeartPulse {...ICON} />, adminOnly: true },
  { to: '/admin/prompts', labelKey: 'nav.adminPrompts', icon: <FileText {...ICON} />, adminOnly: true },
  { to: '/admin/skills', labelKey: 'nav.adminSkills', icon: <Wrench {...ICON} />, adminOnly: true },
];

export function navItemsFor(user: User | null): NavItem[] {
  return NAV_ITEMS.filter((item) => !item.adminOnly || user?.role === 'admin');
}
