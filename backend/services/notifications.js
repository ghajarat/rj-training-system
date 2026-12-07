// In-app notifications (Phase 9). GP1 Table 29, plus created_at, link and
// event_key from migration 005.
//
// Every notification is written with the SAME client as the change that
// causes it, so the two commit or roll back together: there is never a
// "You have been assigned" for an assignment that failed.
//
//   await notifications.notify(client, { userId, message, link, eventKey });
//
// Rules that apply to every notification:
//   - Only active users get one (a deactivated account is skipped, FR19).
//   - link is a path inside the app ('/plans/<id>'), never an outside URL.
//   - eventKey names a one-off event ('plan-completed:<planId>'). A second
//     notify with the same (user, eventKey) inserts nothing, so a job that
//     runs every 10 minutes cannot send the same reminder twice.
//   - Messages never contain feedback comments or chat text: only names,
//     dates and star ratings.
const db = require('../db');

const LINK_MAX = 300;
const MESSAGE_MAX = 500;

// Same rule as the CHECK constraint in migration 005: one leading slash
// (a second one, '//evil.com', would be another site).
function isAppLink(link) {
  return typeof link === 'string' && link.startsWith('/') && !link.startsWith('//') && link.length <= LINK_MAX;
}

// '2026-12-04' → '4 Dec 2026'. Fixed English format, not the server's locale.
function formatDay(isoDate) {
  const [y, m, d] = String(isoDate).slice(0, 10).split('-').map(Number);
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1];
  return `${d} ${month} ${y}`;
}

// Returns true when a row was written (false: inactive user or duplicate event).
async function notify(queryable, { userId, message, link = null, eventKey = null }) {
  if (!message) throw new Error('A notification needs a message.');
  if (link !== null && !isAppLink(link)) throw new Error(`Notification link must be an app path: ${link}`);
  const { rowCount } = await (queryable || db).query(
    `INSERT INTO notifications (user_id, message, link, event_key)
     SELECT user_id, $2, $3, $4 FROM users WHERE user_id = $1 AND is_active
     ON CONFLICT (user_id, event_key) DO NOTHING`,
    [userId, String(message).slice(0, MESSAGE_MAX), link, eventKey]);
  return rowCount > 0;
}

// Where each kind of notification points. Kept together so the frontend
// routes they depend on are easy to check (frontend/src/App.jsx).
const links = {
  myPlan: planId => `/materials?plan=${planId}`,                  // Trainee: My Materials
  myCourse: courseId => `/materials?course=${courseId}`,          // Trainee: opens the course (Phase 12)
  plan: planId => `/plans/${planId}`,                             // Trainer/Admin: Plan detail
  sopLibrary: () => '/admin/sop-library',
};

// ---------------------------------------------------------------------
// Events. Each takes the transaction's client.
// ---------------------------------------------------------------------

// FR8: a trainee was assigned a plan (one call per newly assigned trainee).
function planAssigned(client, { traineeId, plan }) {
  return notify(client, {
    userId: traineeId,
    message: `You have been assigned "${plan.plan_name}". It is due on ${formatDay(plan.due_date)}.`,
    link: links.myPlan(plan.plan_id),
  });
}

// FR7: a course was added to a plan. Every trainee on it hears about it.
async function courseAdded(client, { plan, courseName }) {
  const { rows } = await client.query(
    'SELECT trainee_id FROM plan_assignments WHERE plan_id = $1', [plan.plan_id]);
  for (const r of rows) {
    await notify(client, {
      userId: r.trainee_id,
      message: `A new course, "${courseName}", was added to "${plan.plan_name}".`,
      link: links.myPlan(plan.plan_id),
    });
  }
}

// FR5: these trainees have just finished every course of the plan.
// Called by syncAssignmentStatus, which sees the status change. The trainee
// and the plan's creator are told once (event keys): moving a course back
// and finishing it again does not repeat the congratulations.
async function plansCompleted(client, planId, traineeIds) {
  if (traineeIds.length === 0) return;
  const { rows } = await client.query(
    `SELECT tp.plan_id, tp.plan_name, tp.created_by, u.user_id AS trainee_id, u.full_name
       FROM training_plans tp
       JOIN users u ON u.user_id = ANY($2::uuid[])
      WHERE tp.plan_id = $1`,
    [planId, traineeIds]);
  for (const r of rows) {
    await notify(client, {
      userId: r.trainee_id,
      message: `Well done! You completed every course in "${r.plan_name}".`,
      link: links.myPlan(r.plan_id),
      eventKey: `plan-completed:${r.plan_id}`,
    });
    await notify(client, {
      userId: r.created_by,
      message: `${r.full_name} completed "${r.plan_name}".`,
      link: links.plan(r.plan_id),
      eventKey: `trainee-completed:${r.plan_id}:${r.trainee_id}`,
    });
  }
}

// FR6: a low rating (1 or 2 stars) goes to the trainer who made the plan,
// so a course that is landing badly is noticed early. The comment is NOT
// included. Same trainee, course and rating again → no repeat.
const LOW_RATING = 2;

async function feedbackSaved(client, { traineeName, traineeId, courseId, rating }) {
  if (rating > LOW_RATING) return;
  const { rows: [c] } = await client.query(
    `SELECT c.course_name, tp.plan_id, tp.created_by
       FROM courses c JOIN training_plans tp ON tp.plan_id = c.plan_id
      WHERE c.course_id = $1`,
    [courseId]);
  if (!c) return;
  await notify(client, {
    userId: c.created_by,
    message: `${traineeName} rated "${c.course_name}" ${rating} out of 5 stars.`,
    link: links.plan(c.plan_id),
    eventKey: `low-rating:${courseId}:${traineeId}:${rating}`,
  });
}

// FR13: indexing of an SOP finished (ready) or failed.
function sopIndexed(client, { userId, title, ok, reason }) {
  return notify(client, {
    userId,
    message: ok
      ? `"${title}" is indexed. The AI Assistant can now answer from it.`
      : `"${title}" could not be indexed: ${reason}`,
    link: links.sopLibrary(),
  });
}

// ---------------------------------------------------------------------
// Reading (routes/notifications.js). Always scoped to one user.
// ---------------------------------------------------------------------

function toNotificationDto(row) {
  return {
    id: row.notif_id,
    message: row.message,
    link: row.link,
    isRead: row.is_read,
    createdAt: row.created_at,
  };
}

async function unreadCount(userId, queryable = db) {
  const { rows } = await queryable.query(
    'SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = $1 AND NOT is_read', [userId]);
  return rows[0].n;
}

module.exports = {
  notify, isAppLink, formatDay, links, LOW_RATING,
  planAssigned, courseAdded, plansCompleted, feedbackSaved, sopIndexed,
  toNotificationDto, unreadCount,
};
