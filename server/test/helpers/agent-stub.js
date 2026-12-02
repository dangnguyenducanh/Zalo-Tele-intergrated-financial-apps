import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import recorded from '../fixtures/kie-analyze.json' with { type: 'json' };

// An MSW stub of the agent service's API (docs/07 §7.9.4) on the NODE_ENV=test default of AGENT_URL (config/env.js).
// POST /v1/turn records every call, answers like the real service, and refuses a second request with the same
// (userId, requestId) as 409 DUPLICATE, because only the agent deduplicates. A test changes what it answers with
// `stub.handler = (body) => HttpResponse | object`, or makes it fail with `stub.busy()`, `stub.down()`. GET /health (T64: the drawer asks
// whether the agent has a key for the model, docs/02 §2.15.2) answers `stub.health()`, an object or a Response, and counts its calls in `stub.healthCalls`.
// POST /v1/receipt (T72: every receipt photo is read there) records its calls in `stub.receiptCalls` and answers `stub.receiptHandler(body)`,
// the clean read of receiptAnswer() unless a test changes it; `stub.receiptBusy()` and `stub.receiptDown()` make it fail.
// Any other host is a test bug: it throws, as in the bot tests (BUG-002).
export const AGENT_URL = 'http://agent.test';
export const AGENT_SECRET = 'test-agent-secret';

export const turnAnswer = (extra = {}) => ({
  route: 'rules',
  lang: 'vi', // the language the answer is in (docs/02 §2.14.1); a test that wants another says so
  text: 'Chi tiêu tháng này: 1.000.000 ₫',
  facts: [{ id: 'f1', label: 'Chi tiêu 11/2026', display: '1.000.000 ₫' }],
  sources: ['Nguồn: Tổng thu chi 11/2026'],
  followups: ['Còn tháng trước?'],
  steps: ['ingress', 'save_turn'],
  timingsMs: [{ node: 'ingress', ms: 1 }],
  ...extra,
});

// The agent's clean read of the photo that fixtures/kie-analyze.json recorded (docs/04 §4.11 "The shapes of /v1/receipt"): 116.000 ₫, 6 items that add up.
export const receiptAnswer = (extra = {}) => ({
  total: 116_000,
  merchant: recorded.fields.merchant,
  date: recorded.fields.date,
  items: recorded.line_items.map((item) => ({ name: item.name, quantity: item.quantity, unitPrice: item.unit_price, amount: item.amount })),
  currency: 'VND',
  confidence: 0.9,
  reconciliation: { isConsistent: true },
  model: 'claude-haiku-5-5',
  ms: 7466,
  ...extra,
});

// `haiku` (docs/02 §2.15.2): ok | not_configured; a healthy agent has its key (ok), which is what a test gets unless it says `haiku: 'not_configured'`.
export const healthAnswer = (extra = {}) => ({ embedder: 'ok', model: 'claude-haiku-5-5', haiku: 'ok', ...extra });

const error = (status, code) => HttpResponse.json({ error: { code, message: code } }, { status });

export function createAgentStub() {
  const calls = []; // { authorization, body } of every /v1/turn request, duplicates included
  const receiptCalls = []; // the same for every /v1/receipt request
  const seen = new Set();
  const stub = {
    calls,
    receiptCalls,
    healthCalls: 0,
    health: () => healthAnswer(),
    handler: () => turnAnswer(),
    busy: () => (stub.handler = () => error(503, 'AGENT_BUSY')),
    down: () => (stub.handler = () => error(500, 'INTERNAL')),
    receiptHandler: () => receiptAnswer(),
    receiptBusy: () => (stub.receiptHandler = () => error(503, 'AGENT_BUSY')),
    receiptDown: () => (stub.receiptHandler = () => error(500, 'INTERNAL')),
  };
  const turnRoute = http.post(`${AGENT_URL}/v1/turn`, async ({ request }) => {
    const body = await request.json();
    calls.push({ authorization: request.headers.get('authorization'), body });
    const key = `${body.userId}:${body.requestId}`;
    if (seen.has(key)) return error(409, 'DUPLICATE'); // checked and set in one synchronous step: two at once cannot both pass
    seen.add(key);
    const answer = await stub.handler(body);
    return answer instanceof Response ? answer : HttpResponse.json(answer);
  });
  const receiptRoute = http.post(`${AGENT_URL}/v1/receipt`, async ({ request }) => {
    const body = await request.json();
    receiptCalls.push({ authorization: request.headers.get('authorization'), body });
    const answer = await stub.receiptHandler(body);
    return answer instanceof Response ? answer : HttpResponse.json(answer);
  });
  const healthRoute = http.get(`${AGENT_URL}/health`, async () => {
    stub.healthCalls += 1;
    const answer = await stub.health();
    return answer instanceof Response ? answer : HttpResponse.json(answer);
  });
  const server = setupServer(turnRoute, receiptRoute, healthRoute);
  return Object.assign(stub, {
    // The route itself, for a test file that already runs its own MSW server (the bot tests stub Telegram and Zalo too).
    route: turnRoute,
    receiptRoute,
    healthRoute,
    listen: () =>
      server.listen({
        // Supertest talks to the app on 127.0.0.1; any other unmocked host is a test bug.
        onUnhandledFrame: ({ frame }) => {
          const { hostname } = new URL(frame.data.request.url);
          if (hostname !== '127.0.0.1' && hostname !== 'localhost') throw new Error(`unmocked request to ${hostname}`);
        },
      }),
    // Between tests: the recorded calls, the remembered requestIds and the answer go back to the start.
    reset: () => {
      calls.length = 0;
      receiptCalls.length = 0;
      seen.clear();
      stub.handler = () => turnAnswer();
      stub.receiptHandler = () => receiptAnswer();
      stub.health = () => healthAnswer();
      stub.healthCalls = 0;
      server.resetHandlers();
    },
    close: () => server.close(),
    use: (...handlers) => server.use(...handlers),
  });
}
