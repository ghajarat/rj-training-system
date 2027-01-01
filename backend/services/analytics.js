// Phase 7: the numbers behind Trainer Overview and Analytics & ROI.
//
// Everything is computed from the database on each request, like FR9
// progress, so the screens can never show stale totals. Completion, overdue
// and status come from services/progress.js (PROGRESS_CTE), so a trainer sees
// the same numbers here as on Training Plans and My Trainees. Deactivated
// users are left out everywhere (their history stays in the database).
//
// Definitions (each one is used by exactly one place below):
//
//   cohort completion   average completion of assignments whose plan has
//                       started (an upcoming plan is 0% by nature, so it
//                       would only pull the average down)
//   at risk             a trainee with an overdue plan, or with a started
//                       plan due within AT_RISK_DAYS that is under
//                       AT_RISK_BELOW_PCT complete
//   sentiment           AI score of the comment (services/sentiment.js),
//                       bucketed positive / neutral / negative; the
//                       "NPS-style" score is % positive − % negative
//   knowledge gap       a course that many of its trainees asked the AI
//                       Assistant about in the last GAP_WINDOW_DAYS. The
//                       chatbot links each answer to related courses
//                       (chat_messages.related_course_ids, migration 004).
//                       Trainees asking about a course they are studying is
//                       a sign the material leaves them unsure; questions the
//                       SOPs could not answer weigh more. No question text is
//                       shown, only counts and the SOP sections cited.
//                       Phase 12: a course whose lesson quiz is failed often
//                       (at least QUIZ_GAP_MIN_ATTEMPTS attempts in the last
//                       QUIZ_WINDOW_DAYS, QUIZ_GAP_FAIL_RATE or more failed)
//                       is a gap too, with the question missed most often.
//   quiz score          Phase 12: average of score / total over every quiz
//                       attempt by active trainees (quiz_attempts, migration 006)
//   pass rate           share of those attempts that reached the pass mark
//   completion trend    courses that reached 100 % per week (the week of the
//                       progress row's last change), and plans completed per
//                       week (the week of the plan's last activity)
//   cost vs outcome     per plan: time cost of the training done so far
//                       (hours × COST_PER_TRAINING_HOUR; the per-trainee
//                       platform fee is shared by all plans, so it is left
//                       out here) against average completion and rating
//   ROI and costs       services/roiModel.js (stated demo assumptions)
const db = require('../db');
const { PROGRESS_CTE, PLAN_STATS_CTE, toStatsDto } = require('./progress');
const { POSITIVE_FROM, NEGATIVE_UPTO } = require('./sentiment');
const roiModel = require('./roiModel');
const lessons = require('./lessons');

const AT_RISK_DAYS = 14;
const AT_RISK_BELOW_PCT = 50;
const GAP_WINDOW_DAYS = 30;
const GAP_MIN_TRAINEES = 2;          // one person asking is not a pattern
const GAP_LIMIT = 5;
const ATTENTION_LIMIT = 6;
const QUIZ_WINDOW_DAYS = 90;          // Phase 12: quiz attempts looked at for gaps
const QUIZ_GAP_MIN_ATTEMPTS = 3;
const QUIZ_GAP_FAIL_RATE = 0.3;
const TREND_WEEKS = 12;

// Use after PROGRESS_CTE, with training_plans joined as tp.
const BEHIND_SQL = `(ap.status <> 'completed' AND NOT ap.overdue
  AND tp.start_date <= CURRENT_DATE
  AND ap.end_date - CURRENT_DATE <= ${AT_RISK_DAYS}
  AND ap.completion_pct < ${AT_RISK_BELOW_PCT})`;

// Only active users' feedback, like progress.
const ACTIVE_FEEDBACK = `
  feedback f
  JOIN users fu ON fu.user_id = f.trainee_id AND fu.is_active`;

