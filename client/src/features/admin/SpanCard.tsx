import { Accordion, AccordionDetails, AccordionSummary, Box, Chip, Stack, Tab, Tabs, Typography } from '@mui/material';
import { useId, useState, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown } from '@/components/icons';
import type { ModelCall, Span, ToolCall } from './adminApi';
import JsonBox from './JsonBox';
import { Ms } from './traceParts';

const TABS = ['input', 'output', 'prompt', 'retrieval', 'tools'] as const;
type TabName = (typeof TABS)[number];

const filled = (value: Record<string, unknown> | undefined) => value !== undefined && Object.keys(value).length > 0;

// The tabs a span has, in the order of docs/02 §2.13.3: a tab shows only when the span has that part (absent, not disabled).
function tabsOf(span: Span): TabName[] {
  const has: Record<TabName, boolean> = {
    input: filled(span.input),
    output: filled(span.output),
    prompt: (span.prompt?.length ?? 0) > 0,
    retrieval: span.retrieval !== undefined,
    tools: (span.toolCalls?.length ?? 0) > 0,
  };
  return TABS.filter((tab) => has[tab]);
}

type Props = {
  span: Span;
  expanded: boolean;
  onToggle: () => void;
  cardRef?: Ref<HTMLDivElement>;
  renderRetrieval?: (span: Span) => React.ReactNode; // the Routing view of find_skills (RoutingView); a JSON box when none is given
};

// One collapsible card per node (docs/05 §5.12.2): its ms and status in the header, the tabs Input · Output · Prompt · Retrieval · Tools inside.
export default function SpanCard({ span, expanded, onToggle, cardRef, renderRetrieval }: Props) {
  const { t } = useTranslation('monitoring');
  const tabs = tabsOf(span);
  const [chosen, setChosen] = useState<TabName | null>(null);
  const current = chosen && tabs.includes(chosen) ? chosen : tabs[0];
  const id = useId();
  const status = t(`traces.detail.spanStatus.${span.status}`);

  return (
    <Accordion ref={cardRef} expanded={expanded} onChange={onToggle} disableGutters variant="outlined" slotProps={{ transition: { unmountOnExit: true } }} sx={{ '&:before': { display: 'none' } }}>
      <AccordionSummary expandIcon={<ChevronDown size={18} aria-hidden />} aria-controls={`${id}-panel`} id={`${id}-header`}>
        <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center', flexWrap: 'wrap', width: '100%', pr: 1 }}>
          <Typography sx={{ fontWeight: 600, fontFamily: 'ui-monospace, monospace', overflowWrap: 'anywhere' }}>{span.node}</Typography>
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>
            <Ms ms={span.ms} />
          </Typography>
          <Chip size="small" variant={span.status === 'ok' ? 'outlined' : 'filled'} color={span.status === 'ok' ? 'success' : span.status === 'degraded' ? 'warning' : 'error'} label={status} />
        </Stack>
      </AccordionSummary>
      <AccordionDetails id={`${id}-panel`} aria-labelledby={`${id}-header`}>
        {span.error && (
          <Typography variant="body2" sx={{ color: 'error.main', mb: 1, overflowWrap: 'anywhere' }}>
            {span.error}
          </Typography>
        )}
        {tabs.length === 0 || !current ? (
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>
            {t('traces.detail.emptyTab')}
          </Typography>
        ) : (
          <>
            <Tabs value={current} onChange={(_event, next: TabName) => setChosen(next)} aria-label={t('traces.tabs.label', { node: span.node })} variant="scrollable" scrollButtons={false}>
              {tabs.map((tab) => (
                <Tab key={tab} value={tab} label={t(`traces.tabs.${tab}`)} id={`${id}-tab-${tab}`} aria-controls={`${id}-tabpanel-${tab}`} />
              ))}
            </Tabs>
            <Box role="tabpanel" id={`${id}-tabpanel-${current}`} aria-labelledby={`${id}-tab-${current}`} sx={{ pt: 1.5 }}>
              {current === 'input' && <JsonBox part={t('traces.tabs.input')} node={span.node} value={span.input} />}
              {current === 'output' && <JsonBox part={t('traces.tabs.output')} node={span.node} value={span.output} />}
              {current === 'prompt' && <PromptTab node={span.node} calls={span.prompt ?? []} />}
              {current === 'retrieval' && (renderRetrieval ? renderRetrieval(span) : <JsonBox part={t('traces.tabs.retrieval')} node={span.node} value={span.retrieval} />)}
              {current === 'tools' && <ToolsTab calls={span.toolCalls ?? []} />}
            </Box>
          </>
        )}
      </AccordionDetails>
    </Accordion>
  );
}

// The system and user messages as they were sent, the raw answer, the tokens and ms of each question to the model. A photo is only its placeholder.
function PromptTab({ node, calls }: { node: string; calls: ModelCall[] }) {
  const { t } = useTranslation('monitoring');
  return (
    <>
      {calls.map((call, index) => (
        <Box key={index} sx={{ mb: 2 }}>
          <Typography variant="subtitle2" component="h4">
            {t('traces.prompt.call', { n: index + 1, schema: call.schema })}
          </Typography>
          <Typography variant="body2" sx={{ color: call.error ? 'error.main' : 'text.secondary', mb: 1 }}>
            {call.error
              ? t('traces.prompt.failed', { reason: call.error })
              : t('traces.prompt.tokens', { prompt: call.promptTokens ?? 0, completion: call.completionTokens ?? 0 })}{' '}
            · <Ms ms={call.ms} />
          </Typography>
          {call.messages.map((message, at) => (
            <JsonBox key={at} part={t(`traces.prompt.${message.role === 'system' ? 'system' : 'user'}`)} node={node} value={message.content} />
          ))}
          {call.raw !== undefined && <JsonBox part={t('traces.prompt.raw')} node={node} value={call.raw} />}
        </Box>
      ))}
    </>
  );
}

// The tool calls: name, arguments, done or failed with its error, ms and the result summary ("3 transactions").
function ToolsTab({ calls }: { calls: ToolCall[] }) {
  const { t } = useTranslation('monitoring');
  return (
    <>
      {calls.map((call, index) => (
        <Box key={index} sx={{ mb: 2 }}>
          <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center', flexWrap: 'wrap', mb: 0.5 }}>
            <Typography component="h4" variant="subtitle2" sx={{ fontFamily: 'ui-monospace, monospace', overflowWrap: 'anywhere' }}>
              {call.tool}
            </Typography>
            <Chip size="small" variant="outlined" color={call.ok ? 'success' : 'error'} label={call.ok ? t('traces.tools.ok') : `${t('traces.tools.failed')}: ${call.error ?? ''}`} />
            <Typography variant="body2" sx={{ color: 'text.secondary' }}>
              <Ms ms={call.ms} />
              {call.resultSummary ? ` · ${call.resultSummary}` : ''}
            </Typography>
          </Stack>
          <JsonBox part={t('traces.tools.args')} node={call.tool} value={call.args} />
        </Box>
      ))}
    </>
  );
}
