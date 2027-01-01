// Phase 8 (FR17): training reports that Trainers and Admins generate and
// export as PDF (and CSV for spreadsheets).
//
// Every report is built the same way, by a function in REPORTS below, into
// one plain shape that the preview screen, the PDF writer and the CSV writer
// all read. So the three can never disagree:
//
//   {
//     id, title, description,
//     generatedAt,                       ISO time
//     filters: [{ label, value }],       the filters applied, in words
//     summary: [{ label, value, type }], headline figures
//     sections: [{ title, columns: [{ key, label, type }], rows, empty }],
//     notes: [string],                   definitions and assumptions
//   }
//
// Column `type` tells the writers how to show a value:
//   text | int | pct | date | datetime | rating | money | score | change | status
//   (score = signed number, change = signed percentage)
//
// The numbers come from the same SQL as the dashboards (services/progress.js
// and services/analytics.js), so a report matches what the screens show.
// Deactivated users are left out, like everywhere else (except the Admin's
// User Activity report, which is about accounts). Reports are read-only.
//
// Phase 12 lines the catalogue up with GP1 Table 31: Trainee Progress,
// Knowledge Gap, User Activity and System Health reports were added, the
// Plan summary gained a per-course section (Training Completion Report),
// Feedback a date range and ROI a department filter. Each report says which
// roles may run it (roles); the last two are for Admins only, as in Table 31.
const db = require('../db');
const HttpError = require('../utils/httpError');
const { requireUuid, isDate } = require('../utils/validate');
const { PROGRESS_CTE, PLAN_STATS_CTE, COURSE_STATUS_SQL } = require('./progress');
const analytics = require('./analytics');
const roiModel = require('./roiModel');
const lessons = require('./lessons');
const systemHealth = require('./systemHealth');

const STATUSES = ['not_started', 'in_progress', 'overdue', 'completed'];
const STATUS_LABELS = {
  not_started: 'Not started', in_progress: 'In progress', overdue: 'Overdue', completed: 'Completed',
};
const AI_DEFAULT_DAYS = 30;
const AI_MAX_DAYS = 366;
const GAP_DEFAULT_DAYS = 90;          // Phase 12: knowledge gap report
const ROLES = ['Trainee', 'Trainer', 'Admin'];
const STAFF = ['Trainer', 'Admin'];
const ADMIN_ONLY = ['Admin'];
const COURSE_STATUS_LABELS = {
  not_started: 'Not started', started: 'Started', in_progress: 'In progress', completed: 'Completed',
};

// ---------------------------------------------------------------------
// Filters. Each report lists the ones it accepts; anything else in the
// query string is ignored. Every filter is checked, and ids must exist, so
// the report's header can name what was filtered.
// ---------------------------------------------------------------------

async function readPlan(value) {
  const id = requireUuid(value, 'plan id');
  const { rows } = await db.query('SELECT plan_name FROM training_plans WHERE plan_id = $1', [id]);
  if (!rows[0]) throw new HttpError(404, 'PLAN_NOT_FOUND', 'That training plan does not exist.');
  return { id, label: rows[0].plan_name };
}

async function readDepartment(value) {
  const id = requireUuid(value, 'department id');
  const { rows } = await db.query('SELECT dept_name FROM departments WHERE dept_id = $1', [id]);
  if (!rows[0]) throw new HttpError(404, 'DEPARTMENT_NOT_FOUND', 'That department does not exist.');
  return { id, label: rows[0].dept_name };
}

function readStatus(value) {
  if (!STATUSES.includes(value)) {
    throw new HttpError(400, 'VALIDATION', `status must be one of: ${STATUSES.join(', ')}.`);
  }
  return { id: value, label: STATUS_LABELS[value] };
}

async function readTrainee(value) {
  const id = requireUuid(value, 'trainee id');
  const { rows } = await db.query(
    `SELECT u.full_name FROM users u JOIN roles r ON r.role_id = u.role_id
      WHERE u.user_id = $1 AND r.role_name = 'Trainee' AND u.is_active`, [id]);
  if (!rows[0]) throw new HttpError(404, 'TRAINEE_NOT_FOUND', 'That trainee does not exist or is deactivated.');
  return { id, label: rows[0].full_name };
}

function readRole(value) {
  if (!ROLES.includes(value)) {
    throw new HttpError(400, 'VALIDATION', `role must be one of: ${ROLES.join(', ')}.`);
  }
  return { id: value, label: value };
}

function readDate(value, name) {
  if (!isDate(value)) throw new HttpError(400, 'VALIDATION', `${name} must be a date in YYYY-MM-DD form.`);
  return value;
}

const isoDay = d => d.toISOString().slice(0, 10);

// from/to: default the last defaultDays days (30), at most a year.
function readPeriod(query, defaultDays = AI_DEFAULT_DAYS) {
  const today = new Date();
  const to = query.to ? readDate(query.to, 'to') : isoDay(today);
  const from = query.from
    ? readDate(query.from, 'from')
    : isoDay(new Date(Date.parse(`${to}T00:00:00Z`) - (defaultDays - 1) * 86400000));
  if (from > to) throw new HttpError(400, 'VALIDATION', 'The start date must be on or before the end date.');
  const days = (Date.parse(to) - Date.parse(from)) / 86400000 + 1;
  if (days > AI_MAX_DAYS) throw new HttpError(400, 'VALIDATION', `The period can be at most ${AI_MAX_DAYS} days.`);
  return { from, to };
}

// Phase 12: from/to that may be left out (no default: all time). Either end
// may be given alone.
function readOptionalPeriod(query) {
  if (!query.from && !query.to) return null;
  const from = query.from ? readDate(query.from, 'from') : null;
  const to = query.to ? readDate(query.to, 'to') : null;
  if (from && to && from > to) throw new HttpError(400, 'VALIDATION', 'The start date must be on or before the end date.');
  return { from, to };
}

function periodFilter(period) {
  if (!period) return null;
  let value = `${period.from} to ${period.to}`;
  if (!period.to) value = `From ${period.from}`;
  if (!period.from) value = `Up to ${period.to}`;
  return { label: 'Period', value };
}

const pct = (part, total) => (total > 0 ? Math.round((part / total) * 100) : null);

// ---------------------------------------------------------------------
// 1. Cohort progress — one row per trainee per plan (FR9 numbers)
// ---------------------------------------------------------------------