// Sentiment counts over the rows of ACTIVE_FEEDBACK. $1 = positive from, $2 = negative up to.
const SENTIMENT_COUNTS = `
  COUNT(f.sentiment_score)::int                                           AS scored,
  COUNT(*) FILTER (WHERE f.sentiment_score >= $1)::int                    AS positive,
  COUNT(*) FILTER (WHERE f.sentiment_score <= $2)::int                    AS negative,
  COUNT(*) FILTER (WHERE f.comment IS NOT NULL AND f.sentiment_score IS NULL)::int AS pending`;
const SENTIMENT_PARAMS = [POSITIVE_FROM, NEGATIVE_UPTO];

const pct = (part, total) => (total > 0 ? Math.round((part / total) * 100) : null);
const round1 = n => (n === null || n === undefined ? null : Math.round(Number(n) * 10) / 10);

function toSentimentDto(row) {
  const neutral = row.scored - row.positive - row.negative;
  const positivePct = pct(row.positive, row.scored);
  const negativePct = pct(row.negative, row.scored);
  return {
    responses: row.scored,                 // comments with a score
    pending: row.pending,                  // comments still waiting for the AI
    positivePct,
    neutralPct: pct(neutral, row.scored),
    negativePct,
    // −100 … +100, like an NPS: share of happy minus share of unhappy
    score: row.scored > 0 ? positivePct - negativePct : null,
  };
}

// ---------------------------------------------------------------------
// Trainer Overview
// ---------------------------------------------------------------------

async function cohortSummary() {
  const { rows: [r] } = await db.query(
    `WITH ${PROGRESS_CTE},
     per_trainee AS (
       SELECT ap.trainee_id,
              BOOL_OR(ap.overdue)     AS overdue,
              BOOL_OR(${BEHIND_SQL})  AS behind,
              MIN(ap.assigned_date)   AS first_assigned
         FROM ap JOIN training_plans tp ON tp.plan_id = ap.plan_id
        GROUP BY ap.trainee_id
     )
     SELECT
       (SELECT COUNT(*) FROM per_trainee)::int                                      AS active_trainees,
       (SELECT COUNT(*) FROM per_trainee WHERE first_assigned > CURRENT_DATE - 7)::int AS new_this_week,
       (SELECT COUNT(*) FROM per_trainee WHERE overdue OR behind)::int              AS at_risk,
       (SELECT COUNT(*) FROM per_trainee WHERE overdue)::int                        AS overdue_trainees,
       (SELECT FLOOR(AVG(ap.completion_pct)) FROM ap
          JOIN training_plans tp ON tp.plan_id = ap.plan_id
         WHERE tp.start_date <= CURRENT_DATE)::int                                  AS avg_completion,
       (SELECT COUNT(*) FROM ap WHERE ap.status = 'completed')::int                 AS completed_assignments,
       (SELECT COUNT(*) FROM ap)::int                                               AS assignments`);
  return r;
}

// Phase 12: quiz results of active trainees (all time).
async function quizSummary() {
  const { rows: [r] } = await db.query(
    `SELECT COUNT(*)::int AS attempts,
            COUNT(*) FILTER (WHERE qa.passed)::int AS passed,
            COUNT(DISTINCT qa.trainee_id)::int AS trainees,
            AVG(qa.score * 100.0 / qa.total) AS avg_score
       FROM quiz_attempts qa
       JOIN users u ON u.user_id = qa.trainee_id AND u.is_active`);
  return {
    attempts: r.attempts,
    trainees: r.trainees,
    avgScorePct: r.attempts > 0 ? Math.round(Number(r.avg_score)) : null,
    passRatePct: pct(r.passed, r.attempts),
  };
}

