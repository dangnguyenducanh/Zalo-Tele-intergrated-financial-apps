import { Box, Button, FormControlLabel, Stack, Switch, TextField, Typography } from '@mui/material';
import { useTranslation } from 'react-i18next';
import type { SkillForm as Form } from './configParts';

type Props = { form: Form; onChange: (next: Form) => void };

// A group of fields: a hairline above and its name as a small heading, no box around it (the ledger look).
const GROUP = { border: 0, borderTop: 1, borderColor: 'rule', m: 0, p: 0, pt: 1.5, minWidth: 0, '& > :not(legend)': { clear: 'both' } } as const;

// The names the agent fills in a skill's answer and sources templates (agent/skills ANSWER_FIELDS and SOURCES_FIELDS; the agent refuses any other, docs/02 §2.13.4).
const ANSWER_NAMES = '{period}, {facts}, {filter}';

// The fields of a skill that an admin may change (docs/02 §2.13.4, docs/05 §5.12.5): enabled, description, examples, triggers, pairs, followups, the vi and en templates and maxSteps.
// `code`, `mode` and the tool list are not here: they are shown read-only above the form. Lists are one item a line.
export default function SkillForm({ form, onChange }: Props) {
  const { t } = useTranslation('monitoring');
  const set = (change: Partial<Form>) => onChange({ ...form, ...change });
  const lines = { multiline: true, minRows: 2, fullWidth: true, size: 'small' as const, slotProps: { htmlInput: { spellCheck: false } } };
  const setPair = (index: number, change: Partial<Form['pairs'][number]>) => set({ pairs: form.pairs.map((pair, i) => (i === index ? { ...pair, ...change } : pair)) });
  const setChip = (index: number, change: Partial<Form['followups'][number]>) => set({ followups: form.followups.map((chip, i) => (i === index ? { ...chip, ...change } : chip)) });
  const setTemplate = (lang: 'vi' | 'en', change: Partial<Form['templates']['vi']>) => set({ templates: { ...form.templates, [lang]: { ...form.templates[lang], ...change } } });
  return (
    <Stack spacing={2}>
      <FormControlLabel sx={{ ml: 0 }} control={<Switch checked={form.enabled} onChange={(event) => set({ enabled: event.target.checked })} />} label={t('config.skill.enabled')} />
      <TextField {...lines} label={t('config.skill.description')} value={form.description} onChange={(event) => set({ description: event.target.value })} />
      <TextField {...lines} label={t('config.skill.examples')} helperText={t('config.skill.onePerLine')} value={form.examples} onChange={(event) => set({ examples: event.target.value })} />
      <TextField {...lines} label={t('config.skill.triggers')} helperText={t('config.skill.onePerLine')} value={form.triggers} onChange={(event) => set({ triggers: event.target.value })} />

      <Box component="fieldset" sx={GROUP}>
        <Typography component="legend" variant="h6" sx={{ float: 'left', width: '100%', p: 0, mb: 1.5 }}>
          {t('config.skill.pairs')}
        </Typography>
        <Stack spacing={1.5}>
          {form.pairs.map((pair, index) => (
            <Stack key={index} spacing={1} direction={{ xs: 'column', sm: 'row' }} sx={{ alignItems: { sm: 'flex-start' } }}>
              <TextField select size="small" label={t('config.skill.pairEntity', { n: index + 1 })} value={pair.entity} onChange={(event) => setPair(index, { entity: event.target.value as 'category' | 'wallet' })} slotProps={{ select: { native: true }, inputLabel: { shrink: true } }} sx={{ minWidth: 140 }}>
                <option value="category">{t('config.skill.entities.category')}</option>
                <option value="wallet">{t('config.skill.entities.wallet')}</option>
              </TextField>
              <TextField {...lines} label={t('config.skill.pairPhrases', { n: index + 1 })} helperText={t('config.skill.onePerLine')} value={pair.phrases} onChange={(event) => setPair(index, { phrases: event.target.value })} />
              <Button size="small" color="inherit" aria-label={t('config.skill.removePair', { n: index + 1 })} onClick={() => set({ pairs: form.pairs.filter((_, i) => i !== index) })}>
                {t('config.skill.remove')}
              </Button>
            </Stack>
          ))}
          <Box>
            <Button size="small" onClick={() => set({ pairs: [...form.pairs, { entity: 'category', phrases: '' }] })}>
              {t('config.skill.addPair')}
            </Button>
          </Box>
        </Stack>
      </Box>

      <Box component="fieldset" sx={GROUP}>
        <Typography component="legend" variant="h6" sx={{ float: 'left', width: '100%', p: 0, mb: 1.5 }}>
          {t('config.skill.followups')}
        </Typography>
        <Stack spacing={1.5}>
          {form.followups.map((chip, index) => (
            <Stack key={index} spacing={1} direction={{ xs: 'column', sm: 'row' }} sx={{ alignItems: { sm: 'flex-start' } }}>
              <TextField size="small" fullWidth label={t('config.skill.chipVi', { n: index + 1 })} value={chip.vi} onChange={(event) => setChip(index, { vi: event.target.value })} />
              <TextField size="small" fullWidth label={t('config.skill.chipEn', { n: index + 1 })} value={chip.en} onChange={(event) => setChip(index, { en: event.target.value })} />
              <Button size="small" color="inherit" aria-label={t('config.skill.removeChip', { n: index + 1 })} onClick={() => set({ followups: form.followups.filter((_, i) => i !== index) })}>
                {t('config.skill.remove')}
              </Button>
            </Stack>
          ))}
          <Box>
            <Button size="small" onClick={() => set({ followups: [...form.followups, { vi: '', en: '' }] })}>
              {t('config.skill.addChip')}
            </Button>
          </Box>
        </Stack>
      </Box>

      {(['vi', 'en'] as const).map((lang) => (
        <Box key={lang} component="fieldset" sx={GROUP}>
          <Typography component="legend" variant="h6" sx={{ float: 'left', width: '100%', p: 0, mb: 1.5 }}>
            {t(`config.skill.templates.${lang}`)}
          </Typography>
          <Stack spacing={1.5}>
            <TextField {...lines} label={t(`config.skill.answer.${lang}`)} helperText={t('config.skill.answerHint', { names: ANSWER_NAMES, required: '{facts}' })} value={form.templates[lang].answer} onChange={(event) => setTemplate(lang, { answer: event.target.value })} />
            <TextField {...lines} minRows={1} label={t(`config.skill.sources.${lang}`)} helperText={t('config.skill.sourcesHint', { names: '{range}' })} value={form.templates[lang].sources} onChange={(event) => setTemplate(lang, { sources: event.target.value })} />
            <TextField {...lines} minRows={1} label={t(`config.skill.empty.${lang}`)} helperText={t('config.skill.emptyHelp')} value={form.templates[lang].empty} onChange={(event) => setTemplate(lang, { empty: event.target.value })} />
          </Stack>
        </Box>
      ))}

      <TextField size="small" type="number" label={t('config.skill.maxSteps')} value={form.maxSteps} onChange={(event) => set({ maxSteps: event.target.value })} slotProps={{ htmlInput: { min: 1, max: 8, step: 1, inputMode: 'numeric' } }} sx={{ maxWidth: 200 }} />
    </Stack>
  );
}
