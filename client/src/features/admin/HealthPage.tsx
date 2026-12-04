import { Alert, Box, Button, Chip, Paper, Skeleton, Stack, Typography } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { errorMessage } from '@/i18n/errors';
import { formatDate } from '@/i18n/format';
import type { Language } from '@/types/api';
import { useGetHealthQuery, type BoxState, type HealthPartKey, type HealthResult, type HealthState } from './adminApi';

// /admin/health (docs/05 §5.12.4): now (a live check each time the page opens, plus the agent host's own line), a 24-hour strip per part with uptime, and a banner when the agent has been
// unreachable or no check has arrived for 5 minutes. Status is never colour alone: a chip has its word, a strip has its text summary.
const NOW_PARTS: HealthPartKey[] = ['express', 'mongo', 'agent', 'embedder'];
const STRIP_PARTS: HealthPartKey[] = ['express', 'mongo', 'agent', 'agentLocal', 'embedder'];
const CHIP_COLOR = { ok: 'success', down: 'error', unknown: 'warning' } as const satisfies Record<HealthState, string>;
const BOX_COLOR: Record<BoxState, string> = { ok: 'success.main', partial: 'warning.main', down: 'error.main', none: 'action.disabledBackground' };

// "09:12" when it is today (Vietnam time), "01/12, 09:12" on another day.
function useMoment() {
  const { i18n } = useTranslation();
  const language = i18n.language as Language;
  const day = (value: Date | string) => formatDate(value, language, { dateStyle: 'short' });
  return (value: string | Date, now: Date = new Date()) => {
    const time = formatDate(value, language, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    return day(value) === day(now) ? time : `${day(value)}, ${time}`;
  };
}

export default function HealthPage() {
  const { t } = useTranslation('monitoring');
  const { data, isError, isFetching, refetch } = useGetHealthQuery(undefined, { refetchOnMountOrArgChange: true }); // opening the page runs the live check
  return (
    <>
      <title>{`${t('health.title')} · ${t('common:appName')}`}</title>
      <Typography variant="h4" component="h1" sx={{ mb: 0.5 }}>
        {t('health.title')}
      </Typography>
      <Typography variant="body2" sx={{ color: 'text.secondary', mb: 2, maxWidth: 720 }}>
        {t('health.intro')}
      </Typography>
      <Button variant="outlined" size="small" loading={isFetching && !!data} onClick={() => void refetch()} sx={{ mb: 2 }}>
        {t('refresh')}
      </Button>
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
      ) : !data ? (
        <Skeleton variant="rounded" height={320} aria-label={t('common:loading')} />
      ) : (
        <Content data={data} />
      )}
    </>
  );
}

