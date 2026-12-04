import { Box, Typography, useTheme } from '@mui/material';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { useAppSelector } from '@/app/hooks';
import type { DayTotal } from '@/features/dashboard/statsApi';
import { previousMonth, weekTotals } from '@/features/dashboard/weekly';
import { formatMoney } from '@/i18n/format';
import { FONT_MONO, FONT_SANS, markSx } from '@/theme/theme';
import { cumulative, daysInMonth, monthParts, overSince, projection, shortMoney, ticks } from './monthMath';

type Props = {
  month: string; // "YYYY-MM"
  today: string; // "YYYY-MM-DD", Vietnam time
  days: DayTotal[];
  previousDays: DayTotal[];
  limit: number | null; // the month's overall budget
};

// The SVG follows its box's width, so the 12px labels stay 12px on a phone instead of shrinking with a viewBox.
function useWidth(initial: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(initial);
  useEffect(() => {
    const box = ref.current;
    if (!box || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      const next = Math.round(entry?.contentRect.width ?? 0);
      if (next > 0) setWidth(next);
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

// Cumulative spending of the month against the month before, with the "theo đà này" projection and the overall limit,
// beside two callouts (the projection in words, the week with the most spending). The drawing is aria-hidden with no
// focusable part (BUG-023); the figcaption says the same in words.
export default function MonthChart({ month, today, days, previousDays, limit }: Props) {
  const { t } = useTranslation('month');
  const language = useAppSelector((s) => s.ui.language);
  const { palette } = useTheme();
  const [box, width] = useWidth(760);
  const money = (amount: number) => formatMoney(amount, language);
  const short = (amount: number) => shortMoney(amount, language);

  const length = daysInMonth(month);
  const isCurrent = today.startsWith(month);
  const day = isCurrent ? Number(today.slice(8, 10)) : today < month ? 0 : length; // days drawn: up to today, all, or none
  const running = cumulative(days, month).slice(0, day);
  const before = cumulative(previousDays, previousMonth(month)).slice(0, length);
  const spent = running.at(-1) ?? 0;
  const pace = isCurrent && spent > 0 ? projection(spent, day, length, limit) : null;
  const overDay = limit !== null && isCurrent ? overSince(running, limit) : null;

  // Geometry (the mockup's chart(): 760 × 320, gridlines at round amounts, days 1, 5, 10 … last).
  const W = width;
  const H = W < 520 ? 240 : 320;
  const [T, R, B] = [18, 18, 30];
  const top = Math.max(1, ...running, ...before, pace?.projectedEnd ?? 0, limit ?? 0) * 1.08;
  const grid = ticks(top);
  const label = (v: number) => (v ? short(v) : '0');
  const L = 14 + Math.max(...grid.map((v) => label(v).length)) * 7.4;
  const x = (d: number) => L + (d / length) * (W - L - R);
  const y = (v: number) => T + (1 - v / top) * (H - T - B);
  const points = (values: number[]) => [[0, 0], ...values.map((v, i) => [i + 1, v])].map(([d, v]) => `${x(d!).toFixed(1)},${y(v!).toFixed(1)}`).join(' ');
  const xLabels = [...new Set([1, 5, 10, 15, 20, 25].filter((d) => d <= length - 3).concat(length))];
  const ink = palette.ink;
  const over = palette.error.main;
  const mono = { fontFamily: FONT_MONO, fontSize: 12 };
  const text = { fontFamily: FONT_SANS, fontSize: 12.5 };
  const tagX = Math.max(L, Math.min(x(day) - 74, W - R - 64));

  const legend: [string, string][] = [
    [t('chart.legendMonth', monthParts(month, language)), `2.5px solid ${ink}`],
    [t('chart.legendMonth', monthParts(previousMonth(month), language)), `1.5px dashed ${palette.ink3}`],
    ...(pace ? [[t('chart.pace'), `2px dotted ${ink}`] as [string, string]] : []),
    ...(limit !== null ? [[t('chart.limit'), `1.5px dashed ${over}`] as [string, string]] : []),
  ];

  const summary = [
    t('chart.summary', { ...monthParts(month, language), now: money(spent), day: Math.max(day, 1), before: money(before[Math.max(day, 1) - 1] ?? 0) }),
    limit !== null ? t('chart.summaryLimit', { amount: money(limit) }) : '',
    pace ? t('chart.summaryPace', { amount: money(pace.projectedEnd) }) : '',
  ].join('');

  // Callouts.
  const date = (d: number) => t('callouts.date', { d, ...monthParts(month, language) });
  const components = { b: <b />, hl: <Box component="span" sx={markSx} /> };
  const paceText: ReactNode[] = [];
  if (overDay !== null) paceText.push(<Trans key="over" t={t} i18nKey="callouts.overSince" values={{ date: date(overDay) }} components={components} />);
  if (pace) {
    const key = overDay !== null || limit === null ? 'callouts.noLimit' : pace.overDay !== null ? 'callouts.willHit' : 'callouts.within';
    const values = { date: pace.overDay !== null ? date(pace.overDay) : '', amount: money(pace.projectedEnd), limit: limit !== null ? money(limit) : '' };
    paceText.push(<Trans key="pace" t={t} i18nKey={key} count={day} values={values} components={components} />);
  }
  const weeks = weekTotals(days, 'expense');
  const peak = weeks.indexOf(Math.max(...weeks));
  const weekEnd = [7, 14, 21, length][peak]!;

  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0,1fr)', md: 'minmax(0,1fr) 288px' }, gap: { xs: 4, md: 6 }, mt: { xs: 4, md: 5 }, alignItems: 'start' }}>
      <Box component="figure" sx={{ m: 0, minWidth: 0 }}>
        <Box aria-hidden sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 2.75, rowGap: 0.5, fontSize: 13.5, color: 'text.secondary', mb: 1.25 }}>
          {legend.map(([name, line]) => (
            <Box key={name} component="span" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
              <Box component="i" sx={{ width: 22, height: 0, borderTop: line }} />
              {name}
            </Box>
          ))}
        </Box>
        <Box ref={box} sx={{ width: '100%' }}>
          <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden="true" focusable="false" style={{ display: 'block', maxWidth: '100%' }}>
            {grid.map((v) => (
              <g key={v}>
                <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke={palette.rule} />
                <text x={L - 10} y={y(v) + 4} textAnchor="end" fill={palette.ink3} style={mono}>
                  {label(v)}
                </text>
              </g>
            ))}
            {xLabels.map((d) => (
              <text key={d} x={x(d)} y={H - 8} textAnchor="middle" fill={palette.ink3} style={mono}>
                {d}
              </text>
            ))}
            {limit !== null && (
              <>
                <line x1={L} x2={W - R} y1={y(limit)} y2={y(limit)} stroke={over} strokeWidth={1.5} strokeDasharray="6 5" />
                <text x={L + 8} y={y(limit) - 8} fill={over} fontWeight={600} style={text}>
                  {t('chart.limitLabel', { amount: money(limit) })}
                </text>
              </>
            )}
            <polyline points={points(before)} fill="none" stroke={palette.ink3} strokeWidth={1.5} strokeDasharray="4 4" />
            {pace && (
              <>
                <line x1={x(day)} y1={y(spent)} x2={x(length)} y2={y(pace.projectedEnd)} stroke={ink} strokeWidth={2} strokeDasharray="1 5" strokeLinecap="round" />
                <text x={x(length) - 4} y={y(pace.projectedEnd) - 10} textAnchor="end" fill={ink} style={mono}>
                  ~{short(pace.projectedEnd)}
                </text>
              </>
            )}
            {day > 0 && <polyline points={points(running)} fill="none" stroke={ink} strokeWidth={2.5} strokeLinejoin="round" />}
            {isCurrent && (
              <>
                <line x1={x(day)} x2={x(day)} y1={T} y2={H - B} stroke={palette.ink3} strokeWidth={1} />
                <circle cx={x(day)} cy={y(spent)} r={5} fill={ink} stroke={palette.background.default} strokeWidth={2} />
                <rect x={tagX} y={y(spent) - 38} width={64} height={22} rx={3} fill={palette.mark} transform={`rotate(-1.2 ${tagX + 32} ${y(spent) - 27})`} />
                <text x={tagX + 32} y={y(spent) - 22} textAnchor="middle" fontWeight={600} fill={palette.onMark} style={{ ...mono, fontSize: 13 }}>
                  {short(spent)}
                </text>
                <text x={x(day) + 8} y={H - B - 8} fill={palette.ink3} style={{ ...text, fontSize: 12 }}>
                  {t('chart.today')}
                </text>
              </>
            )}
          </svg>
        </Box>
        <Box component="figcaption" sx={visuallyHidden}>
          {summary}
        </Box>
      </Box>

      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 3.5 }}>
        {paceText.length > 0 && (
          <Callout title={t('callouts.paceTitle')} mark>
            {paceText.map((node, i) => (
              <span key={i}>
                {i > 0 && ' '}
                {node}
              </span>
            ))}
          </Callout>
        )}
        {weeks[peak]! > 0 && (
          <Callout title={t('callouts.weekTitle')}>
            <Trans t={t} i18nKey="callouts.week" values={{ n: peak + 1, from: peak * 7 + 1, to: weekEnd, amount: money(weeks[peak]!), ...monthParts(month, language) }} components={{ b: <b /> }} />
          </Callout>
        )}
      </Box>
    </Box>
  );
}

// Plain px strings: MUI's sx reads the numbers 1 as 100%, which made the caption stick out and /month scroll sideways.
const visuallyHidden = { position: 'absolute', width: '1px', height: '1px', margin: '-1px', overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' } as const;

// A note beside the chart: the yellow marker for what needs the user (the projection), grey for the rest.
function Callout({ title, mark, children }: { title: string; mark?: boolean; children: ReactNode }) {
  return (
    <Box sx={{ borderLeft: 4, borderColor: mark ? 'mark' : 'rule2', py: 0.5, pl: 2.25 }}>
      <Typography component="h3" sx={{ fontWeight: 600, fontSize: 15, mb: 0.75 }}>
        {title}
      </Typography>
      <Typography sx={{ fontSize: 16, lineHeight: 1.55, color: 'text.secondary', '& b': { color: 'text.primary', fontWeight: 600 } }}>{children}</Typography>
    </Box>
  );
}