async function cohortProgress(query) {
  const plan = query.planId ? await readPlan(query.planId) : null;
  const dept = query.departmentId ? await readDepartment(query.departmentId) : null;
  const status = query.status ? readStatus(query.status) : null;

  const { rows } = await db.query(
    `WITH ${PROGRESS_CTE}
     SELECT u.full_name, u.email, d.dept_name, tp.plan_name,
            to_char(ap.assigned_date, 'YYYY-MM-DD') AS assigned_date,
            to_char(ap.end_date, 'YYYY-MM-DD')      AS due_date,
            ap.completed_courses, ap.total_courses, ap.completion_pct,
            ap.status, ap.overdue, ap.last_activity_at
       FROM ap
       JOIN users u            ON u.user_id = ap.trainee_id
       JOIN training_plans tp  ON tp.plan_id = ap.plan_id
       LEFT JOIN departments d ON d.dept_id = u.dept_id
      WHERE ($1::uuid IS NULL OR ap.plan_id = $1)
        AND ($2::uuid IS NULL OR u.dept_id = $2)
        AND ($3::text IS NULL OR ap.status = $3)
      ORDER BY ap.overdue DESC, d.dept_name NULLS LAST, u.full_name, tp.end_date`,
    [plan?.id ?? null, dept?.id ?? null, status?.id ?? null]);

  const trainees = new Set(rows.map(r => r.email)).size;
  const avg = rows.length ? Math.floor(rows.reduce((s, r) => s + r.completion_pct, 0) / rows.length) : null;

  return {
    filters: [
      plan && { label: 'Plan', value: plan.label },
      dept && { label: 'Department', value: dept.label },
      status && { label: 'Status', value: status.label },
    ],
    summary: [
      { label: 'Trainees', value: trainees, type: 'int' },
      { label: 'Plan assignments', value: rows.length, type: 'int' },
      { label: 'Average completion', value: avg, type: 'pct' },
      { label: 'Completed', value: rows.filter(r => r.status === 'completed').length, type: 'int' },
      { label: 'Overdue', value: rows.filter(r => r.overdue).length, type: 'int' },
    ],
    sections: [{
      title: 'Progress by trainee and plan',
      columns: [
        { key: 'trainee', label: 'Trainee', type: 'text' },
        { key: 'department', label: 'Department', type: 'text' },
        { key: 'plan', label: 'Plan', type: 'text' },
        { key: 'assigned', label: 'Assigned', type: 'date' },
        { key: 'due', label: 'Due', type: 'date' },
        { key: 'courses', label: 'Courses done', type: 'text' },
        { key: 'completion', label: 'Completion', type: 'pct' },
        { key: 'status', label: 'Status', type: 'status' },
        { key: 'lastActivity', label: 'Last activity', type: 'date' },
      ],
      rows: rows.map(r => ({
        trainee: r.full_name,
        department: r.dept_name,
        plan: r.plan_name,
        assigned: r.assigned_date,
        due: r.due_date,
        courses: `${r.completed_courses} / ${r.total_courses}`,
        completion: r.completion_pct,
        status: STATUS_LABELS[r.status],
        lastActivity: r.last_activity_at ? isoDay(r.last_activity_at) : null,
      })),
      empty: 'No plan assignments match these filters.',
    }],
    notes: [
      'Completion is the average of the plan\'s courses for the trainee (a course not opened counts as 0%), rounded down.',
      'Overdue: the plan\'s due date has passed and not every course is complete.',
      'Deactivated users are not included.',
    ],
  };
}

// ---------------------------------------------------------------------
// 2. Plan completion summary — one row per plan
// ---------------------------------------------------------------------

async function planSummary(query) {
  const plan = query.planId ? await readPlan(query.planId) : null;
  const { rows } = await db.query(
    `WITH ${PROGRESS_CTE}, ${PLAN_STATS_CTE},
     plan_courses AS (
       SELECT plan_id, COUNT(*)::int AS courses, COALESCE(SUM(duration), 0)::int AS minutes
         FROM courses GROUP BY plan_id
     ),
     plan_ratings AS (
       SELECT c.plan_id, AVG(f.rating) AS avg_rating, COUNT(*)::int AS ratings
         FROM ${analytics.ACTIVE_FEEDBACK}
         JOIN courses c ON c.course_id = f.course_id
        GROUP BY c.plan_id
     )
     SELECT tp.plan_name, tp.status,
            to_char(tp.start_date, 'YYYY-MM-DD') AS start_date,
            to_char(tp.end_date, 'YYYY-MM-DD')   AS due_date,
            COALESCE(pc.courses, 0) AS courses, COALESCE(pc.minutes, 0) AS minutes,
            COALESCE(ps.assigned_count, 0)    AS assigned,
            COALESCE(ps.completed_count, 0)   AS completed,
            COALESCE(ps.overdue_count, 0)     AS overdue,
            COALESCE(ps.not_started_count, 0) AS not_started,
            ps.avg_completion, pr.avg_rating
       FROM training_plans tp
       LEFT JOIN plan_stats ps   ON ps.plan_id = tp.plan_id
       LEFT JOIN plan_courses pc ON pc.plan_id = tp.plan_id
       LEFT JOIN plan_ratings pr ON pr.plan_id = tp.plan_id
      WHERE ($1::uuid IS NULL OR tp.plan_id = $1)
      ORDER BY tp.end_date, tp.plan_name`,
    [plan?.id ?? null]);

  // Phase 12 (Table 31 "Training Completion Report"): per course, how many
  // active trainees have it, how many finished it, and the quiz pass rate.
  const { rows: courseRows } = await db.query(
    `WITH enrolled AS (
       SELECT c.course_id, COUNT(pa.trainee_id)::int AS enrolled,
              COUNT(pr.progress_id) FILTER (WHERE pr.completion_pct = 100)::int AS completed
         FROM courses c
         JOIN plan_assignments pa ON pa.plan_id = c.plan_id
         JOIN users u             ON u.user_id = pa.trainee_id AND u.is_active
         LEFT JOIN progress pr    ON pr.course_id = c.course_id AND pr.trainee_id = pa.trainee_id
        GROUP BY c.course_id
     ),
     quiz AS (
       SELECT qa.course_id, COUNT(*)::int AS attempts, COUNT(*) FILTER (WHERE qa.passed)::int AS passed
         FROM quiz_attempts qa JOIN users u ON u.user_id = qa.trainee_id AND u.is_active
        GROUP BY qa.course_id
     )
     SELECT tp.plan_name, c.course_name,
            COALESCE(e.enrolled, 0) AS enrolled, COALESCE(e.completed, 0) AS completed,
            q.attempts, q.passed
       FROM courses c
       JOIN training_plans tp ON tp.plan_id = c.plan_id
       LEFT JOIN enrolled e   ON e.course_id = c.course_id
       LEFT JOIN quiz q       ON q.course_id = c.course_id
      WHERE ($1::uuid IS NULL OR tp.plan_id = $1)
      ORDER BY tp.end_date, tp.plan_name, c.sequence_order`,
    [plan?.id ?? null]);

  const assigned = rows.reduce((s, r) => s + r.assigned, 0);
  const completed = rows.reduce((s, r) => s + r.completed, 0);
  const attempts = courseRows.reduce((s, r) => s + (r.attempts || 0), 0);
  const passed = courseRows.reduce((s, r) => s + (r.passed || 0), 0);

  return {
    filters: [plan && { label: 'Plan', value: plan.label }],
    summary: [
      { label: 'Training plans', value: rows.length, type: 'int' },
      { label: 'Assignments', value: assigned, type: 'int' },
      { label: 'Completed', value: completed, type: 'int' },
      { label: 'Completion rate', value: pct(completed, assigned), type: 'pct' },
      { label: 'Overdue', value: rows.reduce((s, r) => s + r.overdue, 0), type: 'int' },
      { label: 'Quiz pass rate', value: pct(passed, attempts), type: 'pct' },
    ],
    sections: [{
      title: 'Completion by plan',
      columns: [
        { key: 'plan', label: 'Plan', type: 'text' },
        { key: 'state', label: 'State', type: 'text' },
        { key: 'start', label: 'Start', type: 'date' },
        { key: 'due', label: 'Due', type: 'date' },
        { key: 'courses', label: 'Courses', type: 'int' },
        { key: 'hours', label: 'Hours', type: 'text' },
        { key: 'assigned', label: 'Assigned', type: 'int' },
        { key: 'completed', label: 'Completed', type: 'int' },
        { key: 'overdue', label: 'Overdue', type: 'int' },
        { key: 'notStarted', label: 'Not started', type: 'int' },
        { key: 'avgCompletion', label: 'Avg. completion', type: 'pct' },
        { key: 'avgRating', label: 'Avg. rating', type: 'rating' },
      ],
      rows: rows.map(r => ({
        plan: r.plan_name,
        state: r.status === 'draft' ? 'Draft' : 'Published',
        start: r.start_date,
        due: r.due_date,
        courses: r.courses,
        hours: (r.minutes / 60).toFixed(1),
        assigned: r.assigned,
        completed: r.completed,
        overdue: r.overdue,
        notStarted: r.not_started,
        avgCompletion: r.avg_completion,
        avgRating: analytics.round1(r.avg_rating),
      })),
      empty: 'There are no training plans yet.',
    }, {
      title: 'Completion by course',
      columns: [
        { key: 'plan', label: 'Plan', type: 'text' },
        { key: 'course', label: 'Course', type: 'text' },
        { key: 'enrolled', label: 'Enrolled', type: 'int' },
        { key: 'completed', label: 'Completed', type: 'int' },
        { key: 'incomplete', label: 'Incomplete', type: 'int' },
        { key: 'completionRate', label: 'Completion rate', type: 'pct' },
        { key: 'attempts', label: 'Quiz attempts', type: 'int' },
        { key: 'passRate', label: 'Pass rate', type: 'pct' },
      ],
      rows: courseRows.map(r => ({
        plan: r.plan_name,
        course: r.course_name,
        enrolled: r.enrolled,
        completed: r.completed,
        incomplete: r.enrolled - r.completed,
        completionRate: pct(r.completed, r.enrolled),
        attempts: r.attempts,
        passRate: r.attempts ? pct(r.passed, r.attempts) : null,
      })),
      empty: 'These plans have no courses yet.',
    }],
    notes: [
      'Completion rate: completed plan assignments out of all plan assignments.',
      'Average completion and ratings count active trainees only.',
      'Pass rate: quiz attempts that reached the pass mark, out of all attempts. Only lessons read in the app have a quiz; other courses show "-".',
      'A draft plan cannot be assigned yet, so it has no trainees.',
    ],
  };
}

