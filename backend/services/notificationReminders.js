// Due-date reminders (Phase 9). Runs on server start and every 10 minutes,
// next to the sentiment sweep (server.js).
//
// For every active trainee and every plan of theirs that has courses and is
// not completed:
//   due within DUE_SOON_DAYS (today included)  → "due in N days"
//   due date passed                            → "is overdue"
//
// Each reminder has an event key that includes the due date, so it is sent
// once per plan and due date. If a trainer moves the due date, the trainee
// is reminded about the new one.
//
// Kept apart from services/notifications.js because it reads progress
// (services/progress.js), which itself uses notifications.js.
const db = require('../db');
const { PROGRESS_CTE } = require('./progress');
const notifications = require('./notifications');

const DUE_SOON_DAYS = 7;

let running = null;

function dueSoonMessage(planName, daysLeft, dueDate) {
  if (daysLeft === 0) return `"${planName}" is due today. Finish its remaining courses to stay on track.`;
  const days = daysLeft === 1 ? '1 day' : `${daysLeft} days`;
  return `"${planName}" is due in ${days}, on ${notifications.formatDay(dueDate)}.`;
}

async function sweep() {
  // PROGRESS_CTE already leaves out deactivated trainees.
  const { rows } = await db.query(
    `WITH ${PROGRESS_CTE}
     SELECT ap.trainee_id, ap.plan_id, tp.plan_name,
            to_char(ap.end_date, 'YYYY-MM-DD') AS due_date,
            (ap.end_date - CURRENT_DATE) AS days_left
       FROM ap
       JOIN training_plans tp ON tp.plan_id = ap.plan_id
      WHERE ap.total_courses > 0
        AND ap.status <> 'completed'
        AND ap.end_date <= CURRENT_DATE + $1::int`,
    [DUE_SOON_DAYS]);

  let sent = 0;
  for (const r of rows) {
    const overdue = r.days_left < 0;
    const wrote = await notifications.notify(db, {
      userId: r.trainee_id,
      message: overdue
        ? `"${r.plan_name}" is overdue. It was due on ${notifications.formatDay(r.due_date)}.`
        : dueSoonMessage(r.plan_name, r.days_left, r.due_date),
      link: notifications.links.myPlan(r.plan_id),
      eventKey: `${overdue ? 'plan-overdue' : 'plan-due-soon'}:${r.plan_id}:${r.due_date}`,
    });
    if (wrote) sent += 1;
  }
  return sent;
}

// One sweep at a time; a call while one is running waits for that one.
// Never throws: a failure is logged and the next run tries again.
function sendDueReminders() {
  if (!running) {
    running = sweep()
      .catch((err) => { console.error('Due-date reminders failed:', err.message); return 0; })
      .finally(() => { running = null; });
  }
  return running;
}

module.exports = { sendDueReminders, DUE_SOON_DAYS };
