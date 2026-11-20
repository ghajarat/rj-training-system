// /api/notifications — the signed-in user's own notifications (Phase 9).
// Every role (Trainee, Trainer, Admin).
//
//   GET   /api/notifications            ?status=all|unread&page=&pageSize=
//                                        → { unreadCount, notifications, pagination }
//   PATCH /api/notifications/:id        { isRead }  → { notification, unreadCount }
//   POST  /api/notifications/read-all   → { updated, unreadCount: 0 }
//
// "Only my own" is structural, as in /api/me: every query is filtered by
// req.user.id. Someone else's notification answers 404, the same as one that
// does not exist, so ids cannot be probed. Notifications are created by the
// server (services/notifications.js), never through this API.
const express = require('express');
const db = require('../db');
const HttpError = require('../utils/httpError');
const { authenticate, authorize } = require('../middleware/auth');
const { toNotificationDto, unreadCount } = require('../services/notifications');
const { requireUuid, parsePagination, paginationDto } = require('../utils/validate');

const router = express.Router();

router.use(authenticate, authorize('Trainee', 'Trainer', 'Admin'));

const SELECT = `
  SELECT notif_id, message, link, is_read, created_at
    FROM notifications`;

// GET /api/notifications  — newest first. The bell asks for pageSize=8.
router.get('/', async (req, res) => {
  const q = req.query;
  const status = q.status === undefined ? 'all' : String(q.status);
  if (!['all', 'unread'].includes(status)) {
    throw new HttpError(400, 'VALIDATION', 'status must be "all" or "unread".');
  }
  const paging = parsePagination(q, { defaultSize: 20, maxSize: 50 });
  const filter = status === 'unread' ? 'user_id = $1 AND NOT is_read' : 'user_id = $1';

  const count = await db.query(
    `SELECT COUNT(*)::int AS matched,
            COUNT(*) FILTER (WHERE NOT is_read)::int AS unread
       FROM notifications WHERE user_id = $1`,
    [req.user.id]);
  const page = await db.query(
    `${SELECT} WHERE ${filter}
      ORDER BY created_at DESC, notif_id
      LIMIT $2 OFFSET $3`,
    [req.user.id, paging.pageSize, paging.offset]);

  const { matched, unread } = count.rows[0];
  res.json({
    unreadCount: unread,
    notifications: page.rows.map(toNotificationDto),
    pagination: paginationDto(paging, status === 'unread' ? unread : matched),
  });
});

// POST /api/notifications/read-all  — marks every one of mine as read.
// Declared before /:id so "read-all" is never taken for an id.
router.post('/read-all', async (req, res) => {
  const { rowCount } = await db.query(
    'UPDATE notifications SET is_read = TRUE WHERE user_id = $1 AND NOT is_read', [req.user.id]);
  res.json({ updated: rowCount, unreadCount: 0 });
});

// PATCH /api/notifications/:id   { isRead: true | false }
router.patch('/:id', async (req, res) => {
  const id = requireUuid(req.params.id, 'notification id');
  const isRead = (req.body || {}).isRead;
  if (typeof isRead !== 'boolean') {
    throw new HttpError(400, 'VALIDATION', 'isRead must be true or false.');
  }

  const { rows } = await db.query(
    `UPDATE notifications SET is_read = $3
      WHERE notif_id = $1 AND user_id = $2
      RETURNING notif_id, message, link, is_read, created_at`,
    [id, req.user.id, isRead]);
  if (!rows[0]) throw new HttpError(404, 'NOTIFICATION_NOT_FOUND', 'That notification does not exist.');

  res.json({ notification: toNotificationDto(rows[0]), unreadCount: await unreadCount(req.user.id) });
});

module.exports = router;