// ---------------------------------------------------------------------
// 3. Course feedback and sentiment — one row per course (FR6 data)
// ---------------------------------------------------------------------

// Phase 12: from/to (optional) filter on when the feedback was given
// (feedback.submitted_at, migration 006).
const FEEDBACK_PERIOD_SQL = `
  AND ($4::date IS NULL OR f.submitted_at >= $4::date)
  AND ($5::date IS NULL OR f.submitted_at <  $5::date + 1)`;

async function feedbackReport(query) {
  const plan = query.planId ? await readPlan(query.planId) : null;
  const period = readOptionalPeriod(query);
  const params = [...analytics.SENTIMENT_PARAMS, plan?.id ?? null, period?.from ?? null, period?.to ?? null];

  const { rows } = await db.query(
    `SELECT tp.plan_name, c.course_name, c.sequence_order,
            COUNT(*)::int AS ratings, AVG(f.rating) AS avg_rating,
            COUNT(f.comment)::int AS comments,
            ${analytics.SENTIMENT_COUNTS}
       FROM ${analytics.ACTIVE_FEEDBACK}
       JOIN courses c         ON c.course_id = f.course_id
       JOIN training_plans tp ON tp.plan_id = c.plan_id
      WHERE ($3::uuid IS NULL OR tp.plan_id = $3) ${FEEDBACK_PERIOD_SQL}
      GROUP BY tp.plan_id, c.course_id
      ORDER BY tp.plan_name, c.sequence_order`,
    params);

  const { rows: [all] } = await db.query(
    `SELECT COUNT(*)::int AS ratings, AVG(f.rating) AS avg_rating, ${analytics.SENTIMENT_COUNTS}
       FROM ${analytics.ACTIVE_FEEDBACK}
       JOIN courses c ON c.course_id = f.course_id
      WHERE ($3::uuid IS NULL OR c.plan_id = $3) ${FEEDBACK_PERIOD_SQL}`,
    params);
  const overall = analytics.toSentimentDto(all);

  return {
    filters: [plan && { label: 'Plan', value: plan.label }, periodFilter(period)],
    summary: [
      { label: 'Ratings', value: all.ratings, type: 'int' },
      { label: 'Average rating', value: analytics.round1(all.avg_rating), type: 'rating' },
      { label: 'Positive comments', value: overall.positivePct, type: 'pct' },
      { label: 'Negative comments', value: overall.negativePct, type: 'pct' },
      { label: 'Sentiment score', value: overall.score, type: 'score' },
    ],
    sections: [{
      title: 'Feedback by course',
      columns: [
        { key: 'plan', label: 'Plan', type: 'text' },
        { key: 'course', label: 'Course', type: 'text' },
        { key: 'ratings', label: 'Ratings', type: 'int' },
        { key: 'avgRating', label: 'Avg. rating', type: 'rating' },
        { key: 'comments', label: 'Comments', type: 'int' },
        { key: 'positive', label: 'Positive', type: 'pct' },
        { key: 'neutral', label: 'Neutral', type: 'pct' },
        { key: 'negative', label: 'Negative', type: 'pct' },
        { key: 'score', label: 'Sentiment', type: 'score' },
      ],
      rows: rows.map((r) => {
        const s = analytics.toSentimentDto(r);
        return {
          plan: r.plan_name,
          course: r.course_name,
          ratings: r.ratings,
          avgRating: analytics.round1(r.avg_rating),
          comments: r.comments,
          positive: s.positivePct,
          neutral: s.neutralPct,
          negative: s.negativePct,
          score: s.score,
        };
      }),
      empty: period ? 'No feedback was given in this period.' : 'No feedback has been given yet.',
    }],
    notes: [
      period ? 'Period: when the feedback was last saved.' : null,
      'Sentiment is scored by the AI from the comment text (not the stars), from -1 to +1; '
        + '+0.25 and above is positive, -0.25 and below is negative.',
      'Sentiment score = % positive minus % negative (-100 to +100).',
      overall.pending > 0
        ? `${overall.pending} comment(s) are still waiting for an AI score and are not in the percentages.`
        : null,
      'Comment text is not printed in reports, so trainees can write freely.',
    ],
  };
}

// ---------------------------------------------------------------------
// 4. KPI and ROI — the Analytics & ROI numbers, with the working shown
// ---------------------------------------------------------------------

const num = n => Number(n).toLocaleString('en-US');

