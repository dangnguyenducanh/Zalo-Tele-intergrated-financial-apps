import { Alert, Box, Button, Chip, Skeleton, Stack, Typography } from '@mui/material';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { errorMessage } from '@/i18n/errors';
import { FONT_MONO } from '@/theme/theme';
import { useGetTraceQuery, type Trace } from './adminApi';
import MessagePanel, { type TabName } from './MessagePanel';
import RoutingView from './RoutingView';
import SpanCard from './SpanCard';
import TraceTimeline from './TraceTimeline';
import { Ms, StatusChip } from './traceParts';
import { questionOf, usd, useWhen } from './traceUtils';

// The detail of one trace (docs/05 §5.12.2): the question as its title, the facts in a ruled grid, the waterfall of its steps, one collapsible card per span, the message panel
// and the config it used.
export default function TraceDetail({ id }: { id: string }) {
  const { t } = useTranslation('monitoring');
  const [tab, setTab] = useState<TabName>('chat');
  const { currentData: data, error, isFetching, refetch } = useGetTraceQuery(id); // currentData: this id's answer only, never the previous trace while the next one loads or fails
  if (error && !data) {
    const missing = 'status' in error && error.status === 404;
    return missing ? (
      <Alert severity="info">{t('traces.notFound')}</Alert>
    ) : (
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
  if (!data) return <Skeleton variant="rounded" height={240} aria-label={t('traces.detail.title')} />;
  return <Detail key={data.id} trace={data} tab={tab} onTab={setTab} />; // a new trace starts with its cards closed
}

function Detail({ trace, tab, onTab }: { trace: Trace; tab: TabName; onTab: (tab: TabName) => void }) {
  const { t } = useTranslation('monitoring');
  const [open, setOpen] = useState<Set<number>>(new Set());
  const cards = useRef(new Map<number, HTMLDivElement>());

  function toggle(index: number) {
    setOpen((old) => {
      const next = new Set(old);
      if (!next.delete(index)) next.add(index);
      return next;
    });
  }
  // A block of the timeline opens its card and brings it into view (after the card has opened).
  function pick(index: number) {
    setOpen((old) => new Set(old).add(index));
    setTimeout(() => cards.current.get(index)?.scrollIntoView?.({ block: 'nearest' }), 0);
  }

  const sub = { mt: 3.5, mb: 1 } as const;
  return (
    <Box component="section" aria-label={t('traces.detail.title')}>
      <Header trace={trace} />
      {trace.spans.length === 0 ? (
        <Alert severity="info" sx={{ mt: 3 }}>
          {t('traces.detail.noSpans')}
        </Alert>
      ) : (
        <>
          <Typography variant="h6" component="h3" sx={sub}>
            {t('traces.detail.timeline')}
          </Typography>
          <TraceTimeline spans={trace.spans} open={open} onPick={pick} />
          <Typography variant="h6" component="h3" sx={sub}>
            {t('traces.detail.spans')}
          </Typography>
          <Box sx={{ borderTop: 1, borderColor: 'rule' }}>
            {trace.spans.map((span, index) => (
              <SpanCard
                key={index}
                span={span}
                expanded={open.has(index)}
                onToggle={() => toggle(index)}
                renderRetrieval={(one) => (one.retrieval ? <RoutingView retrieval={one.retrieval} node={one.node} /> : null)}
                cardRef={(element) => {
                  if (element) cards.current.set(index, element);
                  else cards.current.delete(index);
                }}
              />
            ))}
          </Box>
        </>
      )}
      <Box sx={{ mt: 3.5 }}>
        <MessagePanel trace={trace} tab={tab} onTab={onTab} />
      </Box>
      <ConfigUsed versions={trace.configVersions} />
    </Box>
  );
}

// Time, user, channel, language, reply language (`lang`, T88), kind, route, skill, model, latency, tokens and their cost (T109), status and reason. A stub trace shows its error code and reason here and has no spans.
function Header({ trace }: { trace: Trace }) {
  const { t, i18n } = useTranslation('monitoring');
  const when = useWhen();
  const none = t('traces.none');
  const mono = (text: string) => (
    <Box component="span" sx={{ fontFamily: FONT_MONO, fontWeight: 500 }}>
      {text}
    </Box>
  );
  const rows: [string, React.ReactNode][] = [
    [t('traces.detail.user'), trace.userEmail ?? none],
    [t('traces.detail.channel'), trace.channel ? t(`traces.channels.${trace.channel}`, { defaultValue: trace.channel }) : none],
    [t('traces.detail.skill'), trace.skillCode ? mono(trace.skillCode) : none],
    [t('traces.detail.status'), <StatusChip key="status" status={trace.status} degradedCount={trace.degraded.length} />],
    [t('traces.detail.model'), trace.model ?? none],
    [t('traces.detail.latency'), <Ms key="ms" ms={trace.ms} />],
    [t('traces.detail.tokens'), trace.promptTokens === null ? none : mono(`${t('traces.tokens', { prompt: trace.promptTokens.toLocaleString(i18n.language), completion: (trace.completionTokens ?? 0).toLocaleString(i18n.language) })}${trace.costUsd === undefined ? '' : ` · ${usd(trace.costUsd, i18n.language)}`}`)],
    [t('traces.detail.time'), when(trace.createdAt)],
    [t('traces.detail.language'), trace.language ?? none],
    [t('traces.detail.lang'), trace.lang ?? none],
    [t('traces.detail.kind'), t(`traces.kinds.${trace.kind}`)],
    [t('traces.detail.route'), trace.route ? t(`traces.routes.${trace.route}`) : none],
    [t('traces.detail.reason'), trace.reason ?? none],
    [t('traces.detail.turnId'), trace.turnId ? mono(trace.turnId) : none],
    [t('traces.detail.requestId'), trace.requestId ? mono(trace.requestId) : none],
  ];
  return (
    <>
      <Typography variant="h2" sx={{ fontSize: '1.625rem', lineHeight: 1.2, letterSpacing: '-0.025em', overflowWrap: 'anywhere' }}>
        {questionOf(trace, t('traces.receiptPhoto')) ?? t('traces.noQuestion')}
      </Typography>
      <Box component="dl" sx={{ m: 0, mt: 2, display: 'grid', gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', sm: 'repeat(4, minmax(0, 1fr))' }, borderTop: 1, borderColor: 'rule' }}>
        {rows.map(([label, value]) => (
          <Box key={label} sx={{ py: 1.25, pr: 1.5, borderBottom: 1, borderColor: 'rule', minWidth: 0 }}>
            <Typography component="dt" sx={{ fontSize: '0.78125rem', color: 'ink3' }}>
              {label}
            </Typography>
            <Typography component="dd" sx={{ m: 0, fontSize: '0.875rem', fontWeight: 500, overflowWrap: 'anywhere' }}>
              {value}
            </Typography>
          </Box>
        ))}
      </Box>
      {trace.degraded.length > 0 && (
        <Alert severity="warning" sx={{ mt: 2 }}>
          <Typography variant="body2" sx={{ fontWeight: 600 }}>
            {t('traces.detail.degraded')}
          </Typography>
          <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
            {trace.degraded.map((one, index) => (
              <li key={index}>
                {one.node}: {one.reason}
              </li>
            ))}
          </Box>
        </Alert>
      )}
    </>
  );
}

// Each prompt and skill version the turn used, as a link to that version (the Prompts and Skills pages): "v3", or "v0, từ code" for the version in the code.
function ConfigUsed({ versions }: { versions: Record<string, number> }) {
  const { t } = useTranslation('monitoring');
  const entries = Object.entries(versions ?? {});
  return (
    <Box>
      <Typography variant="h6" component="h3" sx={{ mt: 3.5, mb: 1 }}>
        {t('traces.detail.configUsed')}
      </Typography>
      {entries.length === 0 ? (
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          {t('traces.detail.configNone')}
        </Typography>
      ) : (
        <Stack direction="row" useFlexGap spacing={1} sx={{ flexWrap: 'wrap' }}>
          {entries.map(([name, version]) => {
            const [kind = '', key = ''] = [name.slice(0, name.indexOf(':')), name.slice(name.indexOf(':') + 1)];
            const page = kind === 'prompt' ? 'prompts' : 'skills';
            return (
              <Chip
                key={name}
                size="small"
                variant="outlined"
                component={Link}
                clickable
                to={`/admin/${page}?key=${encodeURIComponent(key)}&version=${version}`}
                label={`${name}: ${t('traces.detail.version', { version })}${version === 0 ? `, ${t('traces.detail.fromCode')}` : ''}`}
              />
            );
          })}
        </Stack>
      )}
    </Box>
  );
}

