import { Router, type Request } from 'express';
import {
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from '../services/notifications.js';

const router = Router();

function monthParam(req: Request): string {
  return typeof req.query.year_month === 'string' && /^\d{4}-\d{2}$/.test(req.query.year_month)
    ? req.query.year_month
    : new Date().toISOString().slice(0, 7);
}

router.get('/notifications', async (req, res) => {
  const data = await listNotifications(req.user!.id, monthParam(req));
  res.json(data);
});

router.post('/notifications/read-all', async (req, res) => {
  const updated = await markAllNotificationsRead(req.user!.id);
  res.json({ ok: true, updated });
});

router.post('/notifications/:id/read', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Dados inválidos.' });
  const ok = await markNotificationRead(req.user!.id, id);
  if (!ok) return res.status(404).json({ error: 'Notificação não encontrada.' });
  res.json({ ok: true });
});

export default router;
