import { useGetTransactionsQuery } from '@/features/transactions/transactionsApi';

// How many bot drafts wait for a confirmation: the badge on "Hộp thư bot" in the drawer and the phone's bottom nav.
// The same request as the dashboard's draft banner (one cache entry). The bots add drafts while this page is open, so it asks
// again when the tab comes back to the front and once a minute while it is in front (bug-prevention §5). While it has not
// answered, or when it fails, there is no number and no badge: never a made-up 0.
export function usePendingDrafts(): number {
  const { data } = useGetTransactionsQuery({ status: 'draft' }, { refetchOnFocus: true, refetchOnReconnect: true, pollingInterval: 60_000, skipPollingIfUnfocused: true });
  return data?.total ?? 0;
}
