import { Alert, Box, Button, FormControlLabel, Skeleton, Stack, Switch, TextField, Typography } from '@mui/material';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppDispatch } from '@/app/hooks';
import { showSnackbar } from '@/app/uiSlice';
import { errorMessage } from '@/i18n/errors';
import { FONT_MONO } from '@/theme/theme';
import {
  errorCodeOf,
  useActivateConfigMutation,
  useGetConfigVersionsQuery,
  useSaveConfigMutation,
  type ConfigBody,
  type ConfigItem,
  type ConfigKind,
  type ConfigVersions,
  type SkillBody,
  type ToolBody,
} from './adminApi';
import { changesText, diffRows, fromSkillForm, PROMPT_MAX, sameBody, TIMEOUT_MAX, TIMEOUT_MIN, toSkillForm, type SkillForm as Form } from './configParts';
import SaveConfigDialog from './SaveConfigDialog';
import SkillForm from './SkillForm';
import VersionCompare from './VersionCompare';
import VersionList from './VersionList';

type Props = { kind: ConfigKind; item: ConfigItem; view: number | null; onView: (version: number | null) => void };

// The editor of one prompt, skill or tool (docs/05 §5.12.5): what can be edited with Save (and its dialog) and Discard, and beside it (below it on a narrow screen) the versions with
// View, Roll back and Reset to code, and Compare. A failed load
// has the Retry banner. The form is keyed by the key, the version looked at and the version in use, so a save or a roll back starts it again from what is now in use.
export default function ConfigEditor({ kind, item, view, onView }: Props) {
  const { t } = useTranslation('monitoring');
  const { currentData: data, isError, isFetching, refetch } = useGetConfigVersionsQuery({ kind, key: item.key }, { refetchOnMountOrArgChange: true });
  if (isError && !data) {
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
  if (!data) return <Skeleton variant="rounded" height={320} aria-label={t('common:loading')} />;
  const viewed = view !== null && data.items.some((one) => one.version === view) ? view : data.activeVersion;
  return <Editor key={`${kind}:${item.key}:${viewed}:${data.activeVersion}`} kind={kind} item={item} data={data} viewed={viewed} onView={onView} />;
}

function Editor({ kind, item, data, viewed, onView }: { kind: ConfigKind; item: ConfigItem; data: ConfigVersions; viewed: number; onView: (version: number | null) => void }) {
  const { t, i18n } = useTranslation('monitoring');
  const number = (value: number) => value.toLocaleString(i18n.language);
  const dispatch = useAppDispatch();
  const [save, { isLoading: saving }] = useSaveConfigMutation();
  const [activate, { isLoading: activating }] = useActivateConfigMutation();
  const base = (data.items.find((one) => one.version === viewed) ?? data.items[0])!.body;
  const [text, setText] = useState(typeof base === 'string' ? base : '');
  const [skill, setSkill] = useState<Form | null>(kind === 'skill' ? toSkillForm(base as SkillBody) : null);
  const [tool, setTool] = useState(kind === 'tool' ? { enabled: (base as ToolBody).enabled, timeout: String((base as ToolBody).timeoutMs) } : null);
  const [asking, setAsking] = useState(false);
  const textId = useId();
  // "Bỏ thay đổi": back to the version on screen.
  function discard() {
    setText(typeof base === 'string' ? base : '');
    if (kind === 'skill') setSkill(toSkillForm(base as SkillBody));
    if (kind === 'tool') setTool({ enabled: (base as ToolBody).enabled, timeout: String((base as ToolBody).timeoutMs) });
  }
  const [failure, setFailure] = useState<string | null>(null);

  const draft: ConfigBody = kind === 'prompt' ? text : kind === 'skill' ? fromSkillForm(skill!) : { enabled: tool!.enabled, timeoutMs: Number(tool!.timeout) };
  const canon: ConfigBody = kind === 'skill' ? fromSkillForm(toSkillForm(base as SkillBody)) : base;
  const dirty = !sameBody(canon, draft);
  const problem =
    kind === 'prompt'
      ? text.trim() === '' ? t('config.problems.empty') : text.length > PROMPT_MAX ? t('config.problems.tooLong', { max: number(PROMPT_MAX) }) : null
      : kind === 'tool'
        ? !Number.isInteger(Number(tool!.timeout)) || tool!.timeout.trim() === '' || Number(tool!.timeout) < TIMEOUT_MIN || Number(tool!.timeout) > TIMEOUT_MAX
          ? t('config.problems.timeout', { min: number(TIMEOUT_MIN), max: number(TIMEOUT_MAX) })
          : null
        : !Number.isInteger(Number(skill!.maxSteps)) || Number(skill!.maxSteps) < 1 || Number(skill!.maxSteps) > 8
          ? t('config.problems.maxSteps')
          : null;

  // The save: the agent checks the draft and writes the version; a refused draft (422 CONFIG_INVALID) shows its reason as the agent sent it and saves nothing.
  async function send(note?: string) {
    setFailure(null);
    try {
      const saved = await save({ kind, key: item.key, body: draft, ...(note ? { note } : {}) }).unwrap();
      setAsking(false);
      onView(null);
      dispatch(showSnackbar({ message: t('config.saved', { version: saved.version }), severity: 'success' }));
    } catch (error) {
      const code = errorCodeOf(error);
      const reason = (error as { data?: { error?: { message?: unknown } } }).data?.error?.message;
      const message = code === 'CONFIG_INVALID' && typeof reason === 'string' ? reason : errorMessage(code);
      if (asking) setFailure(message);
      else dispatch(showSnackbar({ message, severity: 'error' }));
    }
  }
  // Editing text asks for a note and warns that the skill eval is skipped; turning something on or off saves at once, with neither.
  const submit = () => (changesText(canon, draft, kind) ? (setFailure(null), setAsking(true)) : void send());

  async function rollBack(version: number) {
    try {
      await activate({ kind, key: item.key, version }).unwrap();
      onView(null);
      dispatch(showSnackbar({ message: t(version === 0 ? 'config.resetDone' : 'config.rolledBack', { version }), severity: 'success' }));
    } catch (error) {
      dispatch(showSnackbar({ message: errorMessage(errorCodeOf(error)), severity: 'error' }));
    }
  }

  const notViewingUse = viewed !== data.activeVersion;
  const editedLines = kind === 'prompt' && dirty ? diffRows(base as string, text).filter((row) => row.kind !== 'same').length : 0;
  return (
    <Box component="section" aria-label={t('config.editor', { key: item.key })} sx={{ display: 'grid', columnGap: 4, rowGap: 4, alignItems: 'start', gridTemplateColumns: { xs: 'minmax(0, 1fr)', lg: 'minmax(0, 1fr) 300px' } }}>
      <Stack spacing={2} sx={{ minWidth: 0, pt: 1.25 }}>
        <Typography variant="h2" sx={{ fontFamily: FONT_MONO, fontSize: '0.9375rem', fontWeight: 600, letterSpacing: 0, overflowWrap: 'anywhere' }}>
          {item.key}
        </Typography>
        <ReadOnly kind={kind} item={item} />
        {notViewingUse && (
          <Alert severity="info">{t('config.viewing', { version: viewed === 0 ? t('config.versions.fromCodeLabel') : t('config.versions.number', { version: viewed }) })}</Alert>
        )}

        {kind === 'prompt' && (
          <Box>
            <Stack direction="row" sx={{ alignItems: 'baseline', justifyContent: 'space-between', gap: 1, mb: 1 }}>
              <Typography component="label" htmlFor={textId} sx={{ fontWeight: 600 }}>
                {t('config.prompt.text')}
              </Typography>
              <Typography component="span" sx={{ fontFamily: FONT_MONO, fontSize: '0.8125rem', color: text.length > PROMPT_MAX ? 'error.main' : 'ink3' }}>
                {t('config.prompt.count', { count: number(text.length), max: number(PROMPT_MAX) })}
              </Typography>
            </Stack>
            <TextField
              id={textId}
              multiline
              minRows={16}
              maxRows={40}
              fullWidth
              value={text}
              onChange={(event) => setText(event.target.value)}
              error={Boolean(problem)}
              helperText={problem}
              sx={{
                '& .MuiOutlinedInput-root': { px: 2, py: 1.75, alignItems: 'flex-start' },
                '& .MuiOutlinedInput-root:not(.Mui-error) .MuiOutlinedInput-notchedOutline': { borderWidth: 1.5, borderColor: 'ink' },
                '& .MuiFormHelperText-root': { mx: 0 },
              }}
              slotProps={{ htmlInput: { spellCheck: false, style: { fontFamily: FONT_MONO, fontSize: 13.5, lineHeight: 1.65, overflowWrap: 'anywhere' } } }}
            />
          </Box>
        )}
        {kind === 'skill' && skill && (
          <>
            <SkillForm form={skill} onChange={setSkill} />
            {problem && <Alert severity="warning">{problem}</Alert>}
          </>
        )}
        {kind === 'tool' && tool && (
          <Stack spacing={2}>
            <FormControlLabel sx={{ ml: 0 }} control={<Switch checked={tool.enabled} onChange={(event) => setTool({ ...tool, enabled: event.target.checked })} />} label={t('config.tool.enabled')} />
            <TextField
              size="small"
              type="number"
              label={t('config.tool.timeout')}
              value={tool.timeout}
              onChange={(event) => setTool({ ...tool, timeout: event.target.value })}
              error={Boolean(problem)}
              helperText={problem ?? t('config.tool.timeoutHelp', { min: number(TIMEOUT_MIN), max: number(TIMEOUT_MAX) })}
              slotProps={{ htmlInput: { min: TIMEOUT_MIN, max: TIMEOUT_MAX, step: 100, inputMode: 'numeric' } }}
              sx={{ maxWidth: 260 }}
            />
          </Stack>
        )}
        <Stack direction="row" useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', gap: 1 }}>
          <Button variant="contained" disabled={!dirty || Boolean(problem)} loading={saving && !asking} onClick={submit}>
            {t('config.save.button')}
          </Button>
          <Button disabled={!dirty || saving} onClick={discard}>
            {t('config.discard')}
          </Button>
          {editedLines > 0 && (
            <Typography component="span" sx={{ ml: 'auto', fontSize: '0.84375rem', color: 'ink3' }}>
              {t('config.edited', { count: editedLines })}
            </Typography>
          )}
        </Stack>
      </Stack>

      <Stack spacing={3.5} sx={{ minWidth: 0, pt: 1.25 }}>
        <Box component="section" aria-labelledby="config-versions">
          <Typography id="config-versions" variant="h6" component="h3" sx={{ pb: 0.5 }}>
            {t('config.versions.title')}
          </Typography>
          <VersionList data={data} viewed={viewed} busy={activating} onView={onView} onRollBack={(version) => void rollBack(version)} />
        </Box>
        {data.items.length > 1 && <VersionCompare versions={data.items} initial={[data.items[1]!.version, data.items[0]!.version]} />}
      </Stack>

      <SaveConfigDialog open={asking} saving={saving} error={failure} warn={kind !== 'tool'} onClose={() => setAsking(false)} onSave={(note) => void send(note)} />
    </Box>
  );
}

// What an admin sees and cannot change (docs/05 §5.12.5): a skill's mode and tools; a tool's description, parameters, sideEffect and the skills that use it.
function ReadOnly({ kind, item }: { kind: ConfigKind; item: ConfigItem }) {
  const { t } = useTranslation('monitoring');
  if (kind === 'prompt') return null;
  const rows: [string, React.ReactNode][] =
    kind === 'skill'
      ? [
          [t('config.readOnly.code'), item.key],
          [t('config.readOnly.mode'), item.mode ?? t('traces.none')],
          [t('config.readOnly.tools'), item.tools?.length ? item.tools.join(', ') : t('traces.none')],
        ]
      : [
          [t('config.readOnly.description'), item.description ?? t('traces.none')],
          [t('config.readOnly.sideEffect'), item.sideEffect ?? t('traces.none')],
          [t('config.readOnly.usedBy'), item.skills?.length ? item.skills.join(', ') : t('traces.none')],
        ];
  return (
    <Box>
      <Typography variant="subtitle2" component="h3" sx={{ mb: 0.5 }}>
        {t('config.readOnly.title')}
      </Typography>
      <Box component="dl" sx={{ m: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', borderTop: 1, borderColor: 'rule' }}>
        {rows.map(([label, value]) => (
          <Box key={label} sx={{ py: 1, pr: 1.5, borderBottom: 1, borderColor: 'rule', minWidth: 0 }}>
            <Typography component="dt" sx={{ fontSize: '0.78125rem', color: 'ink3' }}>
              {label}
            </Typography>
            <Typography component="dd" variant="body2" sx={{ m: 0, overflowWrap: 'anywhere' }}>
              {value}
            </Typography>
          </Box>
        ))}
      </Box>
      {kind === 'tool' && item.parameters && (
        <Box
          component="pre"
          role="region"
          tabIndex={0}
          aria-label={t('config.readOnly.parameters')}
          sx={{ m: 0, mt: 1.5, px: 1.75, py: 1.5, bgcolor: 'background.paper', border: 1, borderColor: 'rule', borderRadius: '6px', maxHeight: 220, overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontFamily: FONT_MONO, fontSize: '0.78125rem' }}
        >
          {JSON.stringify(item.parameters, null, 2)}
        </Box>
      )}
    </Box>
  );
}