async function roiReport(query) {
  const dept = query.departmentId ? await readDepartment(query.departmentId) : null;
  const r = await analytics.roi({ departmentId: dept?.id ?? null });
  const s = r.summary;
  const m = r.model;

  return {
    filters: [dept && { label: 'Department', value: dept.label }],
    summary: [
      { label: 'Training ROI', value: s.roiPct, type: 'pct' },
      { label: `Benefit (${m.currency})`, value: s.benefit, type: 'money' },
      { label: `Cost (${m.currency})`, value: s.cost, type: 'money' },
      { label: `Cost per trainee (${m.currency})`, value: s.costPerTrainee, type: 'money' },
      { label: 'Compliance coverage', value: s.compliance.pct, type: 'pct' },
    ],
    sections: [
      {
        title: 'Operational KPIs (before and after training)',
        columns: [
          { key: 'department', label: 'Department', type: 'text' },
          { key: 'kpi', label: 'KPI', type: 'text' },
          { key: 'before', label: 'Before', type: 'text' },
          { key: 'after', label: 'After', type: 'text' },
          { key: 'change', label: 'Change', type: 'change' },
          { key: 'direction', label: 'Better when', type: 'text' },
          { key: 'units', label: 'Units improved', type: 'text' },
          { key: 'unitValue', label: `Value / unit (${m.currency})`, type: 'money' },
          { key: 'benefit', label: `Benefit (${m.currency})`, type: 'money' },
        ],
        rows: r.kpis.map(k => ({
          department: k.department,
          kpi: k.name,
          before: k.before === null ? null : String(k.before),
          after: k.after === null ? null : String(k.after),
          change: k.changePct,
          direction: k.lowerIsBetter === null ? 'Not valued' : (k.lowerIsBetter ? 'Lower' : 'Higher'),
          units: k.unitsImproved === null ? null : String(k.unitsImproved),
          unitValue: k.unitValue,
          benefit: k.benefit,
        })),
        empty: 'No KPIs have been recorded.',
      },
      {
        title: 'How ROI is calculated',
        columns: [
          { key: 'item', label: 'Item', type: 'text' },
          { key: 'value', label: 'Value', type: 'text' },
        ],
        rows: [
          { item: 'Training hours completed', value: num(s.trainingHours) },
          { item: `Cost per training hour (${m.currency})`, value: num(m.costPerTrainingHour) },
          { item: `Training cost (${m.currency})`, value: num(m.trainingCost) },
          { item: 'Trainees in training', value: num(s.traineesInTraining) },
          { item: `Platform cost per trainee (${m.currency})`, value: num(m.platformCostPerTrainee) },
          { item: `Platform cost (${m.currency})`, value: num(m.platformCost) },
          { item: `Total cost (${m.currency})`, value: num(s.cost) },
          { item: `Benefit from KPIs (${m.currency})`, value: num(s.benefit) },
          { item: 'ROI = (benefit - cost) / cost', value: s.roiPct === null ? '-' : `${s.roiPct}%` },
          {
            item: 'Time to competency (average days)',
            value: s.timeToCompetency.avgDays === null
              ? '-'
              : `${s.timeToCompetency.avgDays} (target ${s.timeToCompetency.targetDays}, ${s.timeToCompetency.completedPlans} completed plans)`,
          },
          { item: 'Compliance coverage', value: `${s.compliance.compliant} of ${s.compliance.total} trainees have no overdue plan` },
        ],
        empty: '',
      },
      {
        title: 'Feedback by plan',
        columns: [
          { key: 'plan', label: 'Plan', type: 'text' },
          { key: 'ratings', label: 'Ratings', type: 'int' },
          { key: 'avgRating', label: 'Avg. rating', type: 'rating' },
          { key: 'score', label: 'Sentiment', type: 'score' },
        ],
        rows: r.sentimentByPlan.map(p => ({
          plan: p.planName, ratings: p.ratings, avgRating: p.avgRating, score: p.score,
        })),
        empty: 'No feedback has been given yet.',
      },
    ],
    notes: [
      `Money values are demo assumptions (services/roiModel.js), not RJ Finance figures: `
        + `${m.costPerTrainingHour} ${m.currency} per training hour and ${m.platformCostPerTrainee} ${m.currency} `
        + 'platform cost per trainee. Replace them with real figures before using this report for decisions.',
      'A KPI with no value per unit is shown but adds nothing to the benefit.',
      `Time to competency: days from assignment to the last activity on a completed plan (target ${roiModel.COMPETENCY_TARGET_DAYS}).`,
      dept ? 'Department filter: only this department\'s KPIs, trainees, training hours and feedback are counted.' : null,
    ],
  };
}

// ---------------------------------------------------------------------
// 5. AI Assistant usage — counts only, never question text (FR10–FR12)
// ---------------------------------------------------------------------

// Bot replies in the period, from active users. One bot reply = one question.
const BOT_REPLIES = `
  bot AS (
    SELECT m.message_id, m.outcome, m.citations, m.related_course_ids, s.user_id, r.role_name
      FROM chat_messages m
      JOIN chat_sessions s ON s.session_id = m.session_id
      JOIN users u         ON u.user_id = s.user_id AND u.is_active
      JOIN roles r         ON r.role_id = u.role_id
     WHERE m.sender_role = 'bot'
       AND m.created_at >= $1::date
       AND m.created_at <  $2::date + 1
  )`;

