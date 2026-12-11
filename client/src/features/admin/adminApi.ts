import { api } from '@/app/api';
import { isApiError, type User } from '@/types/api';

// Response shapes of /api/admin/* (docs/04 §4.4 Admin). They are used only by the admin pages, so they
// live here instead of types/api.ts.

export type CategoryType = 'expense' | 'income';

export type UserFilters = { q?: string; role?: User['role']; status?: User['status'] };

export type AdminUserList = { items: User[]; total: number };

// A default category (userId null). Register copies every template to the new user.
export type CategoryTemplate = {
  id: string;
  type: CategoryType;
  names: { vi: string; en: string };
  keywords: string[];
  icon: string;
  color: string;
  isFallback: boolean;
};

export type TemplateInput = Pick<CategoryTemplate, 'names' | 'keywords' | 'icon' | 'color'>;

export type AdminStats = {
  users: number;
  activeUsers7d: number;
  chatLinks: { telegram: number; zalo: number; whatsapp: number };
  transactionsBySource: { web: number; telegram: number; zalo: number; whatsapp: number; receipt: number };
};

// POST /admin/cron/daily ("Chạy ngay", docs/04 §4.4): counts only, never a name or a text.
export type CronCounts = { users: number; sent: number; pending: number; stored: number; skipped: number; failed: number };

// GET and PATCH /admin/assistant (docs/04 §4.4): the runtime switch for the assistant's model, and ASSISTANT_ENABLED beside it. With `envEnabled` false the model
// stays off whatever the switch says. It is the only switch (docs/02 §2.15.1).
export type AssistantSwitch = { assistantEnabled: boolean; envEnabled: boolean };

// ---- traces (docs/04 §4.4 "Admin monitoring", docs/02 §2.13.1): one row per agent request, admins only ----

export type TraceKind = 'turn' | 'receipt' | 'categorize';

// The filters of GET /admin/traces, all optional. The page keeps them in the URL query string, with the names the API uses.
export const TRACE_FILTER_KEYS = ['from', 'to', 'channel', 'email', 'kind', 'route', 'skill', 'status', 'reason', 'node', 'q'] as const;
export type TraceFilterKey = (typeof TRACE_FILTER_KEYS)[number];
export type TraceFilters = Partial<Record<TraceFilterKey, string>>;

export type Degraded = { node: string; reason: string };

// The header of a trace (docs/02 §2.13.1). A stub trace (Express got no answer from the agent) has no turnId, route, skill, retrieval, model or tokens.
export type TraceHeader = {
  id: string;
  turnId: string | null;
  requestId: string | null;
  kind: TraceKind;
  trigger: string | null; // null for a receipt and a category suggestion, like channel, threadKey and language
  userId: string;
  userEmail: string | null;
  channel: string | null;
  threadKey: string | null;
  language: string | null; // the request's `language` (the app's)
  lang: string | null; // the reply language the turn used (T88, docs/02 §2.14.1); null on a receipt, a category suggestion, a stub and a trace from before the field
  route: 'rules' | 'model' | null;
  skillCode: string | null;
  retrieval: 'direct' | 'choose' | 'none' | null;
  model: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
  costUsd?: number; // the dollars of the model calls, the sum of the spans' own (T109); absent on a stub, when a call was billed but failed (refusal, not_json) and on a trace from before the field
  ms: number;
  status: string; // 'ok' or the error code the request ended with
  reason: string | null;
  degraded: Degraded[];
  configVersions: Record<string, number>; // { 'prompt:generate_answer.vi': 3, 'skill:so_du_vi': 0 }: 0 = from code
  actionId: string | null;
  createdAt: string;
};

// A row of the list: the header, the question (null for a receipt photo) and how many parts failed while the request still answered (the chip `partial`).
export type TraceRow = TraceHeader & { question: string | null; degradedCount: number };
export type TraceStorage = { usedMb: number; maxMb: number; oldestAt: string | null };
export type TraceList = { items: TraceRow[]; total: number; page: number; storage: TraceStorage };

export type ToolCall = { tool: string; args: Record<string, unknown>; ok: boolean; ms: number; resultSummary: string; ids?: string[]; error?: string };

