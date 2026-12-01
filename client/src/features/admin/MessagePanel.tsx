import { Alert, Box, Button, Chip, Link as MuiLink, Paper, Skeleton, Stack, Tab, Tabs, Typography } from '@mui/material';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { errorMessage } from '@/i18n/errors';
import { useGetTraceSessionQuery, type Span, type Trace } from './adminApi';
import JsonBox from './JsonBox';
import { Ms, StatusChip } from './traceParts';
import { useWhen } from './traceUtils';

const TABS = ['chat', 'request', 'actions', 'session'] as const;
export type TabName = (typeof TABS)[number];

type Fact = { id?: string; label: string; display: string };
const list = <T,>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);
const record = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

// The message panel of a trace (docs/05 §5.12.2): the turn as the user saw it (Chat), the request and response bodies, what the turn did (Actions) and the user's other turns of the
// same thread (Session). Read-only on purpose: it does not reuse the drawer's bubbles, whose confirm card has Đồng ý / Thôi buttons an admin must never be able to press.
// The open tab belongs to the caller (TraceDetail), so a click in Session that opens another trace keeps you on Session while the next trace loads.
export default function MessagePanel({ trace, tab, onTab }: { trace: Trace; tab: TabName; onTab: (tab: TabName) => void }) {
  const { t } = useTranslation('monitoring');
  const id = useId();
  return (
    <Paper component="section" variant="outlined" aria-label={t('traces.panel.label')} sx={{ p: 2 }}>
      <Tabs value={tab} onChange={(_event, next: TabName) => onTab(next)} aria-label={t('traces.panel.tabs.label')} variant="scrollable" scrollButtons={false}>
        {TABS.map((name) => (
          <Tab key={name} value={name} label={t(`traces.panel.tabs.${name}`)} id={`${id}-tab-${name}`} aria-controls={`${id}-panel-${name}`} />
        ))}
      </Tabs>
      <Box role="tabpanel" id={`${id}-panel-${tab}`} aria-labelledby={`${id}-tab-${tab}`} sx={{ pt: 2 }}>
        {tab === 'chat' && <ChatTab trace={trace} />}
        {tab === 'request' && <RequestTab trace={trace} />}
        {tab === 'actions' && <ActionsTab trace={trace} />}
        {tab === 'session' && <SessionTab trace={trace} />}
      </Box>
    </Paper>
  );
}

// What the user typed: a turn's text, a category suggestion's note, "Ảnh hoá đơn / Receipt photo" for a photo; null for a turn with no words (a confirm).
function questionOf(trace: Trace, photo: string): string | null {
  if (trace.kind === 'receipt') return photo;
  const request = record(trace.request);
  const text = trace.kind === 'categorize' ? request.note : request.text;
  return typeof text === 'string' && text.trim() ? text : null;
}

function ChatTab({ trace }: { trace: Trace }) {
  const { t } = useTranslation('monitoring');
  const question = questionOf(trace, t('traces.receiptPhoto'));
  const reply = record(trace.response);
  const answered = typeof reply.text === 'string';
  const facts = list<Fact>(reply.facts);
  const sources = list<string>(reply.sources);
  const followups = list<string>(reply.followups);
  const options = record(reply.card).kind === 'ask_back' ? list<{ n: number; label: string }>(record(reply.card).options) : [];
  const action = record(reply.action);
  const bubble = { p: 1.5, borderRadius: 2, overflowWrap: 'anywhere', whiteSpace: 'pre-line' } as const;
  return (
    <Stack spacing={1.5}>
      <Chip size="small" color="primary" variant="outlined" label={t('traces.panel.thisTurn')} sx={{ alignSelf: 'flex-start' }} />
      <Box>
        <Typography variant="caption" sx={{ color: 'text.secondary' }}>
          {t('traces.panel.asked')}
        </Typography>
        <Paper variant="outlined" sx={{ ...bubble, bgcolor: 'action.hover' }}>
          <Typography>{question ?? t('traces.panel.noQuestion')}</Typography>
        </Paper>
      </Box>
      <Box>
        <Typography variant="caption" sx={{ color: 'text.secondary' }}>
          {t('traces.panel.reply')}
        </Typography>
        <Paper variant="outlined" sx={bubble}>
          {answered ? <Typography>{reply.text as string}</Typography> : trace.kind === 'turn' ? <Typography>{t('traces.panel.noReply')}</Typography> : <JsonBox part={t('traces.panel.response')} node={t('traces.panel.node')} value={trace.response} />}
          {facts.length > 0 && (
            <Box component="ul" aria-label={t('traces.panel.facts')} sx={{ m: 0, mt: 1, pl: 2.5, fontSize: '0.8125rem' }}>
              {facts.map((fact, index) => (
                <li key={fact.id ?? index}>{`${fact.label}: ${fact.display}`}</li>
              ))}
            </Box>
          )}
          {sources.length > 0 && (
            <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 1 }}>
              {sources.join('; ')}
            </Typography>
          )}
          {options.length > 0 && (
            <Box component="ul" aria-label={t('traces.panel.askBackOptions')} sx={{ m: 0, mt: 1, pl: 2.5 }}>
              {options.map((option) => (
                <li key={option.n}>{`${option.n}. ${option.label}`}</li>
              ))}
            </Box>
          )}
          {typeof action.summary === 'string' && (
            <Box role="group" aria-label={t('traces.panel.card')} sx={{ mt: 1, p: 1, border: 1, borderColor: 'divider', borderRadius: 1 }}>
              {action.summary}
            </Box>
          )}
          {followups.length > 0 && (
            <Stack direction="row" useFlexGap spacing={1} sx={{ flexWrap: 'wrap', mt: 1 }} aria-label={t('traces.panel.followups')} role="group">
              {followups.map((text) => (
                <Chip key={text} size="small" variant="outlined" label={text} />
              ))}
            </Stack>
          )}
        </Paper>
      </Box>
    </Stack>
  );
}