async function feedbackSummary() {
  const { rows: [r] } = await db.query(
    `SELECT COUNT(*)::int AS ratings, AVG(f.rating) AS avg_rating, ${SENTIMENT_COUNTS}
       FROM ${ACTIVE_FEEDBACK}`,
    SENTIMENT_PARAMS);

  // Best and worst rated course, among courses with at least 2 ratings.
  const { rows: courses } = await db.query(
    `SELECT c.course_id, c.course_name, tp.plan_name,
            AVG(f.rating) AS avg_rating, COUNT(*)::int AS ratings
       FROM ${ACTIVE_FEEDBACK}
       JOIN courses c         ON c.course_id = f.course_id
       JOIN training_plans tp ON tp.plan_id = c.plan_id
      GROUP BY c.course_id, tp.plan_id
     HAVING COUNT(*) >= 2
      ORDER BY AVG(f.rating), COUNT(*) DESC, c.course_name`);
  const courseDto = c => (c ? {
    courseId: c.course_id, courseName: c.course_name, planName: c.plan_name,
    avgRating: round1(c.avg_rating), ratings: c.ratings,
  } : null);

  return {
    ratings: r.ratings,
    avgRating: round1(r.avg_rating),
    sentiment: toSentimentDto(r),
    lowestRated: courseDto(courses[0]),
    highestRated: courses.length > 1 ? courseDto(courses[courses.length - 1]) : null,
  };
}

async function planCompletion() {
  const { rows } = await db.query(
    `WITH ${PROGRESS_CTE}, ${PLAN_STATS_CTE}
     SELECT tp.plan_id, tp.plan_name,
            to_char(tp.start_date, 'YYYY-MM-DD') AS start_date,
            to_char(tp.end_date, 'YYYY-MM-DD')   AS due_date,
            (tp.start_date > CURRENT_DATE)       AS upcoming,
            ps.*
       FROM training_plans tp
       JOIN plan_stats ps ON ps.plan_id = tp.plan_id
      ORDER BY (tp.start_date > CURRENT_DATE), ps.avg_completion DESC, tp.plan_name`);
  return rows.map(r => ({
    planId: r.plan_id,
    planName: r.plan_name,
    startDate: r.start_date,
    dueDate: r.due_date,
    upcoming: r.upcoming,
    ...toStatsDto(r),
  }));
}

// Bot replies to trainees in the window, one row per related course.
const ASKED_CTE = `
  asked AS (
    SELECT s.user_id, m.outcome, m.citations, unnest(m.related_course_ids) AS course_id
      FROM chat_messages m
      JOIN chat_sessions s ON s.session_id = m.session_id
      JOIN users u         ON u.user_id = s.user_id AND u.is_active
      JOIN roles r         ON r.role_id = u.role_id AND r.role_name = 'Trainee'
     WHERE m.sender_role = 'bot'
       AND m.created_at > NOW() - make_interval(days => $1)
  )`;

// quizFailRate (Phase 12) is null when the course has too few quiz attempts.
function gapSeverity(askRate, unanswered, quizFailRate = null) {
  if ((askRate ?? 0) >= 0.3 || unanswered >= 3 || (quizFailRate ?? 0) >= 0.5) return 'high';
  if ((askRate ?? 0) >= 0.15 || unanswered >= 1 || (quizFailRate ?? 0) >= QUIZ_GAP_FAIL_RATE) return 'medium';
  return 'low';
}

