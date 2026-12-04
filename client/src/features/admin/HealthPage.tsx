import { Alert, Box, Button, Skeleton, Stack, Typography } from '@mui/material';
import RefreshCw from 'lucide-react/icons/refresh-cw';
import { useTranslation } from 'react-i18next';
import { Check } from '@/components/icons';
import { errorMessage } from '@/i18n/errors';
import { formatDate } from '@/i18n/format';
import { FONT_MONO, needsYouSx } from '@/theme/theme';
import type { Language } from '@/types/api';
import { useGetHealthQuery, type BoxState, type HealthPartKey, type HealthResult, type HealthState } from './adminApi';
import { PageHeader, SectionHeading, Tag, type Tone } from './ledger';
import { useMoment, visuallyHidden } from './traceUtils';

// /admin/health (docs/05 §5.12.4): now (a live check each time the page opens, plus the agent host's own line), a 24-hour strip per part with uptime, and a banner when the agent has been
// unreachable or no check has arrived for 5 minutes. Status is never colour alone: a chip has its word, a strip has its text summary (for a screen reader) and every box its title.
const NOW_PARTS: HealthPartKey[] = ['express', 'mongo', 'agent', 'embedder'];
const STRIP_PARTS: HealthPartKey[] = ['express', 'mongo', 'agent', 'agentLocal', 'embedder'];
const SUBS: Partial<Record<HealthPartKey, string>> = { express: 'health.subs.express', mongo: 'health.subs.mongo', agentLocal: 'health.subs.agentLocal' };
const CHIP_TONE = { ok: 'ok', down: 'bad', unknown: 'warn' } as const satisfies Record<HealthState, Tone>;
const BOX_COLOR: Record<BoxState, string> = { ok: 'income', partial: 'mark', down: 'spend', none: 'rule2' };
const ROW = { display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr) auto', md: '250px minmax(0, 1fr) 190px' }, columnGap: 3, rowGap: 1, alignItems: 'center', py: 1.75, borderBottom: 1, borderColor: 'rule' } as const;