function RequestTab({ trace }: { trace: Trace }) {
  const { t } = useTranslation('monitoring');
  const stub = trace.turnId === null && trace.spans.length === 0; // Express got no answer from the agent, or the agent refused the call before handling it
  const node = t('traces.panel.node');
  return (
    <>
      <JsonBox part={t('traces.panel.request')} node={node} value={trace.request} />
      {stub && (
        <Typography variant="body2" sx={{ color: 'error.main', mb: 1, overflowWrap: 'anywhere' }}>
          {t('traces.panel.stubResponse', { code: trace.status, reason: trace.reason ?? t('traces.none') })}
        </Typography>
      )}
      <JsonBox part={t('traces.panel.response')} node={node} value={trace.response} />
    </>
  );
}

function ActionsTab({ trace }: { trace: Trace }) {
  const { t } = useTranslation('monitoring');
  const [, setParams] = useSearchParams();
  const states = trace.action;
  const choices = trace.spans.filter((span) => span.retrieval?.kind === 'choice');
  const calls = trace.spans.flatMap((span) => span.toolCalls ?? []);
  const given = list<Fact>(record(trace.spans.find((span) => span.node === 'generate_answer')?.input).facts);
  const hasFindSkills = trace.spans.some((span) => span.node === 'find_skills' && span.retrieval);
  const open = (id: string) => setParams((old) => new URLSearchParams({ ...Object.fromEntries(old), id }));
  return (
    <Stack spacing={2}>
      <Box role="group" aria-label={t('traces.panel.actions.decision')}>
        <Typography variant="subtitle2" component="h4">
          {t('traces.panel.actions.decision')}
        </Typography>
        {choices.filter((span) => span.retrieval?.kind === 'choice' && span.retrieval.picked !== null).map((span, index) => {
          const retrieval = span.retrieval as Extract<NonNullable<Span['retrieval']>, { kind: 'choice' }>;
          return (
            <Box key={index}>
              <Typography>{t('traces.panel.actions.byModel', { pick: retrieval.picked })}</Typography>
              <JsonBox part={t('traces.routing.arguments')} node={span.node} value={retrieval.arguments} />
            </Box>
          );
        })}
        {!choices.some((span) => span.retrieval?.kind === 'choice' && span.retrieval.picked !== null) && (
          <Typography>
            {t('traces.panel.actions.byRules')}
            {trace.skillCode ? ` · ${t('traces.panel.actions.bySkill', { skill: trace.skillCode })}` : ''}
          </Typography>
        )}
        {hasFindSkills && (
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>
            {t('traces.panel.actions.routing')}
          </Typography>
        )}
      </Box>

      <Box>
        <Typography variant="subtitle2" component="h4">
          {t('traces.panel.actions.toolCalls')}
        </Typography>
        {calls.length === 0 ? (
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>
            {t('traces.panel.actions.noToolCalls')}
          </Typography>
        ) : (
          <Box component="ul" aria-label={t('traces.panel.actions.toolCalls')} sx={{ m: 0, p: 0, listStyle: 'none' }}>
            {calls.map((call, index) => (
              <Box component="li" key={index} sx={{ mb: 1 }}>
                <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
                  <Typography sx={{ fontFamily: 'ui-monospace, monospace', overflowWrap: 'anywhere' }}>{call.tool}</Typography>
                  <Chip size="small" variant="outlined" color={call.ok ? 'success' : 'error'} label={call.ok ? t('traces.tools.ok') : `${t('traces.tools.failed')}: ${call.error ?? ''}`} />
                  <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                    <Ms ms={call.ms} />
                    {call.resultSummary ? ` · ${call.resultSummary}` : ''}
                  </Typography>
                </Stack>
                <JsonBox part={t('traces.tools.args')} node={call.tool} value={call.args} />
              </Box>
            ))}
          </Box>
        )}
      </Box>

      <Box>
        <Typography variant="subtitle2" component="h4">
          {t('traces.panel.actions.results')}
        </Typography>
        {given.length === 0 ? (
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>
            {t('traces.panel.actions.noResults')}
          </Typography>
        ) : (
          <Box component="ul" aria-label={t('traces.panel.actions.results')} sx={{ m: 0, pl: 2.5 }}>
            {given.map((fact, index) => (
              <li key={fact.id ?? index} style={{ overflowWrap: 'anywhere' }}>{`${fact.label}: ${fact.display}`}</li>
            ))}
          </Box>
        )}
      </Box>

      <Box>
        {states ? (
          <Box role="group" aria-label={t('traces.panel.actions.action')}>
            <Typography variant="subtitle2" component="h4">
              {t('traces.panel.actions.action')}
            </Typography>
            <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
              <Typography sx={{ fontFamily: 'ui-monospace, monospace' }}>{states.kind}</Typography>
              <Chip size="small" variant="outlined" label={t(`traces.panel.actions.states.${states.state}`)} />
            </Stack>
            {states.summary && <Typography sx={{ overflowWrap: 'anywhere' }}>{states.summary}</Typography>}
            {states.result !== null && typeof states.result === 'string' && (
              <Typography variant="body2" sx={{ color: 'text.secondary', overflowWrap: 'anywhere' }}>
                {states.result}
              </Typography>
            )}
            {states.linkedTraceId && (
              <Button size="small" onClick={() => open(states.linkedTraceId as string)} sx={{ mt: 0.5, px: 0.5 }}>
                {t(trace.trigger === 'confirm' ? 'traces.panel.actions.proposalTrace' : 'traces.panel.actions.confirmTrace')}
              </Button>
            )}
          </Box>
        ) : (
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>
            {t('traces.panel.actions.noAction')}
          </Typography>
        )}
      </Box>
    </Stack>
  );
}