// Phase 12: quiz results per course in the window, and the question missed
// most often (its text comes from the lesson file, never from the trainee).
async function quizByCourse() {
  const { rows } = await db.query(
    `SELECT qa.course_id, c.material_url,
            COUNT(*)::int                                AS attempts,
            COUNT(*) FILTER (WHERE NOT qa.passed)::int   AS failed,
            COUNT(DISTINCT qa.trainee_id)::int           AS trainees
       FROM quiz_attempts qa
       JOIN users u   ON u.user_id = qa.trainee_id AND u.is_active
       JOIN courses c ON c.course_id = qa.course_id
      WHERE qa.submitted_at > NOW() - make_interval(days => $1)
      GROUP BY qa.course_id, c.material_url`,
    [QUIZ_WINDOW_DAYS]);
  const { rows: missed } = await db.query(
    `SELECT qa.course_id, q.id AS question_id, COUNT(*)::int AS missed
       FROM quiz_attempts qa
       JOIN users u ON u.user_id = qa.trainee_id AND u.is_active
       CROSS JOIN LATERAL unnest(qa.wrong_question_ids) AS q(id)
      WHERE qa.submitted_at > NOW() - make_interval(days => $1)
      GROUP BY qa.course_id, q.id
      ORDER BY missed DESC, q.id`,
    [QUIZ_WINDOW_DAYS]);

  const byCourse = new Map();
  for (const r of rows) {
    const top = missed.find(m => m.course_id === r.course_id);
    const lesson = lessons.find(r.material_url);
    const question = top && lesson ? lesson.questions.find(q => q.id === top.question_id) : null;
    byCourse.set(r.course_id, {
      attempts: r.attempts,
      failed: r.failed,
      trainees: r.trainees,
      failRate: r.attempts > 0 ? r.failed / r.attempts : null,
      mostMissed: top ? { questionId: top.question_id, text: question ? question.text : null, missed: top.missed } : null,
    });
  }
  return byCourse;
}

async function knowledgeGaps() {
  const quiz = await quizByCourse();
  const quizGapCourses = [...quiz.entries()]
    .filter(([, q]) => q.attempts >= QUIZ_GAP_MIN_ATTEMPTS && q.failRate >= QUIZ_GAP_FAIL_RATE)
    .map(([courseId]) => courseId);

  const { rows } = await db.query(
    `WITH ${PROGRESS_CTE}, ${ASKED_CTE},
     per_course AS (
       SELECT course_id,
              COUNT(DISTINCT user_id)::int                         AS trainees_asked,
              COUNT(*)::int                                        AS questions,
              COUNT(*) FILTER (WHERE outcome <> 'answered')::int   AS unanswered
         FROM asked GROUP BY course_id
     ),
     assigned AS (
       SELECT c.course_id, COUNT(ap.trainee_id)::int AS assigned
         FROM courses c JOIN ap ON ap.plan_id = c.plan_id
        GROUP BY c.course_id
     )
     -- Courses with enough chat questions, plus (Phase 12) those passed in $2.
     SELECT c.course_id, c.course_name, tp.plan_id, tp.plan_name, COALESCE(a.assigned, 0) AS assigned,
            COALESCE(pc.trainees_asked, 0) AS trainees_asked, COALESCE(pc.questions, 0) AS questions,
            COALESCE(pc.unanswered, 0) AS unanswered
       FROM courses c
       JOIN training_plans tp ON tp.plan_id = c.plan_id
       LEFT JOIN per_course pc ON pc.course_id = c.course_id
       LEFT JOIN assigned a    ON a.course_id = c.course_id
      WHERE pc.trainees_asked >= $3 OR c.course_id = ANY($2::uuid[])`,
    [GAP_WINDOW_DAYS, quizGapCourses, GAP_MIN_TRAINEES]);

  // The SOP section cited most often in those answers names the topic.
  const { rows: sections } = await db.query(
    `WITH ${ASKED_CTE}
     SELECT asked.course_id, cite->>'title' AS title, cite->>'section' AS section, COUNT(*)::int AS n
       FROM asked
       CROSS JOIN LATERAL jsonb_array_elements(COALESCE(asked.citations, '[]'::jsonb)) AS cite
      GROUP BY asked.course_id, cite->>'title', cite->>'section'
      ORDER BY n DESC, section`,
    [GAP_WINDOW_DAYS]);

  const { rows: [unanswered] } = await db.query(
    `SELECT COUNT(*)::int AS n FROM chat_messages
      WHERE sender_role = 'bot' AND outcome = 'not_found'
        AND created_at > NOW() - make_interval(days => $1)`,
    [GAP_WINDOW_DAYS]);

  const gaps = rows.map((r) => {
    const top = sections.find(s => s.course_id === r.course_id);
    const askRate = r.assigned > 0 ? Math.min(1, r.trainees_asked / r.assigned) : null;
    const q = quiz.get(r.course_id);
    const quizFailRate = q && q.attempts >= QUIZ_GAP_MIN_ATTEMPTS ? q.failRate : null;
    return {
      courseId: r.course_id,
      courseName: r.course_name,
      planId: r.plan_id,
      planName: r.plan_name,
      traineesAsked: r.trainees_asked,
      traineesAssigned: r.assigned,
      askRatePct: askRate === null ? null : Math.round(askRate * 100),
      questions: r.questions,
      unanswered: r.unanswered,
      topSource: top ? { title: top.title, section: top.section } : null,
      // Phase 12: quiz signals (null when the course has no quiz attempts)
      quiz: q ? {
        attempts: q.attempts,
        failRatePct: Math.round(q.failRate * 100),
        mostMissed: q.mostMissed,
      } : null,
      severity: gapSeverity(askRate, r.unanswered, quizFailRate),
    };
  });
  const ORDER = { high: 0, medium: 1, low: 2 };
  gaps.sort((a, b) => ORDER[a.severity] - ORDER[b.severity]
    || (b.askRatePct ?? 0) - (a.askRatePct ?? 0) || b.questions - a.questions
    || (b.quiz?.failRatePct ?? 0) - (a.quiz?.failRatePct ?? 0));

  return {
    windowDays: GAP_WINDOW_DAYS,
    quizWindowDays: QUIZ_WINDOW_DAYS,
    unansweredQuestions: unanswered.n,
    gaps: gaps.slice(0, GAP_LIMIT),
  };
}

