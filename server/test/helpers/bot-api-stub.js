// Outbound HTTP for the E2E API server (BUG-002), like the MSW mocks in the Vitest suites: the Telegram and
// Zalo Bot APIs, the WhatsApp Graph API and the agent service are answered here, so an E2E run never messages a real chat or calls a
// real agent, even with real tokens in the environment. Any other host except localhost fails with a network error, so a new
// outbound call cannot slip in.
import { randomUUID } from 'node:crypto';
import { appendFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import mongoose from 'mongoose';
import { http, HttpResponse, passthrough } from 'msw';
import { setupServer } from 'msw/node';
import { AgentTurn } from '../../src/models/AgentTurn.js';
import { Category } from '../../src/models/Category.js';
import { PendingAction } from '../../src/models/PendingAction.js';
import { Transaction } from '../../src/models/Transaction.js';
import { TurnTrace } from '../../src/models/TurnTrace.js';
import { AGENT_SECRET, AGENT_URL, healthAnswer } from './agent-stub.js';

// The one admin account of the E2E server (server/test/helpers/e2e-server.js seeds it); the specs for /admin/* log in with it.
export const E2E_ADMIN = { email: 'e2e-admin@example.com', password: 'secret123' };

// Every stubbed Bot API call as { platform, method, chatId }. Never the token: it is in the URL (Telegram, Zalo) or a header (WhatsApp).
export const botCalls = [];

// What the bots said, one JSON line per reply, for a Playwright spec that needs it: the claim link of an unlinked
// chat exists nowhere else (client/e2e/link.spec.ts builds the same path). One file per API port (per worktree).
const repliesFile = () => process.env.PORT && join(tmpdir(), `e2e-bot-replies-${process.env.PORT}.jsonl`);

// Answers one Bot API method the way the platform does: { ok: true, result: <the sent message> }.
const answer =
  (platform) =>
  async ({ params, request }) => {
    const body = await request.json().catch(() => ({}));
    const chatId = body.chat_id === undefined ? null : String(body.chat_id); // answerCallbackQuery has no chat
    botCalls.push({ platform, method: params.method, chatId });
    if (repliesFile() && body.text) appendFileSync(repliesFile(), `${JSON.stringify({ platform, chatId, text: body.text })}\n`);
    console.info(`[bot-api-stub] ${platform} ${params.method} chat=${chatId}`);
    const message = { message_id: botCalls.length, date: Math.floor(Date.now() / 1000), chat: { id: body.chat_id }, text: body.text };
    return HttpResponse.json({ ok: true, result: message });
  };

// WhatsApp's Graph API: POST /<version>/<phone number ID>/messages to a `recipient` (the user's BSUID), answered with the sent message's id.
async function answerWhatsApp({ request }) {
  const body = await request.json().catch(() => ({}));
  const chatId = body.recipient === undefined ? null : String(body.recipient);
  botCalls.push({ platform: 'whatsapp', method: 'messages', chatId });
  const text = body.text?.body ?? body.interactive?.body?.text;
  if (repliesFile() && text) appendFileSync(repliesFile(), `${JSON.stringify({ platform: 'whatsapp', chatId, text })}\n`);
  console.info(`[bot-api-stub] whatsapp messages chat=${chatId}`);
  return HttpResponse.json({ messaging_product: 'whatsapp', contacts: [{ input: chatId, user_id: chatId }], messages: [{ id: `wamid.stub${botCalls.length}` }] });
}

// ---- The agent service (docs/07 §7.9.5 *drawer E2E*) ----
// POST /v1/turn answers fixed texts, keyed by the question, and writes the agentTurns row like the real agent, so the drawer's thread,
// "Xoá", the daily count and the ask-back state are the real Express code on real rows. A Playwright spec switches the stub to "down"
// (500) or "busy" (503 AGENT_BUSY) for ONE account by writing that word to the file below, one file per API port and user id. Per account,
// never one file for the whole stub: the specs run in parallel workers and another file's traces must still get answers.
export const agentModeFile = (userId) => join(tmpdir(), `e2e-agent-${process.env.PORT ?? '4100'}-${userId}.txt`);

function agentMode(userId) {
  try {
    return readFileSync(agentModeFile(userId), 'utf8').trim();
  } catch {
    return 'ok'; // no file, no switch
  }
}

// The question that gets no answer at all from the stub (client/e2e/monitoring.spec.ts).
export const UNREACHABLE = 'tháng này chi bao nhiêu mà agent không trả lời?';

const agentError = (status, code) => HttpResponse.json({ error: { code, message: code } }, { status });
const AGENT_EXAMPLES = ['tháng này ăn uống hết bao nhiêu?', 'momo còn bao nhiêu?', 'tổng kết tuần này'];
const ASK_BACK_OPTIONS = [
  { n: 1, label: 'Thu chi theo kỳ · tháng này' },
  { n: 2, label: 'Chi theo danh mục · Ăn uống' },
];

// What the stub says to a question; numbers are made up, the E2E proves the screens (the numbers are the skill eval's job, §7.9.6).
export function cannedAnswer(text) {
  const question = String(text ?? '').trim().toLowerCase();
  const rules = (extra) => ({ route: 'rules', facts: [], sources: [], followups: [], card: null, ...extra });
  if (question === 'tháng 10 thu bao nhiêu')
    return rules({
      text: 'Tháng 10 bạn thu 15.000.000 ₫.',
      facts: [{ id: 'f1', label: 'Thu 10/2026', display: '15.000.000 ₫' }],
      sources: ['Giao dịch đã xác nhận 1/10–31/10/2026'],
      followups: ['Còn tháng 9?', 'Chi tiêu tháng 10?'],
    });
  if (question === 'tháng này ăn uống hết bao nhiêu?')
    return rules({
      text: 'Tháng này bạn chi 45.000 ₫ cho ăn uống.',
      facts: [{ id: 'f1', label: 'Ăn uống tháng này', display: '45.000 ₫' }],
      sources: ['Giao dịch đã xác nhận trong tháng này'],
      followups: ['Còn tháng trước?'],
    });
  if (question === 'how much did i spend on food this month?')
    return rules({
      text: 'You spent ₫45,000 on food this month.',
      lang: 'en', // the question's language, which the real agent's detect_language names (docs/02 §2.14.1): the app's own text stays as the user set it
      facts: [{ id: 'f1', label: 'Food this month', display: '₫45,000' }],
      sources: ['Confirmed transactions this month'],
      followups: ['And last month?'],
    });
  if (question === 'mô hình nào trả lời?') return { route: 'agent', text: '', facts: [], sources: [], followups: [], card: null, provider: 'local' }; // answerTurn fills the text and the provider from the request (T89)
  if (question === 'xin chào') // T90: small talk, a template of tro_chuyen with the model off (docs/02 §2.14.3)
    return rules({
      text: ['Chào bạn, mình là Chi Tiêu Bot. Mình giúp bạn xem thu chi của chính bạn, ví dụ:', '- Tháng này tôi chi bao nhiêu?', '- Ăn uống tháng này hết bao nhiêu?', '- Số dư các ví'].join('\n'),
      followups: ['Tháng này tôi chi bao nhiêu?', 'Khoản nào tăng nhiều nhất?'],
    });
  if (question === 'tổng kết tuần')
    return { route: 'agent', text: 'Tuần này bạn chi ít hơn tuần trước.', facts: [], sources: ['So sánh cùng kỳ'], followups: [], card: null };
  if (question === 'chi tiêu' || question === 'chi tiêu hết hạn') {
    const text = ['Bạn muốn hỏi ý nào?', ...ASK_BACK_OPTIONS.map((o) => `${o.n}. ${o.label}`), 'Trả lời 1-2 trong 10 phút.'].join('\n');
    return rules({ text, card: { kind: 'ask_back', options: ASK_BACK_OPTIONS } });
  }
  if (/^[1-3]$/.test(question)) return rules({ text: `Bạn chọn ý ${question}: Ăn uống tháng này 45.000 ₫.`, sources: ['Giao dịch đã xác nhận trong tháng này'] });
  const line = !/\d/.test(question) && question.split(/\s+/).length === 1 ? [`Để ghi chi tiêu, thêm số tiền, ví dụ: ${question} 45k`] : []; // T90: a single word with no amount ends with how to record it
  return rules({ text: ['Mình trả lời được các câu hỏi về thu chi của bạn, ví dụ:', ...AGENT_EXAMPLES.map((e) => `- ${e}`), ...line].join('\n') });
}

// The trace the real agent writes for every request (docs/02 §2.13.1), made small: enough spans for the pages to show their tabs. A model turn (route `agent`) has a prompt on
// `decide`; every turn has the scores of the skills on `find_skills` (docs/02 §2.13.2) and one tool call on `act`. Numbers are made up, like the answers.
const SKILL_LABELS = { thu_chi_ky: 'Thu chi theo kỳ', so_du_vi: 'Số dư ví', chi_theo_danh_muc: 'Chi theo danh mục' };
const scored = (code) => [
  { code: 'thu_chi_ky', label: SKILL_LABELS.thu_chi_ky, cosine: 0.713, cosineRank: 1, words: ['thu bao nhiêu'], decisive: false, wordRank: 1, score: 1, rank: 1, selected: code === 'thu_chi_ky', why: code === 'thu_chi_ky' ? null : 'gap to #1 below 0.15' },
  { code: 'so_du_vi', label: SKILL_LABELS.so_du_vi, cosine: 0.655, cosineRank: 2, words: [], decisive: false, wordRank: null, score: 0.45, rank: 2, selected: code === 'so_du_vi', why: code === 'so_du_vi' ? null : 'gap to #1 below 0.15' },
  { code: 'chi_theo_danh_muc', label: SKILL_LABELS.chi_theo_danh_muc, cosine: 0.402, cosineRank: 3, words: [], decisive: false, wordRank: null, score: 0.3, rank: 3, selected: false, why: 'below the threshold' },
];
const span = (node, startMs, ms, input, output, more = {}) => ({ node, startMs, ms, status: 'ok', input, output, ...more });

function spansFor(body, answer) {
  const model = answer.route === 'agent';
  const code = 'thu_chi_ky';
  return [
    span('ingress', 0, 2, { text: body.text, channel: body.channel }, { text: body.text, blocked: null }),
    span('find_skills', 4, 18, { standalone: body.text }, { retrieval: 'direct', skillCode: code }, {
      retrieval: { kind: 'skills', skills: scored(code), decision: { retrieval: 'direct', reason: 'gap', followed: 'rules answered', embedMs: 9, rankMs: 1 } },
    }),
    span('decide', 24, model ? 640 : 1, { skillCode: code, retrieval: 'direct' }, { skillCode: code, plan: [{ tool: 'get_period_summary', args: {} }] }, model && {
      prompt: [{ schema: 'choose', messages: [{ role: 'system', content: 'Chọn một kỹ năng.' }, { role: 'user', content: JSON.stringify({ question: body.text }) }], raw: JSON.stringify({ skill: code }), promptTokens: 120, completionTokens: 18, ms: 600 }],
    }),
    span('act', 700, 12, { plan: [{ tool: 'get_period_summary' }] }, { facts: answer.facts }, {
      toolCalls: [{ tool: 'get_period_summary', args: { start: '2026-11-01', end: '2026-11-30' }, ok: true, ms: 10, resultSummary: '3 figures' }],
    }),
    span('generate_answer', 715, 3, { facts: answer.facts, skillCode: code }, { answer: answer.text }),
    span('save_turn', 720, 4, { answer: answer.text }, {}),
  ];
}

async function writeTrace(body, answer, extra = {}) {
  const model = answer.route === 'agent';
  const row = {
    turnId: randomUUID().replaceAll('-', ''), requestId: body.requestId, kind: 'turn', trigger: body.trigger, userId: body.userId, channel: body.channel, threadKey: body.threadKey, language: body.language,
    route: model ? 'model' : 'rules', skillCode: 'thu_chi_ky', retrieval: 'direct', model: model ? 'qwen3.5-2b' : null, promptTokens: model ? 120 : 0, completionTokens: model ? 18 : 0, ms: 724,
    status: 'ok', reason: null, degraded: [], configVersions: { 'skill:thu_chi_ky': 0, ...(model ? { 'prompt:decide.vi': 0 } : {}) }, request: body, response: { ...answer, steps: [], timingsMs: [] }, actionId: null, spans: spansFor(body, answer), createdAt: new Date(), ...extra,
  };
  row.bytes = Buffer.byteLength(JSON.stringify(row));
  await TurnTrace.create(row);
}

// A change the model proposed (C3, docs/07 §7.9.5): the stub does what the agent's propose_action does, one pendingActions row (10 minutes) kept on the turn's row
// as `actionId`, and the reply carries `action`; Express checks the card against the user's own words and shows it. "đặt ngân sách đi lại 600k" is a budget of the
// user's own Đi lại category for this month (typed as "/hoi đặt ngân sách đi lại 600k": with an amount and no command it is a capture), "xoá khoản cuối cùng" deletes the user's newest transaction, which the turn's read tool "returned" (toolCalls[].ids).
const money = (amount) => `${amount.toLocaleString('vi-VN')} ₫`;
async function proposalFor(body) {
  const question = String(body.text ?? '').trim().toLowerCase().replace(/^\/hoi\s+/, ''); // "/hoi …" is how a request with an amount reaches the agent (classify() reads "đặt … 600k" as a capture)
  if (question === 'đặt ngân sách đi lại 600k') {
    const month = new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 7); // the Vietnam month
    const category = await Category.findOne({ userId: body.userId, 'names.vi': 'Đi lại' }, '_id').lean();
    return { kind: 'set_budget', args: { categoryId: String(category._id), month, limit: 600_000 }, summary: `Đặt ngân sách Đi lại tháng ${month.slice(5)}/${month.slice(0, 4)}: ${money(600_000)}`, toolCalls: [] };
  }
  if (question === 'xoá khoản cuối cùng') {
    const row = await Transaction.findOne({ userId: body.userId, deletedAt: null }, 'amount note').sort({ occurredAt: -1, _id: -1 }).lean();
    const id = String(row._id);
    return { kind: 'delete_transaction', args: { id }, summary: `Xoá giao dịch: ${row.note}, ${money(row.amount)}`, toolCalls: [{ tool: 'list_transactions', ok: true, ids: [id] }] };
  }
  return null;
}