export default function HealthPage() {
  const { t } = useTranslation('monitoring');
  const moment = useMoment();
  const { data, isError, isFetching, refetch, fulfilledTimeStamp } = useGetHealthQuery(undefined, { refetchOnMountOrArgChange: true }); // opening the page runs the live check
  return (
    <>
      <title>{`${t('health.title')} · ${t('common:appName')}`}</title>
      <PageHeader title={t('health.title')} intro={t('health.intro')}>
        {data && fulfilledTimeStamp && (
          <Typography variant="body2" sx={{ color: 'ink3' }}>
            {t('health.checkedAt', { time: moment(new Date(fulfilledTimeStamp)) })}
          </Typography>
        )}
        <Button variant="outlined" loading={isFetching && !!data} loadingPosition="start" startIcon={<RefreshCw size={16} aria-hidden />} onClick={() => void refetch()}>
          {t('refresh')}
        </Button>
      </PageHeader>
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
  const name = (part: HealthPartKey) => (
    <Box sx={{ minWidth: 0 }}>
      <Typography component="h3" sx={{ fontWeight: 600, fontSize: '0.9375rem', overflowWrap: 'anywhere' }}>
        {t(`health.parts.${part}`)}
      </Typography>
      {SUBS[part] && <Typography sx={{ fontSize: '0.84375rem', color: 'ink3' }}>{t(SUBS[part])}</Typography>}
    </Box>
  );
  const { banner } = data;
  const axisBoxes = data.history.express;
  return (
    <Stack spacing={5}>
      {(banner || data.healed.length > 0) && (
        <Stack spacing={1.5}>
          {banner && (
            <Alert severity={banner.kind === 'agent_down' ? 'error' : 'warning'} role="alert">
              {banner.since ? t(`health.banner.${banner.kind}`, { time: moment(banner.since) }) : t('health.banner.noDataEver')}
            </Alert>
          )}
          {data.healed.length > 0 && (
            <Box role="status" sx={{ ...needsYouSx, display: 'flex', gap: 1.25, alignItems: 'center', px: 2, py: 1.5, bgcolor: 'background.paper', border: 1, borderColor: 'rule', borderRadius: '6px' }}>
              <Check size={18} aria-hidden style={{ flexShrink: 0 }} />
              <span>{t('health.healed', { time: moment(data.healed.at(-1)!) })}</span>
            </Box>
          )}
        </Stack>
      )}

      <Box component="section" aria-labelledby="health-now">
        <SectionHeading id="health-now" aside={<Box sx={{ display: { xs: 'none', md: 'block' } }}>{t('health.lastGoodLabel')}</Box>}>
          {t('health.now')}
        </SectionHeading>
        <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
          {NOW_PARTS.map((part) => {
            const one = data.now[part];
            return (
              <Box component="li" key={part} sx={ROW}>
                {name(part)}
                <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, gridColumn: { xs: '1 / -1', md: 'auto' }, gridRow: { xs: 2, md: 'auto' } }}>
                  <Tag tone={CHIP_TONE[one.state]} label={state(one.state)} />
                  {part === 'agent' && (
                    <Typography component="span" sx={{ fontSize: '0.84375rem', color: 'ink3' }}>
                      {t('health.onGpuHost', { state: state(data.now.agentLocal.state) })}
                      {data.now.agentLocal.checkedAt ? ` (${t('health.checkedAt', { time: moment(data.now.agentLocal.checkedAt) })})` : ''}
                    </Typography>
                  )}
                </Box>
                <Typography component="span" sx={{ textAlign: 'right', fontSize: '0.84375rem', ...(one.lastGoodAt ? { fontFamily: FONT_MONO, fontWeight: 500 } : { color: 'ink3' }) }}>
                  {one.lastGoodAt ? (
                    <>
                      <Box component="span" sx={visuallyHidden}>
                        {`${t('health.lastGoodLabel')}: `}
                      </Box>
                      {moment(one.lastGoodAt)}
                    </>
                  ) : (
                    t('health.neverGood')
                  )}
                </Typography>
              </Box>
            );
          })}
        </Box>
      </Box>

      <Box component="section" aria-labelledby="health-history">
        <SectionHeading id="health-history" aside={t('health.historyAside')}>
          {t('health.history')}
        </SectionHeading>
        {STRIP_PARTS.map((part) => {
          const boxes = data.history[part];
          const count = (one: BoxState) => boxes.filter((box) => box.state === one).length;
          const up = data.uptime[part];
          const percent = (value: number | null) => (value === null ? t('traces.none') : `${value.toLocaleString(language, { maximumFractionDigits: 2 })}%`);
          return (
            <Box key={part} component="figure" sx={{ ...ROW, m: 0 }}>
              <Box component="figcaption" sx={{ minWidth: 0 }}>
                <Typography component="span" sx={{ display: 'block', fontWeight: 600, fontSize: '0.9375rem', overflowWrap: 'anywhere' }}>
                  {t(`health.parts.${part}`)}
                </Typography>
                {SUBS[part] && <Typography sx={{ fontSize: '0.84375rem', color: 'ink3' }}>{t(SUBS[part])}</Typography>}
                <Box component="span" sx={visuallyHidden}>
                  {t('health.summary', { part: t(`health.parts.${part}`), ok: count('ok'), partial: count('partial'), down: count('down'), none: count('none') })}
                </Box>
              </Box>
              <Box aria-hidden sx={{ display: 'flex', gap: '1px', height: 22, gridColumn: { xs: '1 / -1', md: 'auto' }, gridRow: { xs: 2, md: 'auto' } }}>
                {boxes.map((box) => (
                  <Box key={box.at} title={`${moment(box.at)} · ${t(`health.boxes.${box.state}`)}`} sx={{ flex: '1 1 0', minWidth: 0, bgcolor: BOX_COLOR[box.state] }} />
                ))}
              </Box>
              <Typography component="span" sx={{ textAlign: 'right', fontFamily: FONT_MONO, fontWeight: 500, fontSize: '0.84375rem', whiteSpace: 'nowrap' }}>
                {t('health.uptime', { h24: percent(up.h24), d7: percent(up.d7) })}
              </Typography>
            </Box>
          );
        })}
        {axisBoxes.length > 1 && (
          <Box aria-hidden sx={{ ...ROW, borderBottom: 0, py: 0.75, display: { xs: 'none', md: 'grid' } }}>
            <span />
            <Box sx={{ display: 'flex', justifyContent: 'space-between', fontFamily: FONT_MONO, fontSize: '0.75rem', color: 'ink3' }}>
              {[0, 0.25, 0.5, 0.75].map((part) => {
                const at = axisBoxes[Math.round(part * (axisBoxes.length - 1))]!.at;
                return <span key={part}>{part === 0 ? moment(at) : formatDate(at, language, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}</span>;
              })}
              <span>{t('health.axisNow')}</span>
            </Box>
            <span />
          </Box>
        )}
        <Stack direction="row" useFlexGap sx={{ mt: 1.5, flexWrap: 'wrap', columnGap: 2.25, rowGap: 0.5 }}>
          {(['ok', 'partial', 'down', 'none'] as BoxState[]).map((one) => (
            <Stack key={one} direction="row" spacing={0.75} sx={{ alignItems: 'center' }}>
              <Box aria-hidden sx={{ width: 10, height: 14, borderRadius: '1px', bgcolor: BOX_COLOR[one] }} />
              <Typography component="span" sx={{ fontSize: '0.8125rem', color: 'text.secondary' }}>
                {t(`health.boxes.${one}`)}
              </Typography>
            </Stack>
          ))}
        </Stack>
      </Box>

      {data.haiku && <HaikuLine haiku={data.haiku} language={language} />}
    </Stack>
  );
}

// Claude Haiku 5.5, the only model (docs/05 §5.12.4, docs/02 §2.15.2): a chip and this month's spend (no limit: it is for the admin's eyes). It is not one of the parts `monitor` checks,
// so it has no history strip, and a Haiku that is not set up is not an error: no red, no banner. A key Anthropic refuses (`failing`, BUG-057) is red, with the code and error type in the chip.
function HaikuLine({ haiku, language }: { haiku: NonNullable<HealthResult['haiku']>; language: Language }) {
  const { t } = useTranslation('monitoring');
  const money = new Intl.NumberFormat(language, { style: 'currency', currency: 'USD', minimumFractionDigits: 2 }).format(haiku.usd);
  const tokens = new Intl.NumberFormat(language);
  return (
    <Box component="section" aria-labelledby="health-haiku">
      <SectionHeading id="health-haiku" aside={<Tag tone={haiku.state === 'ok' ? 'ok' : haiku.state === 'failing' ? 'bad' : 'plain'} label={t(`health.haiku.states.${haiku.state}`, { error: haiku.error ?? '?' })} />}>
        {t('health.haiku.title')}
      </SectionHeading>
      <Typography sx={{ mt: 1.5 }}>
        {t('health.haiku.spend', { month: `${haiku.month.slice(5)}/${haiku.month.slice(0, 4)}`, usd: money, input: tokens.format(haiku.inputTokens), output: tokens.format(haiku.outputTokens) })}
      </Typography>
      {haiku.state !== 'ok' && (
        <Typography sx={{ color: 'text.secondary', mt: 0.5 }}>{t(haiku.state === 'failing' ? 'health.haiku.failingHelp' : 'health.haiku.noKeyHelp')}</Typography>
      )}
    </Box>
  );
}