// The trainees a trainer should look at first: overdue, then behind, then
// nearest due date. One row per trainee (their most urgent plan).
async function needsAttention() {
  const { rows } = await db.query(
    `WITH ${PROGRESS_CTE}
     SELECT * FROM (
       SELECT DISTINCT ON (ap.trainee_id)
              ap.trainee_id, u.full_name, d.dept_name, ap.plan_id, tp.plan_name,
              ap.completion_pct, ap.last_activity_at, ap.status, ap.overdue,
              ${BEHIND_SQL} AS behind, ap.end_date,
              to_char(ap.end_date, 'YYYY-MM-DD') AS due_date
         FROM ap
         JOIN users u            ON u.user_id = ap.trainee_id
         JOIN training_plans tp  ON tp.plan_id = ap.plan_id
         LEFT JOIN departments d ON d.dept_id = u.dept_id
        WHERE ap.status <> 'completed' AND tp.start_date <= CURRENT_DATE
        ORDER BY ap.trainee_id, ap.overdue DESC, ${BEHIND_SQL} DESC, ap.end_date, ap.completion_pct
     ) worst
     ORDER BY overdue DESC, behind DESC, end_date, completion_pct, full_name
     LIMIT $1`,
    [ATTENTION_LIMIT]);
  return rows.map(r => ({
    traineeId: r.trainee_id,
    fullName: r.full_name,
    department: r.dept_name,
    planId: r.plan_id,
    planName: r.plan_name,
    dueDate: r.due_date,
    completionPct: r.completion_pct,
    lastActivityAt: r.last_activity_at,
    status: r.status,
    atRisk: r.overdue || r.behind,
  }));
}