// The agent's confirm turn after a tap (no model): the card's summary as done. It leaves its own row, which answers the card and is never one.
async function answerConfirm(body) {
  const row = await PendingAction.findOne({ _id: body.actionId, userId: body.userId }).lean();
  const text = row?.status === 'done' ? `Đã xong: ${row.summary}` : 'Thao tác này không còn hiệu lực.';
  await AgentTurn.create({ userId: body.userId, channel: row?.channel ?? 'web', threadKey: row?.threadKey ?? 'web', requestId: body.requestId, trigger: 'confirm', command: false, question: null, answer: text, route: 'rules', facts: [], sources: [], followups: [], actionId: row?._id, clearedAt: null, createdAt: new Date() });
  await writeTrace({ ...body, channel: row?.channel ?? body.channel, threadKey: row?.threadKey ?? body.threadKey }, { route: 'rules', text, facts: [], sources: [], followups: [] }, { actionId: row?._id ?? null, skillCode: null, retrieval: null });
  return HttpResponse.json({ route: 'rules', text, facts: [], sources: [], followups: [], steps: [], timingsMs: [] });
}

async function answerTurn({ request }) {
  if (request.headers.get('authorization') !== `Bearer ${AGENT_SECRET}`) return agentError(401, 'UNAUTHORIZED');
  const body = await request.json();
  const mode = agentMode(body.userId);
  if (mode === 'busy') return agentError(503, 'AGENT_BUSY');
  if (mode === 'down') return agentError(500, 'INTERNAL');
  if (body.text === UNREACHABLE) return HttpResponse.error(); // no answer at all, like a dead tunnel: Express writes a stub trace (docs/02 §2.13.1). Per question, not a mode file, so a spec that uses it cannot disturb the others running at the same time
  if (await AgentTurn.exists({ userId: body.userId, requestId: body.requestId })) return agentError(409, 'DUPLICATE'); // the row is the memory, as in the agent
  if (body.trigger === 'confirm') return answerConfirm(body);
  const proposal = await proposalFor(body);
  const card = proposal && (await PendingAction.create({ userId: body.userId, channel: body.channel, threadKey: body.threadKey, ...proposal, status: 'pending', expiresAt: new Date(Date.now() + 10 * 60 * 1000), createdAt: new Date() }));
  const answer = proposal
    ? { route: 'agent', text: `Mình đề xuất: ${proposal.summary}\nChưa có gì thay đổi cho đến khi bạn xác nhận (thẻ hết hạn sau 10 phút).`, facts: [], sources: [], followups: [], card: null, action: { id: String(card._id), kind: proposal.kind, args: proposal.args, summary: proposal.summary } }
    : cannedAnswer(body.text);
  if (answer.provider) Object.assign(answer, { text: `Bạn đã chọn mô hình: ${body.assistantModel}.`, provider: body.assistantModel === 'haiku' ? 'anthropic' : 'local' }); // the stub says what Express sent it (docs/07 TC-F17-68)
  const asksBack = answer.card?.kind === 'ask_back';
  const lapsed = body.text === 'chi tiêu hết hạn'; // an ask-back whose ten minutes are over, to meet "Câu hỏi đã hết hạn"
  await AgentTurn.create({
    userId: body.userId,
    channel: body.channel,
    threadKey: body.threadKey,
    requestId: body.requestId,
    trigger: body.trigger,
    command: false,
    question: body.text,
    answer: answer.text,
    route: answer.route,
    provider: answer.provider ?? null,
    lang: answer.lang ?? 'vi',
    facts: answer.facts,
    sources: answer.sources,
    followups: answer.followups,
    ...(asksBack && { card: answer.card, askBack: { question: 'Bạn muốn hỏi ý nào?', options: ASK_BACK_OPTIONS, expiresAt: new Date(Date.now() + (lapsed ? -11 : 10) * 60 * 1000) } }),
    ...(proposal && { actionId: card._id, toolCalls: proposal.toolCalls }),
    clearedAt: null,
    createdAt: new Date(),
  });
  await writeTrace(body, answer, proposal ? { actionId: card._id } : {});
  console.info('[bot-api-stub] agent turn answered'); // never the question
  return HttpResponse.json({ lang: 'vi', ...answer, steps: [], timingsMs: [] });
}

