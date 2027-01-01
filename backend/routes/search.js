// Phase 12: the top-bar search (GP1 Table 32 "Top Bar: Breadcrumbs, search,
// notifications, user pill"; the design's "Search courses, documents, people").
//
//   GET /api/search?q=<2–100 chars>  →  { query, results: { courses, plans, documents, people } }
//
// Any signed-in user, but each role searches only what it may already see:
//   - Trainee: courses and plans from their own assignments, ready SOPs.
//   - Trainer: every course and plan, ready SOPs, active trainees.
//   - Admin:   the same, and people of every role (User Management).
// At most RESULTS_PER_GROUP per group; the page the result opens is decided by
// the frontend from the ids returned here.
const express = require('express');
const db = require('../db');
const HttpError = require('../utils/httpError');
const { authenticate } = require('../middleware/auth');
const { likePattern } = require('../utils/validate');

const router = express.Router();
const RESULTS_PER_GROUP = 5;

router.use(authenticate);

router.get('/', async (req, res) => {
  const q = String(req.query.q ?? '').trim();
  if (q.length < 2 || q.length > 100) {
    throw new HttpError(400, 'VALIDATION', 'Type between 2 and 100 characters to search.');
  }
  const pattern = likePattern(q);
  const { id: userId, role } = req.user;
  const isTrainee = role === 'Trainee';

  // Trainee: only plans assigned to them (a draft plan is never assigned).
  const myPlansOnly = isTrainee
    ? 'AND tp.plan_id IN (SELECT plan_id FROM plan_assignments WHERE trainee_id = $3)'
    : '';
  const params = isTrainee ? [pattern, RESULTS_PER_GROUP, userId] : [pattern, RESULTS_PER_GROUP];

  const courses = db.query(
    `SELECT c.course_id AS id, c.course_name AS name, tp.plan_id AS "planId", tp.plan_name AS "planName"
       FROM courses c JOIN training_plans tp ON tp.plan_id = c.plan_id
      WHERE c.course_name ILIKE $1 ${myPlansOnly}
      ORDER BY c.course_name
      LIMIT $2`, params);

  const plans = db.query(
    `SELECT tp.plan_id AS id, tp.plan_name AS name, tp.end_date AS "dueDate", tp.status
       FROM training_plans tp
      WHERE (tp.plan_name ILIKE $1 OR tp.description ILIKE $1) ${myPlansOnly}
      ORDER BY tp.plan_name
      LIMIT $2`, params);

  // SOPs anyone may open from a citation (GET /api/documents/:id/file).
  const documents = db.query(
    `SELECT doc_id AS id, doc_name AS title
       FROM documents
      WHERE status = 'ready' AND doc_name ILIKE $1
      ORDER BY doc_name
      LIMIT $2`, [pattern, RESULTS_PER_GROUP]);

  // People: Trainers see active trainees (My Trainees); Admins see everyone.
  let people = Promise.resolve({ rows: [] });
  if (!isTrainee) {
    const traineesOnly = role === 'Trainer' ? "AND r.role_name = 'Trainee' AND u.is_active" : '';
    people = db.query(
      `SELECT u.user_id AS id, u.full_name AS name, u.email, r.role_name AS role,
              d.dept_name AS department, u.is_active AS "isActive"
         FROM users u
         JOIN roles r ON r.role_id = u.role_id
         LEFT JOIN departments d ON d.dept_id = u.dept_id
        WHERE (u.full_name ILIKE $1 OR u.email ILIKE $1) ${traineesOnly}
        ORDER BY u.full_name
        LIMIT $2`, [pattern, RESULTS_PER_GROUP]);
  }

  const [c, p, d, u] = await Promise.all([courses, plans, documents, people]);
  res.json({
    query: q,
    results: { courses: c.rows, plans: p.rows, documents: d.rows, people: u.rows },
  });
});

module.exports = router;