// GET /api/analytics/overview
async function overview() {
  const [cohort, feedback, plans, gaps, trainees, quiz] = await Promise.all([
    cohortSummary(), feedbackSummary(), planCompletion(), knowledgeGaps(), needsAttention(), quizSummary(),
  ]);
  return {
    summary: {
      activeTrainees: cohort.active_trainees,
      newThisWeek: cohort.new_this_week,
      avgCompletion: cohort.avg_completion,
      completedAssignments: cohort.completed_assignments,
      assignments: cohort.assignments,
      atRisk: cohort.at_risk,
      overdueTrainees: cohort.overdue_trainees,
      avgRating: feedback.avgRating,
      ratings: feedback.ratings,
      // Phase 12: GP1 Fig. 32 "average quiz score"
      avgQuizScore: quiz.avgScorePct,
      quizPassRate: quiz.passRatePct,
      quizAttempts: quiz.attempts,
    },
    sentiment: {
      ...feedback.sentiment,
      lowestRated: feedback.lowestRated,
      highestRated: feedback.highestRated,
    },
    plans,
    knowledgeGaps: gaps,
    trainees,
    definitions: { atRiskDays: AT_RISK_DAYS, atRiskBelowPct: AT_RISK_BELOW_PCT },
  };
}

// ---------------------------------------------------------------------
// Analytics & ROI
// ---------------------------------------------------------------------

function toKpiDto(r) {
  const before = r.value_before === null ? null : Number(r.value_before);
  const after = r.value_after === null ? null : Number(r.value_after);
  const model = roiModel.kpiValue(r.kpi_name);
  const measured = before !== null && after !== null;
  // Units better than before (negative = worse), in the KPI's own unit.
  const unitsImproved = measured && model
    ? Math.round((model.lowerIsBetter ? before - after : after - before) * 100) / 100
    : null;
  return {
    id: r.kpi_id,
    name: r.kpi_name,
    department: r.dept_name,
    before,
    after,
    changePct: measured && before !== 0 ? Math.round(((after - before) / before) * 100) : null,
    lowerIsBetter: model ? model.lowerIsBetter : null,
    improved: unitsImproved === null ? null : unitsImproved > 0,
    unitsImproved,
    unitValue: model ? model.unitValue : null,
    benefit: unitsImproved === null ? null : Math.round(unitsImproved * model.unitValue),
  };
}

// Phase 12: completed courses and plans per week, oldest week first, for the
// last TREND_WEEKS weeks (weeks start on Monday). Empty weeks are 0.
async function completionTrend() {
  const { rows } = await db.query(
    `WITH ${PROGRESS_CTE},
     weeks AS (
       SELECT generate_series(date_trunc('week', NOW()) - make_interval(weeks => $1 - 1),
                              date_trunc('week', NOW()), INTERVAL '1 week') AS week_start
     ),
     courses_done AS (
       SELECT date_trunc('week', pr.last_accessed) AS week_start, COUNT(*)::int AS n
         FROM progress pr
         JOIN users u ON u.user_id = pr.trainee_id AND u.is_active
        WHERE pr.completion_pct = 100 AND pr.last_accessed IS NOT NULL
        GROUP BY 1
     ),
     plans_done AS (
       SELECT date_trunc('week', ap.last_activity_at) AS week_start, COUNT(*)::int AS n
         FROM ap
        WHERE ap.status = 'completed' AND ap.last_activity_at IS NOT NULL
        GROUP BY 1
     )
     SELECT to_char(w.week_start, 'YYYY-MM-DD') AS week_start,
            COALESCE(cd.n, 0) AS courses_completed, COALESCE(pd.n, 0) AS plans_completed
       FROM weeks w
       LEFT JOIN courses_done cd ON cd.week_start = w.week_start
       LEFT JOIN plans_done pd   ON pd.week_start = w.week_start
      ORDER BY w.week_start`,
    [TREND_WEEKS]);
  return rows.map(r => ({
    weekStart: r.week_start,
    coursesCompleted: r.courses_completed,
    plansCompleted: r.plans_completed,
  }));
}

