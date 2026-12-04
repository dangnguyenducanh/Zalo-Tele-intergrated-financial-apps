import { Alert, Box, Button, FormControlLabel, Skeleton, Stack, Switch, Typography, useMediaQuery, useTheme } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { useAppDispatch } from '@/app/hooks';
import { showSnackbar } from '@/app/uiSlice';
import { ChevronLeft } from '@/components/icons';
import { errorMessage } from '@/i18n/errors';
import { FONT_MONO, needsYouSx } from '@/theme/theme';
import { errorCodeOf, useGetConfigListQuery, useSaveConfigMutation, type ConfigItem, type ConfigKind } from './adminApi';
import ConfigEditor from './ConfigEditor';
import { PageHeader, Tag } from './ledger';

type Props = { page: 'prompts' | 'skills'; kinds: ConfigKind[] };

// Prompts, and Skills & tools (docs/05 §5.12.5): under one ink rule, the keys in a narrow column and the editor of the chosen one beside it (the editor puts the versions in a third
// column when there is room); below `md` the editor replaces the list, with a Back button.
// `?key=` and `?version=` in the URL pick a key and the version to look at (the links of "Config used" on a trace); `?kind=` tells a skill from a tool.
export default function ConfigPage({ page, kinds }: Props) {
  const { t } = useTranslation('monitoring');
  const [params, setParams] = useSearchParams();
  const wide = useMediaQuery(useTheme().breakpoints.up('md'), { noSsr: true });
  const kind: ConfigKind = kinds.find((one) => one === params.get('kind')) ?? kinds[0]!;
  const key = params.get('key');
  const versionParam = params.get('version');
  const view = versionParam !== null && /^\d+$/.test(versionParam) ? Number(versionParam) : null;
  const update = (change: (next: URLSearchParams) => void) =>
    setParams((old) => {
      const next = new URLSearchParams(old);
      change(next);
      return next;
    });

  return (
    <>
      <title>{`${t(`${page}.title`)} · ${t('common:appName')}`}</title>
      <PageHeader title={t(`${page}.title`)} intro={t(`${page}.intro`)}>
        <Typography variant="body2" sx={{ color: 'ink3', maxWidth: 380 }}>
          {t('config.liveIn')}
        </Typography>
      </PageHeader>
      <Box sx={{ display: 'grid', columnGap: 4, rowGap: 3, alignItems: 'start', borderTop: '1.5px solid', borderColor: 'ink', pt: 0.75, gridTemplateColumns: wide ? `${page === 'prompts' ? 230 : 290}px minmax(0, 1fr)` : 'minmax(0, 1fr)' }}>
        {(wide || !key) && (
          <Stack spacing={3} sx={{ minWidth: 0, pt: { xs: 1, md: 0 } }}>
            {kinds.map((one) => (
              <Keys
                key={one}
                kind={one}
                title={kinds.length > 1 ? t(`config.lists.${one}`) : null}
                selected={one === kind ? key : null}
                onPick={(picked) =>
                  update((next) => {
                    next.set('key', picked);
                    next.delete('version');
                    if (kinds.length > 1) next.set('kind', one);
                  })
                }
              />
            ))}
          </Stack>
        )}
        {(wide || key) && (
          <Box sx={{ minWidth: 0 }}>
            {!wide && (
              <Button startIcon={<ChevronLeft size={18} aria-hidden />} onClick={() => update((next) => (next.delete('key'), next.delete('version')))} sx={{ my: 1, ml: -1 }}>
                {t('config.back')}
              </Button>
            )}
            {key ? <Chosen kind={kind} keyName={key} view={view} onView={(version) => update((next) => (version === null ? next.delete('version') : next.set('version', String(version))))} /> : <Typography sx={{ color: 'text.secondary', pt: 1.5 }}>{t('config.pick')}</Typography>}
          </Box>
        )}
      </Box>
    </>
  );
}