function Content({ data }: { data: HealthResult }) {
  const { t, i18n } = useTranslation('monitoring');
  const moment = useMoment();
  const language = i18n.language as Language;
  const state = (value: HealthState) => t(`health.states.${value}`);
  const { banner } = data;
  return (
    <Stack spacing={3}>
      {banner && (
        <Alert severity={banner.kind === 'agent_down' ? 'error' : 'warning'} role="alert">
          {banner.since ? t(`health.banner.${banner.kind}`, { time: moment(banner.since) }) : t('health.banner.noDataEver')}
        </Alert>
      )}

      {data.healed.length > 0 && (
        <Alert severity="info" role="status">
          {t('health.healed', { time: moment(data.healed.at(-1)!) })}
        </Alert>
      )}

      <Box component="section" aria-labelledby="health-now">
        <Typography id="health-now" variant="h6" component="h2" sx={{ mb: 1 }}>
          {t('health.now')}
        </Typography>
        <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))', md: 'repeat(3, minmax(0, 1fr))' } }}>
          {NOW_PARTS.map((part) => {
            const one = data.now[part];
            return (
              <Paper key={part} variant="outlined" sx={{ p: 2, minWidth: 0 }}>
                <Typography variant="subtitle2" component="h3" sx={{ overflowWrap: 'anywhere' }}>
                  {t(`health.parts.${part}`)}
                </Typography>
                <Chip size="small" color={CHIP_COLOR[one.state]} label={state(one.state)} sx={{ my: 0.5 }} />
                <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                  {one.lastGoodAt ? t('health.lastGood', { time: moment(one.lastGoodAt) }) : t('health.neverGood')}
                </Typography>
                {part === 'agent' && (
                  <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>
                    {t('health.onGpuHost', { state: state(data.now.agentLocal.state) })}
                    {data.now.agentLocal.checkedAt ? ` (${t('health.checkedAt', { time: moment(data.now.agentLocal.checkedAt) })})` : ''}
                  </Typography>
                )}
              </Paper>
            );
          })}
        </Box>
      </Box>

      {data.haiku && <HaikuLine haiku={data.haiku} language={language} />}

      <Box component="section" aria-labelledby="health-history">
        <Typography id="health-history" variant="h6" component="h2" sx={{ mb: 0.5 }}>
          {t('health.history')}
        </Typography>
        <Stack direction="row" useFlexGap spacing={1} sx={{ mb: 1.5, flexWrap: 'wrap' }}>
          {(['ok', 'partial', 'down', 'none'] as BoxState[]).map((one) => (
            <Stack key={one} direction="row" spacing={0.75} sx={{ alignItems: 'center' }}>
              <Box aria-hidden sx={{ width: 12, height: 12, borderRadius: 0.5, bgcolor: BOX_COLOR[one] }} />
              <Typography variant="caption">{t(`health.boxes.${one}`)}</Typography>
            </Stack>
          ))}
        </Stack>
        <Stack spacing={2}>
          {STRIP_PARTS.map((part) => {
            const boxes = data.history[part];
            const count = (one: BoxState) => boxes.filter((box) => box.state === one).length;
            const up = data.uptime[part];
            const percent = (value: number | null) => (value === null ? t('traces.none') : `${value.toLocaleString(language, { maximumFractionDigits: 2 })}%`);
            return (
              <Box key={part} component="figure" sx={{ m: 0 }}>
                <Typography component="figcaption" variant="subtitle2" sx={{ overflowWrap: 'anywhere' }}>
                  {t(`health.parts.${part}`)}
                  <Typography component="span" variant="body2" sx={{ color: 'text.secondary', ml: 1 }}>
                    {t('health.uptime', { h24: percent(up.h24), d7: percent(up.d7) })}
                  </Typography>
                </Typography>
                <Box aria-hidden sx={{ display: 'flex', height: 22, borderRadius: 0.5, overflow: 'hidden', my: 0.5, bgcolor: 'action.disabledBackground' }}>
                  {boxes.map((box) => (
                    <Box key={box.at} title={`${moment(box.at)} · ${t(`health.boxes.${box.state}`)}`} sx={{ flex: '1 1 0', minWidth: 0, bgcolor: BOX_COLOR[box.state] }} />
                  ))}
                </Box>
                <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                  {t('health.summary', { part: t(`health.parts.${part}`), ok: count('ok'), partial: count('partial'), down: count('down'), none: count('none') })}
                </Typography>
              </Box>
            );
          })}
        </Stack>
      </Box>
    </Stack>
  );
}

const HAIKU_COLOR = { ok: 'success', not_configured: 'default', failing: 'error' } as const;

// Claude Haiku 5.5, the only model (docs/05 §5.12.4, docs/02 §2.15.2): a line under "Now" with a chip and this month's spend (no limit: it is for the admin's eyes). It is not one of the parts `monitor` checks,
// so it has no history strip, and a Haiku that is not set up is not an error: no red, no banner. A key Anthropic refuses (`failing`, BUG-057) is red, with the code and error type in the chip.
function HaikuLine({ haiku, language }: { haiku: NonNullable<HealthResult['haiku']>; language: Language }) {
  const { t } = useTranslation('monitoring');
  const money = new Intl.NumberFormat(language, { style: 'currency', currency: 'USD', minimumFractionDigits: 2 }).format(haiku.usd);
  const tokens = new Intl.NumberFormat(language);
  return (
    <Paper variant="outlined" sx={{ p: 2, minWidth: 0 }} component="section" aria-labelledby="health-haiku">
      <Typography id="health-haiku" variant="subtitle2" component="h2" sx={{ overflowWrap: 'anywhere' }}>
        {t('health.haiku.title')}
      </Typography>
      <Chip size="small" color={HAIKU_COLOR[haiku.state]} label={t(`health.haiku.states.${haiku.state}`, { error: haiku.error ?? '?' })} sx={{ my: 0.5 }} />
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>
        {t('health.haiku.spend', { month: `${haiku.month.slice(5)}/${haiku.month.slice(0, 4)}`, usd: money, input: tokens.format(haiku.inputTokens), output: tokens.format(haiku.outputTokens) })}
      </Typography>
      {haiku.state !== 'ok' && (
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          {t(haiku.state === 'failing' ? 'health.haiku.failingHelp' : 'health.haiku.noKeyHelp')}
        </Typography>
      )}
    </Paper>
  );
}