async function aiUsage(query) {
  const { from, to } = readPeriod(query);
  const params = [from, to];

  const [byRole, courses, sources] = await Promise.all([
    db.query(
      `WITH ${BOT_REPLIES}
       SELECT r.role_name,
              COUNT(DISTINCT bot.user_id)::int                              AS users,
              COUNT(bot.message_id)::int                                    AS questions,
              COUNT(*) FILTER (WHERE bot.outcome = 'answered')::int         AS answered,
              COUNT(*) FILTER (WHERE bot.outcome = 'not_found')::int        AS not_found,
              COUNT(*) FILTER (WHERE bot.outcome = 'refused')::int          AS refused
         FROM roles r
         LEFT JOIN bot ON bot.role_name = r.role_name
        GROUP BY r.role_name
        ORDER BY CASE r.role_name WHEN 'Trainee' THEN 0 WHEN 'Trainer' THEN 1 ELSE 2 END`,
      params),
    // Courses that trainees' questions were linked to.
    db.query(
      `WITH ${BOT_REPLIES},
       asked AS (
         SELECT user_id, outcome, unnest(related_course_ids) AS course_id
           FROM bot WHERE role_name = 'Trainee'
       )
       SELECT c.course_name, tp.plan_name,
              COUNT(DISTINCT asked.user_id)::int                         AS trainees,
              COUNT(*)::int                                              AS questions,
              COUNT(*) FILTER (WHERE asked.outcome <> 'answered')::int   AS unanswered
         FROM asked
         JOIN courses c         ON c.course_id = asked.course_id
         JOIN training_plans tp ON tp.plan_id = c.plan_id
        GROUP BY c.course_id, tp.plan_id
        ORDER BY questions DESC, trainees DESC, c.course_name
        LIMIT 15`,
      params),
    // The SOPs answers cited most.
    db.query(
      `WITH ${BOT_REPLIES}
       SELECT cite->>'title' AS title, COALESCE(cite->>'section', '') AS section, COUNT(*)::int AS citations
         FROM bot
         CROSS JOIN LATERAL jsonb_array_elements(COALESCE(bot.citations, '[]'::jsonb)) AS cite
        GROUP BY 1, 2
        ORDER BY citations DESC, title, section
        LIMIT 15`,
      params),
  ]);

  const totals = byRole.rows.reduce((t, r) => ({
    users: t.users + r.users,
    questions: t.questions + r.questions,
    answered: t.answered + r.answered,
    notFound: t.notFound + r.not_found,
    refused: t.refused + r.refused,
  }), { users: 0, questions: 0, answered: 0, notFound: 0, refused: 0 });

  return {
    filters: [{ label: 'Period', value: `${from} to ${to}` }],
    summary: [
      { label: 'Questions asked', value: totals.questions, type: 'int' },
      { label: 'People asking', value: totals.users, type: 'int' },
      { label: 'Answered from SOPs', value: pct(totals.answered, totals.questions), type: 'pct' },
      { label: 'Not found in SOPs', value: totals.notFound, type: 'int' },
      { label: 'Refused (safety)', value: totals.refused, type: 'int' },
    ],
    sections: [
      {
        title: 'Questions by role',
        columns: [
          { key: 'role', label: 'Role', type: 'text' },
          { key: 'users', label: 'People', type: 'int' },
          { key: 'questions', label: 'Questions', type: 'int' },
          { key: 'answered', label: 'Answered', type: 'int' },
          { key: 'notFound', label: 'Not found', type: 'int' },
          { key: 'refused', label: 'Refused', type: 'int' },
          { key: 'answeredPct', label: 'Answered %', type: 'pct' },
        ],
        rows: byRole.rows.map(r => ({
          role: r.role_name,
          users: r.users,
          questions: r.questions,
          answered: r.answered,
          notFound: r.not_found,
          refused: r.refused,
          answeredPct: pct(r.answered, r.questions),
        })),
        empty: '',
      },
      {
        title: 'Courses trainees asked about (possible knowledge gaps)',
        columns: [
          { key: 'course', label: 'Course', type: 'text' },
          { key: 'plan', label: 'Plan', type: 'text' },
          { key: 'trainees', label: 'Trainees', type: 'int' },
          { key: 'questions', label: 'Questions', type: 'int' },
          { key: 'unanswered', label: 'Not answered', type: 'int' },
        ],
        rows: courses.rows.map(r => ({
          course: r.course_name, plan: r.plan_name, trainees: r.trainees, questions: r.questions, unanswered: r.unanswered,
        })),
        empty: 'No trainee questions were linked to a course in this period.',
      },
      {
        title: 'Most cited SOPs',
        columns: [
          { key: 'title', label: 'SOP', type: 'text' },
          { key: 'section', label: 'Section', type: 'text' },
          { key: 'citations', label: 'Citations', type: 'int' },
        ],
        rows: sources.rows.map(r => ({ title: r.title, section: r.section || null, citations: r.citations })),
        empty: 'No answers cited an SOP in this period.',
      },
    ],
    notes: [
      'Counts only: the text of questions and answers is never included in reports.',
      'A question is linked to a course when the AI Assistant suggested that course as related.',
      'Not found: the SOP library had nothing relevant, so the assistant did not answer.',
    ],
  };
}

// ---------------------------------------------------------------------
// 6. Trainee progress — one row per trainee per course (Table 31)
// ---------------------------------------------------------------------

async function traineeProgressReport(query) {
  const trainee = query.traineeId ? await readTrainee(query.traineeId) : null;
  const dept = query.departmentId ? await readDepartment(query.departmentId) : null;
  const period = readOptionalPeriod(query);

  const { rows } = await db.query(
    `WITH quiz AS (
       SELECT trainee_id, course_id, MAX(score) AS best_score, MAX(total) AS total,
              BOOL_OR(passed) AS passed, COUNT(*)::int AS attempts
         FROM quiz_attempts GROUP BY trainee_id, course_id
     )
     SELECT u.full_name, d.dept_name, tp.plan_name, c.course_name,
            COALESCE(pr.completion_pct, 0) AS completion_pct,
            ${COURSE_STATUS_SQL} AS course_status, pr.last_accessed,
            q.best_score, q.total, q.passed, q.attempts
       FROM plan_assignments pa
       JOIN users u            ON u.user_id = pa.trainee_id AND u.is_active
       JOIN training_plans tp  ON tp.plan_id = pa.plan_id
       JOIN courses c          ON c.plan_id = pa.plan_id
       LEFT JOIN departments d ON d.dept_id = u.dept_id
       LEFT JOIN progress pr   ON pr.course_id = c.course_id AND pr.trainee_id = pa.trainee_id
       LEFT JOIN quiz q        ON q.course_id = c.course_id AND q.trainee_id = pa.trainee_id
      WHERE ($1::uuid IS NULL OR pa.trainee_id = $1)
        AND ($2::uuid IS NULL OR u.dept_id = $2)
        AND ($3::date IS NULL OR pr.last_accessed >= $3::date)
        AND ($4::date IS NULL OR pr.last_accessed <  $4::date + 1)
      ORDER BY d.dept_name NULLS LAST, u.full_name, tp.end_date, tp.plan_name, c.sequence_order`,
    [trainee?.id ?? null, dept?.id ?? null, period?.from ?? null, period?.to ?? null]);

  const completed = rows.filter(r => r.course_status === 'completed').length;
  const avg = rows.length ? Math.floor(rows.reduce((s, r) => s + r.completion_pct, 0) / rows.length) : null;

  return {
    filters: [
      trainee && { label: 'Trainee', value: trainee.label },
      dept && { label: 'Department', value: dept.label },
      periodFilter(period),
    ],
    summary: [
      { label: 'Trainees', value: new Set(rows.map(r => r.full_name)).size, type: 'int' },
      { label: 'Courses', value: rows.length, type: 'int' },
      { label: 'Completed', value: completed, type: 'int' },
      { label: 'Average completion', value: avg, type: 'pct' },
      { label: 'Quizzes passed', value: rows.filter(r => r.passed).length, type: 'int' },
    ],
    sections: [{
      title: 'Progress by trainee and course',
      columns: [
        { key: 'trainee', label: 'Trainee', type: 'text' },
        { key: 'department', label: 'Department', type: 'text' },
        { key: 'plan', label: 'Plan', type: 'text' },
        { key: 'course', label: 'Course', type: 'text' },
        { key: 'completion', label: 'Completion', type: 'pct' },
        { key: 'status', label: 'Status', type: 'status' },
        { key: 'quiz', label: 'Best quiz score', type: 'text' },
        { key: 'lastActive', label: 'Last active', type: 'date' },
      ],
      rows: rows.map(r => ({
        trainee: r.full_name,
        department: r.dept_name,
        plan: r.plan_name,
        course: r.course_name,
        completion: r.completion_pct,
        status: COURSE_STATUS_LABELS[r.course_status],
        quiz: r.attempts
          ? `${r.best_score} / ${r.total} (${r.passed ? 'passed' : 'not passed'}, ${r.attempts} ${r.attempts === 1 ? 'try' : 'tries'})`
          : null,
        lastActive: r.last_accessed ? isoDay(r.last_accessed) : null,
      })),
      empty: period ? 'No course activity matches these filters in this period.' : 'No course matches these filters.',
    }],
    notes: [
      'One row per course in each plan assigned to the trainee. A course not opened yet shows 0%.',
      'Last active: when the trainee last changed their progress on the course.',
      period ? 'Period: only courses whose last activity falls in it (courses never opened are left out).' : null,
      'Best quiz score: the highest of all attempts. Only lessons read in the app have a quiz.',
      'Deactivated users are not included.',
    ],
  };
}