// Phase 12: GP1 Fig. 33 "cost-versus-outcome analysis per program".
// Plans that have started and have trainees; see "cost vs outcome" above.
async function costVsOutcome() {
  const { rows } = await db.query(
    `WITH ${PROGRESS_CTE}, ${PLAN_STATS_CTE},
     minutes AS (
       SELECT c.plan_id, SUM(c.duration * pr.completion_pct / 100.0) AS done
         FROM progress pr
         JOIN courses c ON c.course_id = pr.course_id
         JOIN users u   ON u.user_id = pr.trainee_id AND u.is_active
        GROUP BY c.plan_id
     ),
     ratings AS (
       SELECT c.plan_id, AVG(f.rating) AS avg_rating
         FROM ${ACTIVE_FEEDBACK}
         JOIN courses c ON c.course_id = f.course_id
        GROUP BY c.plan_id
     )
     SELECT tp.plan_id, tp.plan_name, ps.assigned_count, ps.completed_count, ps.avg_completion,
            COALESCE(m.done, 0) AS minutes_done, r.avg_rating
       FROM training_plans tp
       JOIN plan_stats ps   ON ps.plan_id = tp.plan_id
       LEFT JOIN minutes m  ON m.plan_id = tp.plan_id
       LEFT JOIN ratings r  ON r.plan_id = tp.plan_id
      WHERE tp.start_date <= CURRENT_DATE AND ps.assigned_count > 0
      ORDER BY tp.plan_name`);
  return rows.map((r) => {
    const hours = Number(r.minutes_done) / 60;
    const cost = Math.round(hours * roiModel.COST_PER_TRAINING_HOUR);
    return {
      planId: r.plan_id,
      planName: r.plan_name,
      trainees: r.assigned_count,
      trainingHours: Math.round(hours * 10) / 10,
      cost,
      costPerTrainee: r.assigned_count > 0 ? Math.round(cost / r.assigned_count) : null,
      avgCompletion: r.avg_completion === null ? null : Number(r.avg_completion),
      completedPct: pct(r.completed_count, r.assigned_count),
      avgRating: round1(r.avg_rating),
    };
  });
}