// One question to the model, as it was sent (docs/02 §2.13.1 "Spans"): a node can ask more than once (a follow-up rewrite, the four asks of a receipt read).
export type ModelCall = {
  schema: string;
  messages: { role: string; content: unknown }[];
  raw?: string; // what the model answered, even when it was not the asked JSON
  promptTokens?: number;
  completionTokens?: number;
  ms: number;
  error?: string; // "ModelFailed: timeout"
};

// What a node recorded about what it looked at (docs/02 §2.13.2): the scores of every skill, the memories it matched, or the options a model was offered.
export type SkillScore = {
  code: string;
  label: string;
  cosine: number | null;
  cosineRank: number | null;
  words: string[]; // the triggers and phrases that matched
  decisive: boolean;
  wordRank: number | null;
  score: number;
  rank: number;
  selected: boolean;
  why: string | null; // for a skill that was not chosen
};
export type Retrieval =
  | { kind: 'skills'; skills: SkillScore[]; decision: { retrieval: 'direct' | 'choose' | 'none'; reason: string; followed: string; embedMs: number; rankMs: number } }
  | { kind: 'memory'; memories: { text: string; cosine: number }[] }
  | { kind: 'choice'; node: string; options: { id: string; label: string; cosine: number | null }[]; picked: string | null; arguments: Record<string, unknown> };

export type Span = {
  node: string;
  startMs: number;
  ms: number;
  status: 'ok' | 'degraded' | 'error';
  error?: string;
  input: Record<string, unknown>;
  output: Record<string, unknown>;
  prompt?: ModelCall[];
  tokens?: { prompt: number; completion: number }; // summed over this node's model calls (T109); absent when it made none or one was billed but failed
  costUsd?: number; // what those calls cost at the Health page's price; absent when it made none or one was billed but failed
  retrieval?: Retrieval;
  toolCalls?: ToolCall[];
  truncated?: boolean;
};

// The confirm card a turn made or answered (the Actions tab): its state, and the trace of the other turn of the pair.
export type TraceAction = {
  id: string;
  kind: string;
  state: 'proposed' | 'confirmed' | 'cancelled' | 'expired';
  summary: string | null;
  result: unknown;
  linkedTraceId: string | null; // the confirm turn's trace for a proposal, the proposal's trace for a confirm turn
};

export type Trace = TraceHeader & { request: unknown; response: unknown; spans: Span[]; bytes: number; action?: TraceAction | null };
export type SessionTurn = { id: string; createdAt: string; question: string | null; status: string; ms: number; trigger: string | null };

// ---- errors and health (docs/04 §4.4 "Admin monitoring", docs/02 §2.13.3) ----

// One group of /admin/errors: a failed one has `status` + `reason`, a degraded one `node` + `reason` (a request that answered while a part failed).
export type ErrorGroup = { status?: string; node?: string; reason: string | null; count: number; firstSeen: string; lastSeen: string; channels: string[] };
export type ErrorsResult = {
  from: string;
  to: string;
  summary: { errors: number; errorRate: number; top: { status: string; reason: string | null; count: number } | null };
  failed: ErrorGroup[];
  degraded: ErrorGroup[];
};

export type HealthState = 'ok' | 'down' | 'unknown';
export type HealthPartKey = 'express' | 'mongo' | 'agent' | 'agentLocal' | 'embedder';
// A box of the 24-hour strip: some checks failed = partial, all failed = down, no check = none.
export type BoxState = 'ok' | 'partial' | 'down' | 'none';
export type HealthResult = {
  now: Record<HealthPartKey, { state: HealthState; lastGoodAt: string | null }> & { agentLocal: { state: HealthState; lastGoodAt: string | null; checkedAt: string | null } };
  history: Record<HealthPartKey, { at: string; state: BoxState }[]>;
  uptime: Record<HealthPartKey, { h24: number | null; d7: number | null }>;
  banner: { kind: 'agent_down' | 'no_data'; since: string | null } | null;
  healed: string[]; // the times the tunnel was healed in the last 24 hours, oldest first
  haiku?: { state: 'ok' | 'not_configured' | 'failing'; error?: string | null; month: string; usd: number; inputTokens: number; outputTokens: number }; // the Haiku line and this month's spend (docs/02 §2.15.2); an older server sends none
};

