import { Router } from 'express';
import { env } from '../config/env.js';
import { runDaily } from '../services/cron.js';
import { AppError } from '../utils/AppError.js';
import { sameSecret } from './webhooks.js';

// GET /api/cron/daily (docs/04 §4.11): Vercel's cron job sends "Authorization: Bearer <CRON_SECRET>". No JWT. With CRON_SECRET unset,
// sameSecret() refuses everything, so a deploy without it is safe: the cron gets 401 and nothing is sent.
const router = Router();

router.get('/daily', async (req, res) => {
  const bearer = /^Bearer (\S+)$/.exec(req.get('Authorization') ?? '')?.[1];
  if (!sameSecret(bearer, env.CRON_SECRET)) throw new AppError(401, 'UNAUTHENTICATED', 'Bad cron secret');
  res.json(await runDaily());
});

export default router;
