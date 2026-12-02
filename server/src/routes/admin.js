import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth.js';
import { requireRole } from '../middleware/requireRole.js';
import {
  activateConfigVersion,
  createTemplate,
  deleteTemplate,
  getAssistantSwitch,
  getErrors,
  getHealth,
  getTrace,
  getTraceSession,
  listConfig,
  listConfigVersions,
  listTemplates,
  listTraces,
  listUsers,
  saveConfigVersion,
  setAssistantSwitch,
  systemStats,
  updateTemplate,
  updateUser,
} from '../services/admin.js';
import { runDaily } from '../services/cron.js';
import { keywordList, uiText } from './categories.js';

// /api/admin/* (docs/04 §4.4 Admin): only admins get past this line, everyone else gets 403 FORBIDDEN.
const router = Router();
router.use(requireAuth, requireRole('admin'));

const role = z.enum(['user', 'admin']);
const status = z.enum(['active', 'locked']);
const usersQuery = z.object({
  q: z.string().trim().max(100).optional(),
  role: role.optional(),
  status: status.optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
const userChanges = z
  .object({ role: role.optional(), status: status.optional() })
  .refine((body) => body.role || body.status, { message: 'role or status is required' });

// GET /admin/traces filters (docs/04 §4.4): all optional and ANDed. A blank one is left out by the client, not sent.
const tracesQuery = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  channel: z.enum(['web', 'telegram', 'zalo', 'whatsapp']).optional(),
  email: z.string().trim().max(100).optional(),
  kind: z.enum(['turn', 'receipt', 'categorize']).optional(),
  route: z.enum(['rules', 'model']).optional(),
  skill: z.string().trim().regex(/^[A-Za-z0-9_]{1,64}$/).optional(),
  status: z.string().regex(/^(ok|[A-Z_]{1,40})$/).optional(),
  reason: z.string().trim().max(200).optional(),
  node: z.string().trim().max(64).optional(),
  q: z.string().trim().max(200).optional(),
  page: z.coerce.number().int().min(1).default(1),
});
const traceId = z.string().regex(/^[0-9a-f]{24}$/i);

// Versioned config (docs/04 §4.4): a prompt is text, a skill or a tool an object of its editable fields; the agent checks the contents (422 CONFIG_INVALID), this checks the shape.
const configKind = z.enum(['prompt', 'skill', 'tool']);
const configKey = z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/);
const configParams = z.object({ kind: configKind, key: configKey });
const configSave = (kind) => z.object({ body: kind === 'prompt' ? z.string().max(100_000) : z.record(z.string(), z.unknown()), note: z.string().trim().max(200).optional() });
const configActivate = z.object({ version: z.number().int().min(0).max(1_000_000) });
// GET /admin/errors range (docs/04 §4.4): both optional, a range that ends before it starts is refused.
const errorsQuery = z
  .object({ from: z.coerce.date().optional(), to: z.coerce.date().optional() })
  .refine((range) => !range.from || !range.to || range.from <= range.to, { message: 'from must not be after to', path: ['from'] });

const type = z.enum(['expense', 'income']);
const name = z.string().trim().min(1).max(40);
const templateFields = { names: z.object({ vi: name, en: name }), keywords: keywordList.optional(), icon: uiText.optional(), color: uiText.optional() };
const templateBody = z.object({ type, ...templateFields });
// Like a user's own categories, a template keeps its type (each type needs its fallback "Khác / Other").
const templateChanges = z.object(templateFields).partial();

router.get('/users', async (req, res) => {
  res.json(await listUsers(usersQuery.parse(req.query)));
});

router.patch('/users/:id', async (req, res) => {
  res.json(await updateUser(req.params.id, userChanges.parse(req.body)));
});

router.get('/categories', async (req, res) => {
  res.json(await listTemplates(z.object({ type: type.optional() }).parse(req.query)));
});

router.post('/categories', async (req, res) => {
  res.status(201).json(await createTemplate(templateBody.parse(req.body)));
});

router.patch('/categories/:id', async (req, res) => {
  res.json(await updateTemplate(req.params.id, templateChanges.parse(req.body)));
});

router.delete('/categories/:id', async (req, res) => {
  await deleteTemplate(req.params.id);
  res.sendStatus(204);
});

router.get('/stats', async (req, res) => {
  res.json(await systemStats());
});

// The runtime switch for the local model (docs/02 §2.11.5): read, and set. It only closes the model gate; the rules keep answering.
router.get('/assistant', async (req, res) => {
  res.json(await getAssistantSwitch());
});

router.patch('/assistant', async (req, res) => {
  // Either flag, or both; a body with neither (or one that is not a boolean) is 400. Other fields are ignored.
  const changes = z.object({ assistantEnabled: z.boolean().optional(), haikuEnabled: z.boolean().optional() }).refine((one) => one.assistantEnabled !== undefined || one.haikuEnabled !== undefined, 'a switch to set').parse(req.body);
  res.json(await setAssistantSwitch(changes));
});

// The assistant's traces (docs/02 §2.13): the one place an admin reads a user's questions and answers, to fix problems.
router.get('/traces', async (req, res) => {
  res.json(await listTraces(tracesQuery.parse(req.query)));
});

router.get('/traces/:id', async (req, res) => {
  res.json(await getTrace(traceId.parse(req.params.id)));
});

// The other turns of the same user in the same channel and thread (never another user's).
router.get('/traces/:id/session', async (req, res) => {
  res.json(await getTraceSession(traceId.parse(req.params.id)));
});

// Failed requests grouped by cause, and the health of every part with its history (docs/02 §2.13.3). Admins only, like every route here.
router.get('/errors', async (req, res) => {
  res.json(await getErrors(errorsQuery.parse(req.query)));
});

router.get('/health', async (req, res) => {
  res.json(await getHealth());
});

// Prompts, skills and tools with versions (docs/02 §2.13.4): read from Mongo; every save and roll back goes through the agent, the only writer.
router.get('/config/:kind', async (req, res) => {
  res.json(await listConfig(configKind.parse(req.params.kind)));
});

router.get('/config/:kind/:key/versions', async (req, res) => {
  const { kind, key } = configParams.parse(req.params);
  res.json(await listConfigVersions(kind, key));
});

router.post('/config/:kind/:key', async (req, res) => {
  const { kind, key } = configParams.parse(req.params);
  res.status(201).json(await saveConfigVersion(kind, key, configSave(kind).parse(req.body), req.user.id));
});

router.post('/config/:kind/:key/activate', async (req, res) => {
  const { kind, key } = configParams.parse(req.params);
  res.json(await activateConfigVersion(kind, key, configActivate.parse(req.body), req.user.id));
});

// "Chạy ngay" (docs/02 §2.11.2): the daily cron's loop, run now. Crons don't fire locally, and the demo needs it. A second press sends nothing again.
router.post('/cron/daily', async (req, res) => {
  res.json(await runDaily());
});

export default router;