// ---- prompts, skills and tools with versions (docs/04 §4.4, docs/02 §2.13.4) ----

export type ConfigKind = 'prompt' | 'skill' | 'tool';
// One key of a list. `activeVersion` is computed (0 = from code, when no saved version is active). A skill adds what the page shows read-only (its mode, labels and tool names), a tool its
// description, parameters, sideEffect and the skills that use it; both have `enabled` (the saved switch).
export type ConfigItem = {
  key: string;
  activeVersion: number;
  versions: number;
  updatedAt: string;
  enabled?: boolean | null;
  mode?: string | null;
  labelVi?: string | null;
  labelEn?: string | null;
  tools?: string[];
  description?: string | null;
  parameters?: Record<string, unknown> | null;
  sideEffect?: string | null;
  skills?: string[];
};
export type SkillBody = {
  enabled: boolean;
  description: string;
  examples: string[];
  triggers: string[];
  pairs: { entity: 'category' | 'wallet'; phrases: string[] }[];
  followups: { vi: string; en: string }[];
  templates: Record<'vi' | 'en', { answer: string; sources: string; empty?: string }>;
  maxSteps: number;
};
export type ToolBody = { enabled: boolean; timeoutMs: number };
export type ConfigBody = string | SkillBody | ToolBody;
// A version of a key: version 0 is the file ("from code"), the others are saved. `active` is false for version 0 always.
export type ConfigVersion = { version: number; body: ConfigBody; active: boolean; note: string | null; authorId: string | null; authorName: string | null; createdAt: string };
export type ConfigVersions = { activeVersion: number; items: ConfigVersion[] };