// The ROI numbers. departmentId (Phase 12, used by the ROI report) limits
// every figure to that department's KPIs and trainees; null = everyone.
async function roi({ departmentId = null } = {}) {
  const dept = [departmentId];
  const [kpiRows, cost, ttc, compliance, byPlan] = await Promise.all([
    db.query(
      `SELECT k.kpi_id, k.kpi_name, k.value_before, k.value_after, d.dept_name
         FROM kpis k JOIN departments d ON d.dept_id = k.dept_id
        WHERE ($1::uuid IS NULL OR k.dept_id = $1)
        ORDER BY d.dept_name, k.kpi_name`, dept),
    db.query(
      `WITH ${PROGRESS_CTE}
       SELECT
         (SELECT COUNT(DISTINCT ap.trainee_id) FROM ap
            JOIN training_plans tp ON tp.plan_id = ap.plan_id
            JOIN users u ON u.user_id = ap.trainee_id
           WHERE tp.start_date <= CURRENT_DATE
             AND ($1::uuid IS NULL OR u.dept_id = $1))::int AS trainees,
         (SELECT COALESCE(SUM(c.duration * pr.completion_pct / 100.0), 0)
            FROM progress pr
            JOIN courses c ON c.course_id = pr.course_id
            JOIN users u   ON u.user_id = pr.trainee_id AND u.is_active
           WHERE ($1::uuid IS NULL OR u.dept_id = $1)) AS minutes`, dept),
    // Time-to-competency: days from assignment to the last step of a completed plan.
    db.query(
      `WITH ${PROGRESS_CTE}
       SELECT AVG(GREATEST(ap.last_activity_at::date - ap.assigned_date, 0)) AS avg_days,
              COUNT(*)::int AS completed
         FROM ap JOIN users u ON u.user_id = ap.trainee_id
        WHERE ap.status = 'completed' AND ap.last_activity_at IS NOT NULL
          AND ($1::uuid IS NULL OR u.dept_id = $1)`, dept),
    // Compliance coverage: trainees with no overdue plan.
    db.query(
      `WITH ${PROGRESS_CTE}
       SELECT COUNT(*) FILTER (WHERE NOT has_overdue)::int AS compliant, COUNT(*)::int AS total
         FROM (SELECT ap.trainee_id, BOOL_OR(ap.overdue) AS has_overdue
                 FROM ap JOIN users u ON u.user_id = ap.trainee_id
                WHERE ($1::uuid IS NULL OR u.dept_id = $1)
                GROUP BY ap.trainee_id) t`, dept),
    db.query(
      `SELECT tp.plan_id, tp.plan_name, COUNT(*)::int AS ratings, AVG(f.rating) AS avg_rating,
              ${SENTIMENT_COUNTS}
         FROM ${ACTIVE_FEEDBACK}
         JOIN courses c         ON c.course_id = f.course_id
         JOIN training_plans tp ON tp.plan_id = c.plan_id
        WHERE ($3::uuid IS NULL OR fu.dept_id = $3)
        GROUP BY tp.plan_id
        ORDER BY tp.plan_name`,
      [...SENTIMENT_PARAMS, departmentId]),
  ]);

  const kpis = kpiRows.rows.map(toKpiDto);
  const benefit = kpis.reduce((sum, k) => sum + (k.benefit ?? 0), 0);

  const { trainees, minutes } = cost.rows[0];
  const hours = Number(minutes) / 60;
  const trainingCost = Math.round(hours * roiModel.COST_PER_TRAINING_HOUR);
  const platformCost = trainees * roiModel.PLATFORM_COST_PER_TRAINEE;
  const totalCost = trainingCost + platformCost;

  const t = ttc.rows[0];
  const c = compliance.rows[0];

  return {
    summary: {
      roiPct: totalCost > 0 ? Math.round(((benefit - totalCost) / totalCost) * 100) : null,
      benefit,
      cost: totalCost,
      costPerTrainee: trainees > 0 ? Math.round(totalCost / trainees) : null,
      traineesInTraining: trainees,
      trainingHours: Math.round(hours),
      timeToCompetency: {
        avgDays: t.completed > 0 ? Math.round(Number(t.avg_days)) : null,
        targetDays: roiModel.COMPETENCY_TARGET_DAYS,
        completedPlans: t.completed,
      },
      compliance: { pct: pct(c.compliant, c.total), compliant: c.compliant, total: c.total },
    },
    kpis,
    sentimentByPlan: byPlan.rows.map(r => ({
      planId: r.plan_id,
      planName: r.plan_name,
      ratings: r.ratings,
      avgRating: round1(r.avg_rating),
      ...toSentimentDto(r),
    })),
    model: {
      currency: roiModel.CURRENCY,
      costPerTrainingHour: roiModel.COST_PER_TRAINING_HOUR,
      platformCostPerTrainee: roiModel.PLATFORM_COST_PER_TRAINEE,
      trainingCost,
      platformCost,
    },
  };
}

// GET /api/analytics/roi: the ROI numbers plus (Phase 12) the completion
// trend and cost vs outcome per plan, for everyone.
async function roiDashboard() {
  const [core, trend, perPlan] = await Promise.all([roi(), completionTrend(), costVsOutcome()]);
  return { ...core, completionTrend: trend, costVsOutcome: perPlan };
}

module.exports = {
  overview, roi, roiDashboard, completionTrend, costVsOutcome, gapSeverity, quizByCourse, AT_RISK_DAYS, AT_RISK_BELOW_PCT, GAP_WINDOW_DAYS,
  QUIZ_WINDOW_DAYS, QUIZ_GAP_MIN_ATTEMPTS, QUIZ_GAP_FAIL_RATE,
  // Shared with Phase 8 reports (services/reports.js), so a report and the
  // dashboards always use the same sentiment definitions.
  ACTIVE_FEEDBACK, SENTIMENT_COUNTS, SENTIMENT_PARAMS, toSentimentDto, round1,
};