// ---- The agent's versioned config (docs/02 §2.13.4, docs/07 §7.11.2 TC-F16-67) ----
// POST /v1/config and /v1/config/activate do what the agent does, in small: check the draft (a prompt keeps the placeholders of its version 0, a tool's timeoutMs is 100 to 60,000, a skill
// has its text fields), write the next version into `agentConfigVersions` and make it the one active, or flip which one is. Express reads the rows and the pages show them, so the real
// admin routes and pages run end to end. There is no 60 s reload here: nothing in the stub agent reads the config.
const configRows = () => mongoose.connection.collection('agentConfigVersions');
const invalid = (message) => HttpResponse.json({ error: { code: 'CONFIG_INVALID', message, details: [{ issue: message }] } }, { status: 422 });
const placeholders = (text) => new Set(String(text).match(/\[\[[A-Za-z0-9_]+\]\]/g) ?? []);

function checkDraft(kind, body, zero) {
  if (kind === 'prompt') {
    if (typeof body !== 'string' || !body.trim()) return 'the prompt is empty';
    const lost = [...placeholders(zero.body)].filter((one) => !placeholders(body).has(one));
    return lost.length ? `the prompt lost ${lost.join(', ')}: every placeholder of the version in the code must stay` : null;
  }
  if (kind === 'tool') {
    const merged = { ...zero.body, ...body };
    return Number.isInteger(merged.timeoutMs) && merged.timeoutMs >= 100 && merged.timeoutMs <= 60_000 ? null : 'timeoutMs must be a whole number from 100 to 60,000 ms';
  }
  const merged = { ...zero.body, ...body };
  return typeof merged.description === 'string' && merged.description.trim() && Array.isArray(merged.followups) && [2, 3].includes(merged.followups.length) ? null : 'followups must be 2-3 chips and the description a text';
}

