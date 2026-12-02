import { api } from '@/app/api';
import type { AssistantModel } from '@/types/api';
import type { ParseResult } from '@/features/transactions/transactionsApi';

// Response shapes of /api/assistant (docs/04 §4.4 Assistant, server/src/routes/assistant.js). The browser only ever talks to
// Express; the agent service behind it is never called from here (docs/05 §5.10).

export type Fact = { id: string; label: string; display: string };

// What a turn carries besides its text. The ask-back (docs/02 §2.11.3) and the budget tip (§2.11.2 A3: a category with no budget and a limit to propose) are
// drawn here; other kinds are ignored.
export type Card = { kind: string; options?: { n: number; label: string }[]; categoryId?: string; limit?: number };

// A change the model proposed, waiting for Đồng ý or Thôi (C3, docs/02 §2.11.4; the server checked it against the user's own words before sending it). `summary`
// is the card text in the user's language. `state` comes with a reloaded thread and after an answer: `pending` is the only one with buttons.
export type ActionKind = 'set_budget' | 'copy_budgets' | 'delete_transaction';
export type Action = { id: string; kind: ActionKind; args: Record<string, string | number | null>; summary: string; state: 'pending' | 'done' | 'cancelled' | 'expired' };
export type ActionResult = { id: string; kind: ActionKind; status: 'done' | 'cancelled'; text: string };

// rules and agent come from the agent service, fallback is the template after the guard refused the wording, capped is the daily limit,
// off means no agent service is configured (the help text), capture is Express's own answer to "phở 45k" (the quick-add preview).
export type AssistantRoute = 'rules' | 'agent' | 'fallback' | 'capped' | 'off' | 'capture';

export type ChatInput = { message: string; month?: string; requestId: string };
export type ChatAnswer = {
  route: AssistantRoute;
  text?: string; // absent for a capture
  lang?: 'vi' | 'en' | null; // the language the answer is in (T88): the question's, not the app's
  model?: 'qwen' | 'haiku' | null; // the model that worded it (T89); null for a template
  facts?: Fact[];
  sources?: string[];
  followups?: string[];
  card?: Card;
  action?: Action;
  capture?: ParseResult;
  remainingToday: number;
};

// One question and its answer, from GET /assistant/thread or added here once a chat call answered.
export type ThreadTurn = {
  id: string;
  question: string | null;
  text?: string;
  lang?: 'vi' | 'en' | null; // the language the answer is in: the sources line is written in it
  model?: 'qwen' | 'haiku' | null; // the model that worded it, for the badge; null for a template, absent from an older server
  route: AssistantRoute;
  facts: Fact[];
  sources: string[];
  followups: string[];
  card?: Card;
  action?: Action;
  capture?: ParseResult; // only a turn answered in this visit: a capture leaves no row for the thread to return
  createdAt: string;
};
// `on` (T64): false when a question asked now would not reach the local model (the user's or the global gate is closed, or vLLM is down); an older server sends none.
export type Thread = { turns: ThreadTurn[]; ai: { on?: boolean; remainingToday: number } };

const turnOf = (input: ChatInput, data: ChatAnswer): ThreadTurn => ({
  id: input.requestId, // the server's id is not known yet; the next load of the thread replaces it
  question: input.message,
  text: data.text,
  lang: data.lang,
  model: data.model,
  route: data.route,
  facts: data.facts ?? [],
  sources: data.sources ?? [],
  followups: data.followups ?? [],
  card: data.card,
  action: data.action,
  capture: data.capture,
  createdAt: new Date().toISOString(),
});

// GET /assistant/models (docs/05 §5.10.12): the user's choice and whether Haiku 5.5 can be used now. `off`: the admin switch or the month's limit; `not_configured`: no key, or the agent does not answer.
export type ModelsState = { assistantModel: AssistantModel; haiku: 'ok' | 'off' | 'not_configured' };

export const assistantApi = api.injectEndpoints({
  endpoints: (builder) => ({
    getModels: builder.query<ModelsState, void>({
      query: () => '/assistant/models',
      providesTags: ['AssistantModels'],
    }),
    getThread: builder.query<Thread, void>({
      query: () => '/assistant/thread',
      providesTags: ['AssistantThread'],
    }),
    // The agent keeps its own row for every answered question, so a reload shows it; until then the answer is put into the cached thread.
    chat: builder.mutation<ChatAnswer, ChatInput>({
      query: (body) => ({ url: '/assistant/chat', method: 'POST', body }),
      async onQueryStarted(input, { dispatch, queryFulfilled }) {
        try {
          const { data } = await queryFulfilled;
          const turn = turnOf(input, data);
          const patch = dispatch(
            assistantApi.util.updateQueryData('getThread', undefined, (thread) => {
              thread.turns.push(turn);
              thread.ai.remainingToday = data.remainingToday;
            }),
          );
          // No cached thread (its own request failed): start one, so the answer is still on screen.
          if (patch.patches.length === 0) dispatch(assistantApi.util.upsertQueryData('getThread', undefined, { turns: [turn], ai: { remainingToday: data.remainingToday } }));
        } catch {
          // the caller shows the failure
        }
      },
    }),
    // Đồng ý and Thôi on a confirm card (docs/05 §5.10.6). A confirmed card changes budgets, statistics, transactions, drafts and wallets (a deleted transaction
    // changes a balance) and the thread, which then holds the card's new state and the agent's reply; a Thôi changes only the thread. Only on success: a 404 (not
    // this user's, or over), a 409 (answered already) or a failure changes nothing, so the card shows it and nothing is refetched (a callback, because a plain list of
    // tags is also invalidated by an error answer).
    confirmAction: builder.mutation<ActionResult, string>({
      query: (id) => ({ url: `/assistant/actions/${id}/confirm`, method: 'POST' }),
      invalidatesTags: (result) => (result ? ['Budget', 'Stats', 'Transaction', 'Draft', 'Wallet', 'AssistantThread'] : []),
    }),
    cancelAction: builder.mutation<ActionResult, string>({
      query: (id) => ({ url: `/assistant/actions/${id}/cancel`, method: 'POST' }),
      invalidatesTags: (result) => (result ? ['AssistantThread'] : []),
    }),
    // "Xoá" hides the thread. It gives no question back: the server counts every question of the day (docs/02 §2.11.6).
    clearThread: builder.mutation<void, void>({
      query: () => ({ url: '/assistant/thread', method: 'DELETE' }),
      async onQueryStarted(_arg, { dispatch, queryFulfilled }) {
        try {
          await queryFulfilled;
          dispatch(
            assistantApi.util.updateQueryData('getThread', undefined, (thread) => {
              thread.turns = [];
            }),
          );
        } catch {
          // the caller shows the failure
        }
      },
    }),
  }),
});

export const { useGetThreadQuery, useGetModelsQuery, useChatMutation, useClearThreadMutation, useConfirmActionMutation, useCancelActionMutation } = assistantApi;
