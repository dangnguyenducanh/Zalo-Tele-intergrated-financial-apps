import { Router } from 'express';
import mongoose from 'mongoose';
import { connectDb } from '../config/db.js';
import { agentHealthRateLimit } from '../middleware/rateLimit.js';
import { agentHealth } from '../services/agent.js';

const router = Router();

// GET /api/health → 200 {status:'ok', db:'up'} when MongoDB answers a ping, otherwise 503.
router.get('/', async (req, res) => {
  try {
    await connectDb();
    await mongoose.connection.db.admin().ping();
    res.json({ status: 'ok', db: 'up' });
  } catch (err) {
    console.error(`${req.id} health check: database unreachable: ${err.message}`);
    res.status(503).json({ status: 'error', db: 'down' });
  }
});

// GET /api/health/agent → {agent: ok|down, vllm: ok|down|unknown}, or {agent: 'not_configured'} (docs/04 §4.4, docs/02 §2.13.5). Public, with its own limit, and no database: `monitor` on the GPU host
// calls it every minute to see the agent the way users reach it (through the tunnel and the AGENT_URL Vercel holds). Only the two words leave: no detail, no URL, no secret.
router.get('/agent', agentHealthRateLimit, async (req, res) => {
  res.json(await agentHealth());
});

export default router;