async function answerConfig({ request }) {
  if (request.headers.get('authorization') !== `Bearer ${AGENT_SECRET}`) return agentError(401, 'UNAUTHENTICATED');
  const { kind, key, body, note, authorId } = await request.json();
  const zero = await configRows().findOne({ kind, key, version: 0 });
  if (!zero) return agentError(404, 'NOT_FOUND');
  const problem = checkDraft(kind, body, zero);
  if (problem) return invalid(problem);
  const active = await configRows().findOne({ kind, key, active: true });
  const top = await configRows().find({ kind, key }).sort({ version: -1 }).limit(1).next();
  const row = { kind, key, version: top.version + 1, body: kind === 'prompt' ? body.trim() : { ...(active?.body ?? zero.body), ...body }, active: false, note: note ?? null, authorId: authorId ? new mongoose.Types.ObjectId(authorId) : null, createdAt: new Date() };
  await configRows().insertOne(row);
  await configRows().updateMany({ kind, key, active: true }, { $set: { active: false } });
  await configRows().updateOne({ kind, key, version: row.version }, { $set: { active: true } });
  return HttpResponse.json({ ...row, _id: undefined, active: true, authorId: authorId ?? null, createdAt: row.createdAt.toISOString() });
}

async function answerActivate({ request }) {
  if (request.headers.get('authorization') !== `Bearer ${AGENT_SECRET}`) return agentError(401, 'UNAUTHENTICATED');
  const { kind, key, version } = await request.json();
  if (version !== 0 && !(await configRows().findOne({ kind, key, version }))) return agentError(404, 'NOT_FOUND');
  await configRows().updateMany({ kind, key, active: true }, { $set: { active: false } });
  if (version !== 0) await configRows().updateOne({ kind, key, version }, { $set: { active: true } });
  return HttpResponse.json({ activeVersion: version });
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

// Starts intercepting fetch and node:http in this process. Returns the MSW server (close() stops it).
export function stubOutboundHttp() {
  if (repliesFile()) rmSync(repliesFile(), { force: true });
  const server = setupServer(
    http.post('https://api.telegram.org/:bot/:method', answer('telegram')),
    http.post('https://bot-api.zaloplatforms.com/:bot/:method', answer('zalo')),
    http.post('https://graph.facebook.com/:version/:phoneNumberId/messages', answerWhatsApp),
    http.post(`${AGENT_URL}/v1/turn`, answerTurn),
    // The agent's open /health (docs/02 §2.13.5): the live check of /admin/health and GET /api/health/agent. Up here; the pages' history comes from the rows e2e-server.js writes.
    http.get(`${AGENT_URL}/health`, () => HttpResponse.json(healthAnswer({ haiku: 'ok' }))), // the agent has a key and is under its limit: Haiku is available when the admin's switch is on (T89)
    http.post(`${AGENT_URL}/v1/config`, answerConfig),
    http.post(`${AGENT_URL}/v1/config/activate`, answerActivate),
    // Anything else: this machine passes through (the KIE service runs on 127.0.0.1), any other host fails
    // with a network error, so the caller's fetch throws and the reason is in the server log.
    http.all('*', ({ request }) => {
      const { hostname } = new URL(request.url);
      if (LOCAL_HOSTS.has(hostname)) return passthrough();
      console.error(`[bot-api-stub] blocked outbound request to ${hostname}: stub it in server/test/helpers/bot-api-stub.js`);
      return HttpResponse.error();
    }),
  );
  server.listen();
  return server;
}
