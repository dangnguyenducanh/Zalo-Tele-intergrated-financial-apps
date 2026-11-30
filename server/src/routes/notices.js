import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { latestNotice, markSeen } from '../services/notices.js';

const router = Router();
router.use(requireAuth);

router.get('/latest', async (req, res) => {
  res.json(await latestNotice(req.user.id)); // a notice, or null
});

router.post('/:id/seen', async (req, res) => {
  await markSeen(req.user.id, req.params.id); // malformed id → CastError → 400
  res.sendStatus(204);
});

export default router;
