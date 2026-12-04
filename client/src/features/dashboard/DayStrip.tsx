import { Box, Stack, useTheme } from '@mui/material';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppSelector } from '@/app/hooks';
import { formatMoney } from '@/i18n/format';
import { FONT_MONO, MARK } from '@/theme/theme';
import type { DayTotal } from './statsApi';
import { visuallyHidden, type Plan } from './today';

// The day strip under the hero (docs/design/highlighter-ledger, "Hôm nay", option A): one column per day of the month.
// Past days are solid ink up to the daily plan (limit ÷ days in the month) and hatched red above it; today sits on a
// yellow band; the days after today are dashed outlines at the new per-day allowance. Without a limit every column is ink
// and there is no plan. A picture only (aria-hidden): the sentence beside it says the same in words.
export default function DayStrip({ days, plan, phone }: { days: DayTotal[]; plan: Plan; phone: boolean }) {
  const { t } = useTranslation('dashboard');
  const language = useAppSelector((s) => s.ui.language);
  const theme = useTheme();
  const { palette } = theme;
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640); // until measured (and in tests, which have no layout)
  const patternId = useId().replace(/:/g, '');

  // As wide as its column: measured, and again when the window changes size.
  useEffect(() => {
    const element = box.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => entry && entry.contentRect.width > 0 && setWidth(Math.round(entry.contentRect.width)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const { day: today, daysInMonth: n, planPerDay, perDay } = plan;
  const spent = (d: number) => days[d - 1]?.expense ?? 0;
  const H = phone ? 118 : 150;
  const B = 22; // room for the day labels
  const top = 8;
  const step = width / n;
  const bw = step * (phone ? 0.62 : 0.56);
  const max = Math.max(1, planPerDay ?? 0, perDay ?? 0, ...Array.from({ length: today }, (_, i) => spent(i + 1))) * 1.05;
  const y = (v: number) => H - B - (v / max) * (H - B - top);
  const x = (d: number) => (d - 1) * step + (step - bw) / 2;

  const columns = [];
  for (let d = 1; d <= n; d++) {
    if (d === today) columns.push(<rect key="band" x={(d - 1) * step} y={0} width={step} height={H - B} fill={MARK} opacity={0.9} />);
    if (d <= today) {
      const v = spent(d);
      const inPlan = planPerDay === null ? v : Math.min(v, planPerDay);
      if (inPlan > 0) columns.push(<rect key={`s${d}`} x={x(d)} y={y(inPlan)} width={bw} height={y(0) - y(inPlan)} fill={d === today ? palette.onMark : palette.ink} />);
      if (planPerDay !== null && v > planPerDay)
        columns.push(<rect key={`o${d}`} x={x(d) + 0.5} y={y(v) + 0.5} width={bw - 1} height={y(planPerDay) - y(v)} fill={`url(#${patternId})`} stroke={palette.spend} strokeWidth={1} />);
    } else if (perDay) {
      columns.push(
        <rect key={`a${d}`} x={x(d) + 0.75} y={y(perDay)} width={bw - 1.5} height={y(0) - y(perDay) - 0.75} fill="none" stroke={palette.ink3} strokeWidth={1.5} strokeDasharray="3 2.5" />,
      );
    }
  }

  // Labels: the 1st, the 10th (desktop), today, the last day; one that would touch "today" is left out.
  const month = days[0]?.date.slice(5, 7).replace(/^0/, '') ?? '';
  const labels: [number, string, 'start' | 'middle' | 'end'][] = [
    [1, `1/${month}`, 'start'],
    ...(phone ? [] : [[10, '10', 'middle'] as [number, string, 'middle']]),
    [n, String(n), 'end'],
  ];
  const near = phone ? 6 : 4;
  const shown = labels.filter(([d]) => Math.abs(d - today) >= near);
  shown.push([today, t('strip.today'), today === 1 ? 'start' : today === n ? 'end' : 'middle']);
  const labelX = (d: number, anchor: string) => (anchor === 'start' ? (d - 1) * step : anchor === 'end' ? d * step : (d - 0.5) * step);

  const money = (amount: number) => formatMoney(amount, language);
  const overDays = planPerDay === null ? 0 : Array.from({ length: today }, (_, i) => spent(i + 1)).filter((v) => v > planPerDay).length;

  return (
    <Box sx={{ mt: { xs: 3, md: 3.75 } }}>
      <Box ref={box} aria-hidden sx={{ '& svg': { display: 'block', width: '100%' } }}>
        <svg viewBox={`0 0 ${width} ${H}`} height={H} focusable="false">
          <defs>
            <pattern id={patternId} width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <rect width="2" height="5" fill={palette.spend} />
            </pattern>
          </defs>
          <line x1={0} x2={width} y1={H - B} y2={H - B} stroke={palette.rule} />
          {columns}
          {planPerDay !== null && <line x1={0} x2={today * step} y1={y(planPerDay)} y2={y(planPerDay)} stroke={palette.ink3} strokeWidth={1} strokeDasharray="2 3" />}
          {shown.map(([d, text, anchor]) => (
            <text key={d} x={labelX(d, anchor)} y={H - 6} textAnchor={anchor} fontSize={phone ? 11 : 12} fill={palette.ink3} fontFamily={FONT_MONO}>
              {text}
            </text>
          ))}
        </svg>
      </Box>
      <Box sx={visuallyHidden}>
        {planPerDay === null
          ? t('strip.summaryNoPlan', { today: money(spent(today)) })
          : t('strip.summary', { count: overDays, plan: money(planPerDay), today: money(spent(today)) })}
      </Box>
      {planPerDay !== null && (
        <Stack direction="row" sx={{ flexWrap: 'wrap', columnGap: 2.75, rowGap: 0.5, mt: 1.5, fontSize: '0.8125rem', color: 'text.secondary' }}>
          {!phone && (
            <Legend swatch={{ bgcolor: 'ink' }}>
              {t('strip.inPlan', { plan: money(planPerDay) })}
            </Legend>
          )}
          <Legend swatch={{ background: `repeating-linear-gradient(-45deg, ${palette.spend} 0 2px, transparent 2px 4.5px)`, outline: `1px solid ${palette.spend}`, outlineOffset: '-1px' }}>
            {t('strip.over')}
          </Legend>
          {perDay !== null && plan.daysAfter > 0 && <Legend swatch={{ border: `1.5px dashed ${palette.ink3}` }}>{t('strip.ahead')}</Legend>}
        </Stack>
      )}
    </Box>
  );
}

function Legend({ swatch, children }: { swatch: object; children: ReactNode }) {
  return (
    <Stack component="span" direction="row" sx={{ alignItems: 'center', gap: 0.875 }}>
      <Box component="span" sx={{ width: 14, height: 10, display: 'inline-block', flexShrink: 0, ...swatch }} />
      {children}
    </Stack>
  );
}