export const adminApi = api.injectEndpoints({
  endpoints: (builder) => ({
    getAdminUsers: builder.query<AdminUserList, UserFilters & { page: number; limit: number }>({
      query: (params) => ({ url: '/admin/users', params }),
      providesTags: ['AdminUser'],
    }),
    updateAdminUser: builder.mutation<User, { id: string; changes: Partial<Pick<User, 'role' | 'status'>> }>({
      query: ({ id, changes }) => ({ url: `/admin/users/${id}`, method: 'PATCH', body: changes }),
      invalidatesTags: ['AdminUser'],
    }),
    getAdminStats: builder.query<AdminStats, void>({
      query: () => '/admin/stats',
      providesTags: ['AdminUser'], // refetched with the user list
    }),
    runDailyCron: builder.mutation<CronCounts, void>({
      query: () => ({ url: '/admin/cron/daily', method: 'POST' }),
    }),
    getAssistantSwitch: builder.query<AssistantSwitch, void>({
      query: () => '/admin/assistant',
    }),
    setAssistantSwitch: builder.mutation<AssistantSwitch, { assistantEnabled: boolean }>({
      query: (body) => ({ url: '/admin/assistant', method: 'PATCH', body }),
      async onQueryStarted(_arg, { dispatch, queryFulfilled }) {
        try {
          const { data } = await queryFulfilled;
          dispatch(adminApi.util.updateQueryData('getAssistantSwitch', undefined, () => data));
        } catch {
          // the caller shows the failure
        }
      },
    }),
    getTemplates: builder.query<CategoryTemplate[], CategoryType>({
      query: (type) => ({ url: '/admin/categories', params: { type } }),
      providesTags: ['AdminCategory'],
    }),
    createTemplate: builder.mutation<CategoryTemplate, TemplateInput & { type: CategoryType }>({
      query: (body) => ({ url: '/admin/categories', method: 'POST', body }),
      invalidatesTags: ['AdminCategory'],
    }),
    updateTemplate: builder.mutation<CategoryTemplate, { id: string; changes: TemplateInput }>({
      query: ({ id, changes }) => ({ url: `/admin/categories/${id}`, method: 'PATCH', body: changes }),
      invalidatesTags: ['AdminCategory'],
    }),
    deleteTemplate: builder.mutation<void, string>({
      query: (id) => ({ url: `/admin/categories/${id}`, method: 'DELETE' }),
      invalidatesTags: ['AdminCategory'],
    }),
    // A trace never changes after it is written, so nothing invalidates these: a new one shows when the list is opened or Retry is pressed.
    getTraces: builder.query<TraceList, TraceFilters & { page: number }>({
      query: (params) => ({ url: '/admin/traces', params }),
      providesTags: [{ type: 'Trace', id: 'LIST' }],
    }),
    getTrace: builder.query<Trace, string>({
      query: (id) => `/admin/traces/${id}`,
      providesTags: (_result, _error, id) => [{ type: 'Trace', id }],
    }),
    // Errors and health are read from traces and checks that only the agent and `monitor` write: nothing here invalidates them. Opening the health page runs the live check (refetch on mount).
    getErrors: builder.query<ErrorsResult, { from?: string; to?: string }>({
      query: (params) => ({ url: '/admin/errors', params }),
      providesTags: ['AdminError'],
    }),
    getHealth: builder.query<HealthResult, void>({
      query: () => '/admin/health',
      providesTags: ['AdminHealth'],
    }),
    // The agent writes these (a save, a roll back), so only a successful mutation invalidates them, and opening a page asks again.
    getConfigList: builder.query<{ items: ConfigItem[] }, ConfigKind>({
      query: (kind) => `/admin/config/${kind}`,
      providesTags: ['AgentConfig'],
    }),
    getConfigVersions: builder.query<ConfigVersions, { kind: ConfigKind; key: string }>({
      query: ({ kind, key }) => `/admin/config/${kind}/${encodeURIComponent(key)}/versions`,
      providesTags: (_result, _error, { kind, key }) => [{ type: 'ConfigVersion', id: `${kind}:${key}` }],
    }),
    saveConfig: builder.mutation<Omit<ConfigVersion, 'authorName'>, { kind: ConfigKind; key: string; body: unknown; note?: string }>({
      query: ({ kind, key, ...body }) => ({ url: `/admin/config/${kind}/${encodeURIComponent(key)}`, method: 'POST', body }),
      invalidatesTags: (_result, error, { kind, key }) => (error ? [] : [{ type: 'ConfigVersion', id: `${kind}:${key}` }, 'AgentConfig']),
    }),
    activateConfig: builder.mutation<{ activeVersion: number }, { kind: ConfigKind; key: string; version: number }>({
      query: ({ kind, key, version }) => ({ url: `/admin/config/${kind}/${encodeURIComponent(key)}/activate`, method: 'POST', body: { version } }),
      invalidatesTags: (_result, error, { kind, key }) => (error ? [] : [{ type: 'ConfigVersion', id: `${kind}:${key}` }, 'AgentConfig']),
    }),
    getTraceSession: builder.query<{ items: SessionTurn[] }, string>({
      query: (id) => `/admin/traces/${id}/session`,
      providesTags: (_result, _error, id) => [{ type: 'Trace', id: `SESSION-${id}` }],
    }),
  }),
});

export const {
  useGetAdminUsersQuery,
  useUpdateAdminUserMutation,
  useGetAdminStatsQuery,
  useRunDailyCronMutation,
  useGetAssistantSwitchQuery,
  useSetAssistantSwitchMutation,
  useGetTemplatesQuery,
  useCreateTemplateMutation,
  useUpdateTemplateMutation,
  useDeleteTemplateMutation,
  useGetTracesQuery,
  useGetTraceQuery,
  useGetTraceSessionQuery,
  useGetErrorsQuery,
  useGetHealthQuery,
  useGetConfigListQuery,
  useGetConfigVersionsQuery,
  useSaveConfigMutation,
  useActivateConfigMutation,
} = adminApi;

// The API error code of a failed mutation (shown with errorMessage), e.g. "LAST_ADMIN".
export function errorCodeOf(error: unknown): string {
  const { status, data } = (error ?? {}) as { status?: unknown; data?: unknown };
  if (status === 'FETCH_ERROR') return 'NETWORK_ERROR';
  return isApiError(data) ? data.error.code : 'GENERIC';
}