// ---------------------------------------------------------------------
// 7. Knowledge gaps — the dashboard's gap signals for a period and a
//    department, with a gap score and a suggested action (Table 31, FR16)
// ---------------------------------------------------------------------

// Active trainees, optionally of one department ($3).
const GAP_TRAINEES = `
  gap_trainees AS (
    SELECT u.user_id FROM users u JOIN roles r ON r.role_id = u.role_id
     WHERE u.is_active AND r.role_name = 'Trainee' AND ($3::uuid IS NULL OR u.dept_id = $3)
  )`;
// $1 / $2 = the period's first and last day
const IN_PERIOD = col => `${col} >= $1::date AND ${col} < $2::date + 1`;

function gapAction({ unanswered, failRate, askRate, mostMissed }) {
  const actions = [];
  if (unanswered > 0) actions.push('Add or update an SOP that answers these questions');
  if (failRate !== null && failRate >= analytics.QUIZ_GAP_FAIL_RATE) {
    actions.push(mostMissed?.text
      ? `Revise the lesson part behind the quiz question "${mostMissed.text}"`
      : 'Revise the lesson and its quiz');
  }
  if ((askRate ?? 0) >= 0.15) actions.push('Clarify the course material: many trainees asked about it');
  return actions.length ? actions.join('; ') : 'Keep watching';
}

async function knowledgeGapReport(query) {
  const dept = query.departmentId ? await readDepartment(query.departmentId) : null;
  const { from, to } = readPeriod(query, GAP_DEFAULT_DAYS);
  const params = [from, to, dept?.id ?? null];

  const [{ rows }, { rows: missed }] = await Promise.all([
    db.query(
      `WITH ${GAP_TRAINEES},
       asked AS (
         SELECT s.user_id, m.outcome, unnest(m.related_course_ids) AS course_id
           FROM chat_messages m
           JOIN chat_sessions s  ON s.session_id = m.session_id
           JOIN gap_trainees t   ON t.user_id = s.user_id
          WHERE m.sender_role = 'bot' AND ${IN_PERIOD('m.created_at')}
       ),
       chat AS (
         SELECT course_id, COUNT(DISTINCT user_id)::int AS trainees_asked, COUNT(*)::int AS questions,
                COUNT(*) FILTER (WHERE outcome <> 'answered')::int AS unanswered
           FROM asked GROUP BY course_id
       ),
       quiz AS (
         SELECT qa.course_id, COUNT(*)::int AS attempts, COUNT(*) FILTER (WHERE NOT qa.passed)::int AS failed
           FROM quiz_attempts qa JOIN gap_trainees t ON t.user_id = qa.trainee_id
          WHERE ${IN_PERIOD('qa.submitted_at')}
          GROUP BY qa.course_id
       ),
       assigned AS (
         SELECT c.course_id, COUNT(DISTINCT pa.trainee_id)::int AS assigned
           FROM courses c
           JOIN plan_assignments pa ON pa.plan_id = c.plan_id
           JOIN gap_trainees t      ON t.user_id = pa.trainee_id
          GROUP BY c.course_id
       )
       SELECT c.course_id, c.course_name, c.material_url, tp.plan_name,
              COALESCE(a.assigned, 0) AS assigned,
              COALESCE(ch.trainees_asked, 0) AS trainees_asked, COALESCE(ch.questions, 0) AS questions,
              COALESCE(ch.unanswered, 0) AS unanswered,
              COALESCE(q.attempts, 0) AS attempts, COALESCE(q.failed, 0) AS failed
         FROM courses c
         JOIN training_plans tp ON tp.plan_id = c.plan_id
         LEFT JOIN assigned a   ON a.course_id = c.course_id
         LEFT JOIN chat ch      ON ch.course_id = c.course_id
         LEFT JOIN quiz q       ON q.course_id = c.course_id
        WHERE ch.course_id IS NOT NULL OR q.failed > 0`,
      params),
    db.query(
      `WITH ${GAP_TRAINEES}
       SELECT qa.course_id, q.id AS question_id, COUNT(*)::int AS missed
         FROM quiz_attempts qa
         JOIN gap_trainees t ON t.user_id = qa.trainee_id
         CROSS JOIN LATERAL unnest(qa.wrong_question_ids) AS q(id)
        WHERE ${IN_PERIOD('qa.submitted_at')}
        GROUP BY qa.course_id, q.id
        ORDER BY missed DESC, q.id`,
      params),
  ]);

  const gaps = rows.map((r) => {
    const askRate = r.assigned > 0 ? Math.min(1, r.trainees_asked / r.assigned) : null;
    // Same rule as the dashboard: a fail rate counts once there are enough attempts.
    const failRate = r.attempts >= analytics.QUIZ_GAP_MIN_ATTEMPTS ? r.failed / r.attempts : null;
    const top = missed.find(m => m.course_id === r.course_id);
    const lesson = lessons.find(r.material_url);
    const question = top && lesson ? lesson.questions.find(q => q.id === top.question_id) : null;
    const mostMissed = top ? { text: question ? question.text : top.question_id, missed: top.missed } : null;
    return {
      topic: r.course_name,
      plan: r.plan_name,
      score: Math.min(100, Math.round(100 * Math.max(askRate ?? 0, failRate ?? 0)) + 10 * r.unanswered),
      severity: analytics.gapSeverity(askRate, r.unanswered, failRate),
      traineesAsked: r.trainees_asked,
      askRate: askRate === null ? null : Math.round(askRate * 100),
      unanswered: r.unanswered,
      quizFailRate: r.attempts ? pct(r.failed, r.attempts) : null,
      mostMissed: mostMissed ? `${mostMissed.text} (${mostMissed.missed}x)` : null,
      action: gapAction({ unanswered: r.unanswered, failRate, askRate, mostMissed }),
    };
  }).sort((a, b) => b.score - a.score || a.topic.localeCompare(b.topic));

  const SEVERITY_LABELS = { high: 'High', medium: 'Medium', low: 'Low' };
  return {
    filters: [dept && { label: 'Department', value: dept.label }, { label: 'Period', value: `${from} to ${to}` }],
    summary: [
      { label: 'Topics with signals', value: gaps.length, type: 'int' },
      { label: 'High severity', value: gaps.filter(g => g.severity === 'high').length, type: 'int' },
      { label: 'Questions linked', value: rows.reduce((s, r) => s + r.questions, 0), type: 'int' },
      { label: 'Not answered', value: rows.reduce((s, r) => s + r.unanswered, 0), type: 'int' },
      { label: 'Quiz attempts failed', value: rows.reduce((s, r) => s + r.failed, 0), type: 'int' },
    ],
    sections: [{
      title: 'Knowledge gaps by topic',
      columns: [
        { key: 'topic', label: 'Topic (course)', type: 'text' },
        { key: 'plan', label: 'Plan', type: 'text' },
        { key: 'score', label: 'Gap score', type: 'int' },
        { key: 'severity', label: 'Severity', type: 'status' },
        { key: 'traineesAsked', label: 'Trainees asked', type: 'int' },
        { key: 'askRate', label: 'Ask rate', type: 'pct' },
        { key: 'unanswered', label: 'Not answered', type: 'int' },
        { key: 'quizFailRate', label: 'Quiz fail rate', type: 'pct' },
        { key: 'mostMissed', label: 'Most missed question', type: 'text' },
        { key: 'action', label: 'Recommended action', type: 'text' },
      ],
      rows: gaps.map(g => ({ ...g, severity: SEVERITY_LABELS[g.severity] })),
      empty: 'No AI Assistant questions or failed quizzes point at a course in this period.',
    }],
    notes: [
      'Signals: trainees asking the AI Assistant about a course they are studying, questions the SOPs could not answer, and failed lesson quizzes.',
      'Ask rate: trainees who asked about the course out of the trainees assigned to it.',
      'Gap score (0-100): the higher of the ask rate and the quiz fail rate, plus 10 for each unanswered question. '
        + `A quiz fail rate counts once a course has ${analytics.QUIZ_GAP_MIN_ATTEMPTS} or more attempts.`,
      'Severity uses the same rule as the Trainer Overview card. Question text is never included; the most missed question comes from the lesson itself.',
      `Default period: the last ${GAP_DEFAULT_DAYS} days.`,
    ],
  };
}