// "Xem trace" for the other turns of the thread: that user's, in this channel and thread only (the API never returns anyone else's), oldest first, this one marked.
function SessionTab({ trace }: { trace: Trace }) {
  const { t } = useTranslation('monitoring');
  const when = useWhen();
  const [, setParams] = useSearchParams();
  const { data, isError, isFetching, refetch } = useGetTraceSessionQuery(trace.id);
  if (isError) {
    return (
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
    );
  }
  if (!data) return <Skeleton variant="rounded" height={96} aria-label={t('traces.panel.session.title')} />;
  const open = (id: string) => setParams((old) => new URLSearchParams({ ...Object.fromEntries(old), id }));
  const label = (turn: (typeof data.items)[number]) => turn.question?.trim() || (turn.trigger === 'confirm' ? t('traces.panel.session.confirm') : t('traces.noQuestion'));
  return (
    <>
      <Typography variant="subtitle2" component="h4">
        {t('traces.panel.session.title')} · {t('traces.panel.session.caption', { count: data.items.length })}
      </Typography>
      {data.items.length === 0 ? (
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          {t('traces.panel.session.empty')}
        </Typography>
      ) : (
        <Box component="ul" aria-label={t('traces.panel.session.title')} sx={{ m: 0, p: 0, listStyle: 'none' }}>
          {data.items.map((turn) => {
            const current = turn.id === trace.id;
            return (
              <Box component="li" key={turn.id} sx={{ py: 0.75, borderBottom: 1, borderColor: 'divider', ...(current && { bgcolor: 'action.selected', px: 1, borderRadius: 1 }) }}>
                <MuiLink component="button" type="button" underline="hover" aria-current={current ? 'true' : undefined} onClick={() => open(turn.id)} sx={{ textAlign: 'start', overflowWrap: 'anywhere', fontWeight: current ? 700 : 400 }}>
                  {label(turn)}
                </MuiLink>
                <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap', color: 'text.secondary' }}>
                  <Typography variant="caption">{when(turn.createdAt)}</Typography>
                  <StatusChip status={turn.status} degradedCount={0} />
                  <Typography variant="caption">
                    <Ms ms={turn.ms} />
                  </Typography>
                  {current && <Typography variant="caption" sx={{ fontWeight: 700 }}>{t('traces.panel.session.current')}</Typography>}
                </Stack>
              </Box>
            );
          })}
        </Box>
      )}
    </>
  );
}

