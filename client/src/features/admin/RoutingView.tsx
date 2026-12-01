import { Box, Table, TableBody, TableCell, TableHead, TableRow, Typography } from '@mui/material';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { Retrieval } from './adminApi';
import JsonBox from './JsonBox';
import { tableWrapperSx } from './tableSx';

// The Retrieval tab of a span (docs/02 §2.13.2, docs/05 §5.12.2): the scores of every skill find_skills ranked, with the decision; the memories recall_memory matched; or the options
// a model was offered with what it picked and filled in. The chosen skill is a word ("Đã chọn") and a row marked aria-current, never colour alone.
export default function RoutingView({ retrieval, node }: { retrieval: Retrieval; node: string }) {
  if (retrieval.kind === 'skills') return <Skills retrieval={retrieval} />;
  if (retrieval.kind === 'memory') return <Memory retrieval={retrieval} />;
  return <Choice retrieval={retrieval} node={node} />;
}

function useNumbers() {
  const { t, i18n } = useTranslation('monitoring');
  return (value: number | null | undefined) => (value === null || value === undefined ? t('traces.none') : value.toLocaleString(i18n.language, { minimumFractionDigits: 3, maximumFractionDigits: 3 }));
}

function Skills({ retrieval }: { retrieval: Extract<Retrieval, { kind: 'skills' }> }) {
  const { t } = useTranslation('monitoring');
  const number = useNumbers();
  const captionId = useId();
  const { skills, decision } = retrieval;
  const none = t('traces.none');
  const ms = (value: number | null) => (value === null || value === undefined ? none : t('traces.ms', { ms: value }));
  const facts: [string, string][] = [
    [t('traces.routing.retrieval'), t(`traces.routing.retrievals.${decision.retrieval}`)],
    [t('traces.routing.reason'), decision.reason],
    [t('traces.routing.followed'), decision.followed],
    [t('traces.routing.embedMs'), ms(decision.embedMs)],
    [t('traces.routing.rankMs'), ms(decision.rankMs)],
  ];
  return (
    <>
      {skills.length === 0 ? (
        <Typography variant="body2" sx={{ color: 'text.secondary', mb: 1.5 }}>
          {t('traces.routing.none')}
        </Typography>
      ) : (
        <Box role="region" aria-labelledby={captionId} tabIndex={0} sx={{ ...tableWrapperSx, mb: 1.5 }}>
          <Table size="small">
            <caption id={captionId} style={{ captionSide: 'top', textAlign: 'start', padding: '4px 0' }}>
              {t('traces.routing.table')}
            </caption>
            <TableHead>
              <TableRow>
                {(['skill', 'cosine', 'cosineRank', 'words', 'decisive', 'wordRank', 'score', 'rank', 'selected'] as const).map((column) => (
                  <TableCell key={column}>{t(`traces.routing.${column}`)}</TableCell>
                ))}
              </TableRow>
            </TableHead>
            <TableBody>
              {skills.map((skill) => (
                <TableRow key={skill.code} selected={skill.selected} aria-current={skill.selected ? 'true' : undefined} sx={skill.selected ? { '& td, & th': { fontWeight: 700 } } : undefined}>
                  <TableCell component="th" scope="row" sx={{ overflowWrap: 'anywhere' }}>
                    {skill.code}
                    <Typography variant="body2" component="div" sx={{ color: 'text.secondary', fontWeight: 400 }}>
                      {skill.label}
                    </Typography>
                  </TableCell>
                  <TableCell data-label={t('traces.routing.cosine')}>{number(skill.cosine)}</TableCell>
                  <TableCell data-label={t('traces.routing.cosineRank')}>{skill.cosineRank ?? none}</TableCell>
                  <TableCell data-label={t('traces.routing.words')} sx={{ overflowWrap: 'anywhere' }}>
                    {skill.words.length > 0 ? skill.words.join(', ') : none}
                  </TableCell>
                  <TableCell data-label={t('traces.routing.decisive')}>{skill.decisive ? `✓ ${t('traces.routing.yes')}` : t('traces.routing.no')}</TableCell>
                  <TableCell data-label={t('traces.routing.wordRank')}>{skill.wordRank ?? none}</TableCell>
                  <TableCell data-label={t('traces.routing.score')}>{number(skill.score)}</TableCell>
                  <TableCell data-label={t('traces.routing.rank')}>{skill.rank}</TableCell>
                  <TableCell data-label={t('traces.routing.selected')} sx={{ overflowWrap: 'anywhere' }}>
                    {skill.selected ? `✓ ${t('traces.routing.chosen')}` : (skill.why ?? none)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Box>
      )}
      <Box role="group" aria-label={t('traces.routing.decision')}>
        <Typography variant="subtitle2" component="h4">
          {t('traces.routing.decision')}
        </Typography>
        <Box component="dl" sx={{ m: 0, display: 'grid', gap: 0.5, gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))' }}>
          {facts.map(([label, value]) => (
            <Box key={label}>
              <Typography component="dt" variant="caption" sx={{ color: 'text.secondary' }}>
                {label}
              </Typography>
              <Typography component="dd" variant="body2" sx={{ m: 0, overflowWrap: 'anywhere' }}>
                {value}
              </Typography>
            </Box>
          ))}
        </Box>
      </Box>
    </>
  );
}

function Memory({ retrieval }: { retrieval: Extract<Retrieval, { kind: 'memory' }> }) {
  const { t } = useTranslation('monitoring');
  const number = useNumbers();
  if (retrieval.memories.length === 0) {
    return (
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>
        {t('traces.routing.memoryNone')}
      </Typography>
    );
  }
  return (
    <Box component="ul" aria-label={t('traces.routing.memory')} sx={{ m: 0, pl: 2.5 }}>
      {retrieval.memories.map((memory, index) => (
        <li key={index} style={{ overflowWrap: 'anywhere' }}>
          {memory.text} · {t('traces.routing.cosine')} {number(memory.cosine)}
        </li>
      ))}
    </Box>
  );
}

function Choice({ retrieval, node }: { retrieval: Extract<Retrieval, { kind: 'choice' }>; node: string }) {
  const { t } = useTranslation('monitoring');
  const number = useNumbers();
  const captionId = useId();
  return (
    <>
      <Typography variant="caption" component="p" sx={{ color: 'text.secondary', fontFamily: 'ui-monospace, monospace' }}>
        {retrieval.node}
      </Typography>
      <Box role="region" aria-labelledby={captionId} tabIndex={0} sx={{ ...tableWrapperSx, mb: 1.5 }}>
        <Table size="small">
          <caption id={captionId} style={{ captionSide: 'top', textAlign: 'start', padding: '4px 0' }}>
            {t('traces.routing.options')}
          </caption>
          <TableHead>
            <TableRow>
              <TableCell>{t('traces.routing.skill')}</TableCell>
              <TableCell>{t('traces.routing.cosine')}</TableCell>
              <TableCell>{t('traces.routing.picked')}</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {retrieval.options.map((option) => {
              const picked = option.id === retrieval.picked;
              return (
                <TableRow key={option.id} selected={picked} aria-current={picked ? 'true' : undefined} sx={picked ? { '& td, & th': { fontWeight: 700 } } : undefined}>
                  <TableCell component="th" scope="row" sx={{ overflowWrap: 'anywhere' }}>
                    {option.id}
                    {option.label !== option.id && (
                      <Typography variant="body2" component="div" sx={{ color: 'text.secondary', fontWeight: 400 }}>
                        {option.label}
                      </Typography>
                    )}
                  </TableCell>
                  <TableCell data-label={t('traces.routing.cosine')}>{number(option.cosine)}</TableCell>
                  <TableCell data-label={t('traces.routing.picked')}>{picked ? `✓ ${t('traces.routing.picked')}` : t('traces.none')}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </Box>
      {retrieval.picked === null ? (
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          {t('traces.routing.noPick')}
        </Typography>
      ) : (
        <JsonBox part={t('traces.routing.arguments')} node={node} value={retrieval.arguments} />
      )}
    </>
  );
}