// ---------------------------------------------------------------------
// 8. User activity — sign-ins and audited actions per account (Admin)
// ---------------------------------------------------------------------

// 'PLAN_UPDATED' → 'Plan updated'
const actionLabel = a => (a ? a.charAt(0) + a.slice(1).toLowerCase().replace(/_/g, ' ') : null);

async function userActivity(query) {
  const { from, to } = readPeriod(query);
  const role = query.role ? readRole(query.role) : null;

  const { rows } = await db.query(
    `WITH acts AS (
       SELECT a.actor_id,
              COUNT(*) FILTER (WHERE a.action = 'LOGIN')::int                          AS logins,
              COUNT(*) FILTER (WHERE a.action = 'LOGIN_FAILED')::int                   AS failed,
              COUNT(*) FILTER (WHERE a.action NOT IN ('LOGIN', 'LOGIN_FAILED'))::int   AS actions
         FROM audit_logs a
        WHERE ${IN_PERIOD('a.created_at')}
        GROUP BY a.actor_id
     ),
     top_action AS (
       SELECT DISTINCT ON (a.actor_id) a.actor_id, a.action
         FROM audit_logs a
        WHERE ${IN_PERIOD('a.created_at')} AND a.action NOT IN ('LOGIN', 'LOGIN_FAILED')
        GROUP BY a.actor_id, a.action
        ORDER BY a.actor_id, COUNT(*) DESC, a.action
     ),
     last_login AS (
       SELECT actor_id, MAX(created_at) AS at FROM audit_logs WHERE action = 'LOGIN' GROUP BY actor_id
     )
     SELECT u.full_name, u.email, r.role_name, d.dept_name, u.is_active,
            (u.password_hash IS NULL) AS pending,
            COALESCE(acts.logins, 0) AS logins, COALESCE(acts.failed, 0) AS failed,
            COALESCE(acts.actions, 0) AS actions, ta.action AS top_action, ll.at AS last_active
       FROM users u
       JOIN roles r            ON r.role_id = u.role_id
       LEFT JOIN departments d ON d.dept_id = u.dept_id
       LEFT JOIN acts          ON acts.actor_id = u.user_id
       LEFT JOIN top_action ta ON ta.actor_id = u.user_id
       LEFT JOIN last_login ll ON ll.actor_id = u.user_id
      WHERE ($3::text IS NULL OR r.role_name = $3)
      ORDER BY COALESCE(acts.logins, 0) + COALESCE(acts.actions, 0) DESC, u.full_name`,
    [from, to, role?.id ?? null]);

  const statusOf = r => (!r.is_active ? 'Deactivated' : (r.pending ? 'Pending' : 'Active'));
  return {
    filters: [role && { label: 'Role', value: role.label }, { label: 'Period', value: `${from} to ${to}` }],
    summary: [
      { label: 'Accounts', value: rows.length, type: 'int' },
      { label: 'Signed in during period', value: rows.filter(r => r.logins > 0).length, type: 'int' },
      { label: 'Sign-ins', value: rows.reduce((s, r) => s + r.logins, 0), type: 'int' },
      { label: 'Failed sign-ins', value: rows.reduce((s, r) => s + r.failed, 0), type: 'int' },
      { label: 'Actions recorded', value: rows.reduce((s, r) => s + r.actions, 0), type: 'int' },
    ],
    sections: [{
      title: 'Activity by account',
      columns: [
        { key: 'name', label: 'Name', type: 'text' },
        { key: 'role', label: 'Role', type: 'text' },
        { key: 'department', label: 'Department', type: 'text' },
        { key: 'status', label: 'Status', type: 'status' },
        { key: 'logins', label: 'Sign-ins', type: 'int' },
        { key: 'failed', label: 'Failed sign-ins', type: 'int' },
        { key: 'lastActive', label: 'Last active', type: 'datetime' },
        { key: 'actions', label: 'Actions performed', type: 'int' },
        { key: 'topAction', label: 'Most frequent action', type: 'text' },
      ],
      rows: rows.map(r => ({
        name: r.full_name,
        role: r.role_name,
        department: r.dept_name,
        status: statusOf(r),
        logins: r.logins,
        failed: r.failed,
        lastActive: r.last_active,
        actions: r.actions,
        topAction: actionLabel(r.top_action),
      })),
      empty: 'No accounts match these filters.',
    }],
    notes: [
      'From the audit log (FR2). Sign-ins and failed sign-ins are counted in the period; Last active is the latest sign-in ever.',
      'Actions performed: audited changes made by the account (invites, plan and course edits, SOP uploads, report exports...), not page views.',
      'Deactivated and pending accounts are included, because this report is about accounts.',
    ],
  };
}

// ---------------------------------------------------------------------
// 9. System health — the System Health checks plus sign-ins per day (Admin)
// ---------------------------------------------------------------------

const CHECK_LABELS = {
  database: 'Database', migrations: 'Database migrations', sopIndex: 'SOP index', ai: 'AI services',
  sentiment: 'Sentiment scoring', storage: 'File storage', accounts: 'Accounts', server: 'API server',
};
const HEALTH_LABELS = { ok: 'OK', warning: 'Warning', error: 'Error' };

