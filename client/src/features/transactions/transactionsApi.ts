import { api } from '@/app/api';

// Response shapes of /api/transactions (docs/04 §4.4, server/src/models/Transaction.js).
export type TransactionType = 'expense' | 'income';
export type TransactionStatus = 'draft' | 'confirmed';

export type Transaction = {
  id: string;
  type: TransactionType;
  amount: number; // whole VND, always positive; the type says which way the money went
  walletId: string;
  categoryId: string;
  occurredAt: string; // ISO date-time
  note: string;
  status: TransactionStatus; // bots and receipts create drafts; the web saves straight away as confirmed
  source: 'web' | 'telegram' | 'zalo' | 'whatsapp' | 'receipt';
};

export type TransactionInput = Pick<Transaction, 'type' | 'amount' | 'walletId' | 'categoryId' | 'occurredAt' | 'note'>;

// POST /transactions/parse: one draft per line that has an amount. The ids are null when the user has no
// wallet, or no fallback category of that type.
// hints: what to double-check before saving (docs/02 §2.11.2, A6), absent when there is nothing: an amount `times` the
// category's usual (median) one, or a repeat of the same amount and category in the last 10 minutes.
export type DraftHint = { code: 'big'; times: number; median: number } | { code: 'duplicate' };
export type ParsedDraft = Omit<TransactionInput, 'walletId' | 'categoryId'> & { walletId: string | null; categoryId: string | null; hints?: DraftHint[] };
// noAmountLines: line numbers (1 = first) that have no amount; truncated: the text has more than 10 lines.
// question: the server read the text as a question, not money (docs/02 §2.11.1); the drafts are then empty and nothing may be saved.
export type ParseResult = { drafts: ParsedDraft[]; noAmountLines: number[]; truncated: boolean; question?: true };

// GET /transactions query string; every filter is optional (docs/04 §4.4).
export type TransactionQuery = {
  from?: string; // YYYY-MM-DD, Vietnamese calendar day, included
  to?: string;
  type?: string;
  walletId?: string;
  categoryId?: string;
  status?: string;
  source?: string;
  q?: string;
  page?: number;
  limit?: number; // 20 by default, at most 100
};

export type Paginated<T> = { items: T[]; page: number; limit: number; total: number };

// A transaction changes wallet balances, statistics and budget usage, so every write refreshes them too.
const CHANGED = ['Transaction', 'Wallet', 'Stats', 'Budget'] as const;

export const transactionsApi = api.injectEndpoints({
  endpoints: (builder) => ({
    getTransactions: builder.query<Paginated<Transaction>, TransactionQuery>({
      query: (params) => ({ url: '/transactions', params }),
      providesTags: ['Transaction'],
    }),
    // Read-only preview for the quick-add box: a query (cached per text), even though it is a POST.
    // The result holds wallet/category ids found by alias and keyword, so a change to either re-parses.
    parseTransactions: builder.query<ParseResult, string>({
      query: (text) => ({ url: '/transactions/parse', method: 'POST', body: { text } }),
      providesTags: ['Wallet', 'Category'],
    }),
    createTransaction: builder.mutation<Transaction, TransactionInput>({
      query: (body) => ({ url: '/transactions', method: 'POST', body }),
      invalidatesTags: [...CHANGED],
    }),
    updateTransaction: builder.mutation<Transaction, { id: string } & Partial<TransactionInput>>({
      query: ({ id, ...body }) => ({ url: `/transactions/${id}`, method: 'PATCH', body }),
      invalidatesTags: [...CHANGED],
    }),
    deleteTransaction: builder.mutation<void, string>({
      query: (id) => ({ url: `/transactions/${id}`, method: 'DELETE' }),
      invalidatesTags: [...CHANGED],
    }),
    restoreTransaction: builder.mutation<Transaction, string>({
      query: (id) => ({ url: `/transactions/${id}/restore`, method: 'POST' }),
      invalidatesTags: [...CHANGED],
    }),
  }),
});

export const {
  useGetTransactionsQuery,
  useParseTransactionsQuery,
  useLazyParseTransactionsQuery,
  useCreateTransactionMutation,
  useUpdateTransactionMutation,
  useDeleteTransactionMutation,
  useRestoreTransactionMutation,
} = transactionsApi;