// The editor of the chosen key, from the list (which also holds the read-only facts of a skill or a tool). An unknown key says so.
function Chosen({ kind, keyName, view, onView }: { kind: ConfigKind; keyName: string; view: number | null; onView: (version: number | null) => void }) {
  const { t } = useTranslation('monitoring');
  const { data, isError, isFetching, refetch } = useGetConfigListQuery(kind);
  const item = data?.items.find((one) => one.key === keyName);
  if (isError && !data) {
    // A phone opened from a "Config used" link has no list on screen, so this is the only place that can say the list did not load (a failed query is an error with a Retry, never a skeleton for ever).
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
  if (!item) return <Alert severity="info">{t('config.notFound')}</Alert>;
  return <ConfigEditor kind={kind} item={item} view={view} onView={onView} />;
}

// A list of the keys of one kind: the key as a button, the version in use as a chip, and for a skill or a tool its switch (turning it on or off saves a version at once, with no note and no eval warning).
function Keys({ kind, title, selected, onPick }: { kind: ConfigKind; title: string | null; selected: string | null; onPick: (key: string) => void }) {
  const { t } = useTranslation('monitoring');
  const dispatch = useAppDispatch();
  const { data, isError, isFetching, refetch } = useGetConfigListQuery(kind, { refetchOnMountOrArgChange: true });
  const [save, { isLoading: saving, originalArgs }] = useSaveConfigMutation();

  async function toggle(item: ConfigItem, enabled: boolean) {
    try {
      const saved = await save({ kind, key: item.key, body: { enabled } }).unwrap();
      dispatch(showSnackbar({ message: t('config.saved', { version: saved.version }), severity: 'success' }));
    } catch (error) {
      const code = errorCodeOf(error);
      const reason = (error as { data?: { error?: { message?: unknown } } }).data?.error?.message;
      dispatch(showSnackbar({ message: code === 'CONFIG_INVALID' && typeof reason === 'string' ? reason : errorMessage(code), severity: 'error' }));
    }
  }

  return (
    <Box component="section" aria-label={t(`config.lists.${kind}`)} sx={{ minWidth: 0 }}>
      {title && (
        <Typography variant="h6" component="h2" sx={{ pt: 1.25, pb: 0.75, borderBottom: 1, borderColor: 'rule' }}>
          {title}
        </Typography>
      )}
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
        <Skeleton variant="rounded" height={160} aria-label={t('common:loading')} />
      ) : data.items.length === 0 ? (
        <Alert severity="info">{t('config.empty')}</Alert>
      ) : (
        <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
          {data.items.map((item) => {
            const on = item.key === selected;
            return (
              <Box component="li" key={item.key} sx={{ borderBottom: 1, borderColor: 'rule', py: 0.5, pr: 1, pl: on ? 1.5 : 0, minWidth: 0, ...(on && { ...needsYouSx, bgcolor: 'background.paper' }) }}>
                <Stack direction="row" useFlexGap spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
                  <Button
                    color="inherit"
                    size="small"
                    aria-current={on ? 'true' : undefined}
                    onClick={() => onPick(item.key)}
                    sx={{ justifyContent: 'flex-start', overflowWrap: 'anywhere', textAlign: 'start', flex: '1 1 120px', minWidth: 0, px: 0, color: 'text.primary', fontFamily: FONT_MONO, fontSize: '0.84375rem', fontWeight: on ? 600 : 500, '&:hover': { bgcolor: 'transparent', textDecoration: 'underline', textDecorationColor: 'mark' } }}
                  >
                    {item.key}
                  </Button>
                  <Tag tone={on ? 'warn' : 'plain'} label={item.activeVersion === 0 ? t('config.versions.fromCodeLabel') : t('config.versions.number', { version: item.activeVersion })} />
                  {item.enabled != null && (
                    <FormControlLabel
                      sx={{ m: 0, '& .MuiFormControlLabel-label': { fontSize: '0.8125rem', color: 'text.secondary' } }}
                      control={<Switch size="small" checked={item.enabled} disabled={saving && originalArgs?.key === item.key} onChange={(event) => void toggle(item, event.target.checked)} slotProps={{ input: { 'aria-label': `${t('config.on')} ${item.key}` } }} />}
                      label={t('config.on')}
                    />
                  )}
                </Stack>
              </Box>
            );
          })}
        </Box>
      )}
    </Box>
  );
}