async function systemHealthReport(query) {
  const { from, to } = readPeriod(query);
  const [health, { rows: days }] = await Promise.all([
    systemHealth.check(),
    db.query(
      `SELECT to_char(d, 'YYYY-MM-DD') AS day,
              COUNT(*) FILTER (WHERE a.action = 'LOGIN')::int                       AS logins,
              COUNT(*) FILTER (WHERE a.action = 'LOGIN_FAILED')::int                AS failed,
              COUNT(DISTINCT a.actor_id) FILTER (WHERE a.action = 'LOGIN')::int     AS people
         FROM generate_series($1::date, $2::date, INTERVAL '1 day') AS d
         LEFT JOIN audit_logs a
           ON a.created_at >= d AND a.created_at < d + INTERVAL '1 day'
          AND a.action IN ('LOGIN', 'LOGIN_FAILED')
        GROUP BY d
        ORDER BY d DESC`,
      [from, to]),
  ]);
  const s = health.checks.server;

  return {
    filters: [{ label: 'Period', value: `${from} to ${to}` }],
    summary: [
      { label: 'Overall status', value: HEALTH_LABELS[health.status], type: 'text' },
      { label: 'API up since', value: s.startedAt, type: 'datetime' },
      { label: 'Median response (ms)', value: s.apiLatencyMs?.p50 ?? null, type: 'text' },
      { label: '95th percentile (ms)', value: s.apiLatencyMs?.p95 ?? null, type: 'text' },
      { label: 'Server errors', value: s.serverErrors ?? 0, type: 'int' },
      { label: 'Active users now', value: s.activeUsers ?? 0, type: 'int' },
    ],
    sections: [
      {
        title: 'Health checks',
        columns: [
          { key: 'check', label: 'Check', type: 'text' },
          { key: 'status', label: 'Status', type: 'status' },
          { key: 'details', label: 'Details', type: 'text' },
        ],
        rows: Object.entries(health.checks).map(([key, c]) => ({
          check: CHECK_LABELS[key] || key,
          status: HEALTH_LABELS[c.status],
          details: c.message || 'No problems found.',
        })),
        empty: '',
      },
      {
        title: 'Sign-ins per day',
        columns: [
          { key: 'day', label: 'Day', type: 'date' },
          { key: 'logins', label: 'Sign-ins', type: 'int' },
          { key: 'failed', label: 'Failed sign-ins', type: 'int' },
          { key: 'people', label: 'People signed in', type: 'int' },
        ],
        rows: days.map(d => ({ day: d.day, logins: d.logins, failed: d.failed, people: d.people })),
        empty: '',
      },
    ],
    notes: [
      'Response times, server errors and active users are measured in memory since the API last started '
        + `(${s.requests ?? 0} requests); they are not stored, so the period applies to sign-ins only.`,
      `Active users: signed-in people who used the app in the last ${s.activeWindowMinutes ?? 15} minutes.`,
      'GP1 lists "Uptime %": that needs an outside monitor watching the server, so this report shows how long the API has been up instead.',
      'Never includes secrets: for API keys the checks only say whether one is set.',
    ],
  };
}

// ---------------------------------------------------------------------
// Catalogue
// ---------------------------------------------------------------------

// Order follows GP1 Table 31, with Cohort Progress (one line per plan) first.
const REPORTS = [
  {
    id: 'cohort-progress',
    title: 'Cohort Progress',
    description: 'Every trainee\'s progress on each assigned plan: completion, status, due date and last activity.',
    filters: ['planId', 'departmentId', 'status'],
    roles: STAFF,
    build: cohortProgress,
  },
  {
    id: 'trainee-progress',
    title: 'Trainee Progress',
    description: 'Course by course for one trainee or a department: completion, status, best quiz score and last activity.',
    filters: ['traineeId', 'departmentId', 'from', 'to'],
    periodDefaultDays: null,      // no dates = all time
    roles: STAFF,
    build: traineeProgressReport,
  },
  {
    id: 'plan-summary',
    title: 'Plan & Course Completion',
    description: 'Per plan and per course: enrolled, completed, incomplete, overdue, quiz pass rate and average rating.',
    filters: ['planId'],
    roles: STAFF,
    build: planSummary,
  },
  {
    id: 'feedback',
    title: 'Course Feedback & Sentiment',
    description: 'Ratings and AI-scored comment sentiment per course, for a period. Comment text is not included.',
    filters: ['planId', 'from', 'to'],
    periodDefaultDays: null,
    roles: STAFF,
    build: feedbackReport,
  },
  {
    id: 'knowledge-gaps',
    title: 'Knowledge Gaps',
    description: 'Topics trainees struggle with, from AI Assistant questions and failed quizzes, with a gap score and a suggested action.',
    filters: ['departmentId', 'from', 'to'],
    periodDefaultDays: GAP_DEFAULT_DAYS,
    roles: STAFF,
    build: knowledgeGapReport,
  },
  {
    id: 'roi',
    title: 'KPI & Training ROI',
    description: 'KPI changes before and after training, costs, benefit and ROI, with the calculation shown.',
    filters: ['departmentId'],
    roles: STAFF,
    build: roiReport,
  },
  {
    id: 'ai-usage',
    title: 'AI Assistant Usage',
    description: 'Questions asked per role, answer outcomes, courses asked about and most cited SOPs, for a period.',
    filters: ['from', 'to'],
    periodDefaultDays: AI_DEFAULT_DAYS,
    roles: STAFF,
    build: aiUsage,
  },
  {
    id: 'user-activity',
    title: 'User Activity',
    description: 'Sign-ins, failed sign-ins, last active and audited actions per account, for a period.',
    filters: ['role', 'from', 'to'],
    periodDefaultDays: AI_DEFAULT_DAYS,
    roles: ADMIN_ONLY,
    build: userActivity,
  },
  {
    id: 'system-health',
    title: 'System Health',
    description: 'Every System Health check, response times and errors since the API started, and sign-ins per day.',
    filters: ['from', 'to'],
    periodDefaultDays: AI_DEFAULT_DAYS,
    roles: ADMIN_ONLY,
    build: systemHealthReport,
  },
];

// The reports this role may run.
// periodDefaultDays: what an empty from/to means for that report (null =
// all time), so the Reports page can say it under the date fields.
function list(role) {
  return REPORTS.filter(r => r.roles.includes(role))
    .map(({ id, title, description, filters, periodDefaultDays = null, roles }) => (
      { id, title, description, filters, periodDefaultDays, roles }));
}

function find(id) {
  const report = REPORTS.find(r => r.id === id);
  if (!report) throw new HttpError(404, 'REPORT_NOT_FOUND', 'That report does not exist.');
  return report;
}

// Only the filters this report accepts are read from the query string.
function pickFilters(report, query) {
  const out = {};
  for (const key of report.filters) {
    if (typeof query[key] === 'string' && query[key].trim() !== '') out[key] = query[key].trim();
  }
  return out;
}

// → the report object described at the top of this file.
// role is the signed-in user's role; a report for other roles is refused.
async function build(id, query, role) {
  const report = find(id);
  if (!report.roles.includes(role)) {
    throw new HttpError(403, 'FORBIDDEN', `The ${report.title} report is for ${report.roles.join(' and ')}s only.`);
  }
  const applied = pickFilters(report, query);
  const result = await report.build(applied);
  return {
    id: report.id,
    title: report.title,
    description: report.description,
    generatedAt: new Date().toISOString(),
    filters: result.filters.filter(Boolean),
    summary: result.summary,
    sections: result.sections,
    notes: result.notes.filter(Boolean),
  };
}

module.exports = { list, build, find, STATUSES, ROLES, AI_DEFAULT_DAYS, AI_MAX_DAYS, GAP_DEFAULT_DAYS };
