// Phase 12 API tests: the features added to line the app up with GP1.
//
//   npm test
//
// Runs with AI_FAKE=1 (no keys, no cost). WARNING: re-runs the migrations and
// the base seed first, so it WIPES the database in DATABASE_URL. Dev only.
//
// Covered here:
//   - Settings: change my password, read-only system settings (Admin)
//   - top-bar search, scoped by role
//   - live request stats in System Health (API latency, active users)
//   - Draft → Published plans (GP1 Fig. 23)
//   - quiz attempts stored (migration 006), quiz-failed suggestions, quiz reminders
//   - recent activity and certificates (My Dashboard, Training Materials)
//   - feedback.submitted_at and the date filter on the Feedback report
//   - Avg. Quiz Score / Pass Rate, quiz-based knowledge gaps (FR16),
//     completion trend, cost vs outcome
//   - the GP1 Table 31 reports: catalogue per role and the four new reports
process.env.AI_FAKE = '1';

const { test, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const request = require('supertest');
const { PDFParse } = require('pdf-parse');
const lessons = require('../services/lessons');
const { pickCandidates } = require('../services/recommendations');

const ROOT = path.join(__dirname, '..');
const PASSWORD = process.env.SEED_PASSWORD || 'RJtraining#2026';
const RANDOM_UUID = '3f1c2a54-9a7e-4c39-9d0e-2a1b4c5d6e7f';

let app;
let db;
const tokens = {};
const ids = {};
const plans = {};     // plan name → id
const courses = {};   // plan name → [course id in plan order]

const CABIN = 'Cabin Safety Recurrent 2026';
const SERVICE = 'Customer Service Excellence';

function as(email) {
  const auth = { Authorization: `Bearer ${tokens[email]}` };
  return {
    get: url => request(app).get(url).set(auth),
    put: (url, body) => request(app).put(url).set(auth).send(body),
    post: (url, body) => request(app).post(url).set(auth).send(body),
    raw: request(app),
    auth,
  };
}
const admin = () => as('admin@rj.com');
const trainer = () => as('trainer@rj.com');
const omar = () => as('trainee@rj.com');
const lina = () => as('trainee2@rj.com');

// Collects a binary response body into a Buffer.
function binary(res, cb) {
  const chunks = [];
  res.on('data', c => chunks.push(c));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
}

async function pdfTextOf(buffer) {
  const parser = new PDFParse({ data: buffer });
  try {
    return (await parser.getText()).text;
  } finally {
    await parser.destroy();
  }
}

async function auditCount(action) {
  const { rows } = await db.query('SELECT COUNT(*)::int AS n FROM audit_logs WHERE action = $1', [action]);
  return rows[0].n;
}

async function login(email, password = PASSWORD) {
  return request(app).post('/api/auth/login').send({ email, password });
}

before(async () => {
  if (process.env.NODE_ENV === 'production') throw new Error('Refusing to run tests in production.');
  execFileSync('node', ['db/migrate.js'], { cwd: ROOT, stdio: 'ignore' });
  execFileSync('node', ['db/seed.js'], { cwd: ROOT, stdio: 'ignore' });

  app = require('../app');
  db = require('../db');
  mock.method(require('../services/sentiment'), 'scorePending', async () => 0);

  for (const email of ['admin@rj.com', 'trainer@rj.com', 'trainee@rj.com', 'trainee2@rj.com', 'trainee3@rj.com']) {
    const res = await login(email);
    assert.equal(res.status, 200, `seed login failed for ${email}`);
    tokens[email] = res.body.token;
  }
  (await db.query('SELECT user_id, email FROM users')).rows.forEach((r) => { ids[r.email] = r.user_id; });
  (await db.query('SELECT plan_id, plan_name FROM training_plans')).rows
    .forEach((r) => { plans[r.plan_name] = r.plan_id; });
  (await db.query('SELECT course_id, plan_id FROM courses ORDER BY sequence_order')).rows
    .forEach((r) => {
      const name = Object.keys(plans).find(n => plans[n] === r.plan_id);
      (courses[name] ||= []).push(r.course_id);
    });
});

after(async () => {
  await db.pool.end();
});

// ---------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------

test('change password: checks, then only the new password works (Settings)', async () => {
  const url = '/api/auth/change-password';
  assert.equal((await request(app).post(url).send({})).status, 401);

  const yousef = as('trainee3@rj.com');
  const bad = [
    [{ newPassword: 'NewPassword2026' }, 'VALIDATION'],                                // no current
    [{ currentPassword: PASSWORD, newPassword: 'short1' }, 'VALIDATION'],              // too weak
    [{ currentPassword: PASSWORD, newPassword: PASSWORD }, 'VALIDATION'],              // same as before
    [{ currentPassword: 'NotMyPassword1', newPassword: 'NewPassword2026' }, 'WRONG_PASSWORD'],
  ];
  for (const [body, code] of bad) {
    const res = await yousef.post(url, body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(res.body.error.code, code);
    assert.ok(res.body.error.message);
  }

  const before = await auditCount('PASSWORD_CHANGED');
  const ok = await yousef.post(url, { currentPassword: PASSWORD, newPassword: 'NewPassword2026' });
  assert.equal(ok.status, 200);
  assert.equal(await auditCount('PASSWORD_CHANGED'), before + 1);
  assert.equal((await login('trainee3@rj.com')).status, 401);
  assert.equal((await login('trainee3@rj.com', 'NewPassword2026')).status, 200);

  // Put it back for the rest of the file.
  assert.equal((await yousef.post(url, { currentPassword: 'NewPassword2026', newPassword: PASSWORD })).status, 200);
});

test('system settings: Admin only, values from .env and no secret (Settings)', async () => {
  assert.equal((await trainer().get('/api/system/settings')).status, 403);
  assert.equal((await omar().get('/api/system/settings')).status, 403);
  const res = await admin().get('/api/system/settings');
  assert.equal(res.status, 200);
  assert.equal(typeof res.body.signIn.maxFailedAttempts, 'number');
  assert.equal(typeof res.body.uploads.materialMaxMb, 'number');
  assert.equal(res.body.assistant.mode, 'offline stand-in (AI_FAKE=1)');
  const text = JSON.stringify(res.body);
  for (const secret of [process.env.JWT_SECRET, process.env.OPENAI_API_KEY, process.env.ANTHROPIC_API_KEY,
    process.env.DATABASE_URL]) {
    if (secret) assert.ok(!text.includes(secret));
  }
});

// ---------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------

test('search: signed in, 2–100 characters (top bar)', async () => {
  assert.equal((await request(app).get('/api/search?q=cabin')).status, 401);
  for (const q of ['', 'a', 'x'.repeat(101)]) {
    const res = await omar().get(`/api/search?q=${q}`);
    assert.equal(res.status, 400, q);
    assert.equal(res.body.error.code, 'VALIDATION');
  }
});

test('search: each role finds only what it may already see (NFR07)', async () => {
  // Yousef (Ground Operations) has no Cabin Safety plan: nothing about it.
  let res = await as('trainee3@rj.com').get('/api/search?q=cabin');
  assert.equal(res.status, 200);
  assert.deepEqual([res.body.results.courses, res.body.results.plans, res.body.results.people], [[], [], []]);

  // Omar has it, so he finds the plan and its courses, but never people.
  res = await omar().get('/api/search?q=evacuation');
  assert.deepEqual(res.body.results.courses.map(c => c.name), ['Emergency Evacuation Procedures']);
  res = await omar().get('/api/search?q=omar');
  assert.deepEqual(res.body.results.people, []);

  // A trainer finds every plan and active trainees, not staff.
  res = await trainer().get('/api/search?q=cabin');
  assert.ok(res.body.results.plans.some(p => p.name === CABIN));
  res = await trainer().get('/api/search?q=rj.com');
  assert.ok(res.body.results.people.length > 0);
  assert.ok(res.body.results.people.every(p => p.role === 'Trainee' && p.isActive));
  res = await trainer().get('/api/search?q=huda');          // deactivated
  assert.deepEqual(res.body.results.people, []);

  // An admin finds people of every role, deactivated ones too.
  res = await admin().get('/api/search?q=admin');
  assert.ok(res.body.results.people.some(p => p.role === 'Admin'));
  res = await admin().get('/api/search?q=huda');
  assert.equal(res.body.results.people[0].isActive, false);

  // LIKE wildcards are matched literally.
  res = await admin().get('/api/search?q=%25%25');
  assert.deepEqual(res.body.results.people, []);
});

// ---------------------------------------------------------------------
// System Health: live numbers
// ---------------------------------------------------------------------

test('system health: API latency and active users (GP1 Fig. 34)', async () => {
  await omar().get('/api/me/plans');
  const res = await admin().get('/api/system/health');
  assert.equal(res.status, 200);
  const s = res.body.checks.server;
  assert.ok(s.apiLatencyMs.samples > 0);
  assert.ok(s.apiLatencyMs.p50 >= 0 && s.apiLatencyMs.p95 >= s.apiLatencyMs.p50);
  assert.ok(s.activeUsers >= 2);                 // at least Omar and the admin
  assert.equal(s.activeWindowMinutes, 15);
  assert.ok(s.requests > 0);
  assert.equal(typeof res.body.checks.sopIndex.total, 'number');
});

// ---------------------------------------------------------------------
// Draft → Published plans
// ---------------------------------------------------------------------

test('plans: a new plan is a draft until published (GP1 Fig. 23, FR8)', async () => {
  const created = await trainer().post('/api/plans', {
    name: 'Winter Operations', startDate: '2026-12-01', dueDate: '2027-03-01',
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.plan.status, 'draft');
  const id = created.body.plan.id;

  // Not assignable, and nothing to publish yet.
  let res = await trainer().post(`/api/plans/${id}/assignments`, { traineeIds: [ids['trainee@rj.com']] });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'PLAN_NOT_PUBLISHED');
  res = await trainer().post(`/api/plans/${id}/publish`);
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'PLAN_HAS_NO_COURSES');

  // Trainees cannot publish; filters work.
  assert.equal((await omar().post(`/api/plans/${id}/publish`)).status, 403);
  res = await trainer().get('/api/plans?status=draft');
  assert.deepEqual(res.body.plans.map(p => p.name), ['Winter Operations']);
  assert.equal((await trainer().get('/api/plans?status=archived')).status, 400);

  const course = await request(app).post('/api/courses').set(trainer().auth)
    .field('planId', id).field('name', 'De-icing Basics');
  assert.equal(course.status, 201);

  const before = await auditCount('PLAN_PUBLISHED');
  res = await trainer().post(`/api/plans/${id}/publish`);
  assert.equal(res.status, 200);
  assert.equal(res.body.plan.status, 'published');
  assert.equal(await auditCount('PLAN_PUBLISHED'), before + 1);
  assert.equal((await trainer().post(`/api/plans/${id}/publish`)).body.error.code, 'PLAN_ALREADY_PUBLISHED');

  res = await trainer().post(`/api/plans/${id}/assignments`, { traineeIds: [ids['trainee@rj.com']] });
  assert.equal(res.status, 200);
  assert.equal(res.body.assigned.length, 1);
});

// ---------------------------------------------------------------------
// Quiz attempts, suggestions, activity
// ---------------------------------------------------------------------

test('quiz: every attempt is stored with the questions answered wrongly (migration 006)', async () => {
  const firstAid = courses[CABIN][2];
  const lesson = lessons.find(lessons.toLessonUrl('in-flight-first-aid'));
  const right = lesson.questions.map(q => q.answer);
  const wrong = right.map((a, i) => (i < 2 ? (a + 1) % lesson.questions[i].options.length : a));

  assert.equal((await omar().put(`/api/me/courses/${firstAid}/lesson-progress`, { sectionsRead: 3 })).status, 200);

  let res = await omar().post(`/api/me/courses/${firstAid}/quiz`, { answers: wrong });
  assert.equal(res.status, 200);
  assert.equal(res.body.result.passed, false);
  assert.equal(res.body.attempts.length, 1);
  const { rows } = await db.query(
    'SELECT score, total, passed, wrong_question_ids FROM quiz_attempts WHERE trainee_id = $1 AND course_id = $2',
    [ids['trainee@rj.com'], firstAid]);
  assert.deepEqual(rows, [{ score: 3, total: 5, passed: false, wrong_question_ids: ['q1', 'q2'] }]);

  // The failed lesson is suggested on the dashboard (or kept by a more urgent reason).
  res = await omar().get('/api/me/recommendations');
  const suggestion = res.body.suggestions.find(s => s.courseId === firstAid);
  assert.ok(suggestion);
  assert.ok(['overdue', 'due_soon', 'quiz_failed'].includes(suggestion.kind));

  res = await omar().post(`/api/me/courses/${firstAid}/quiz`, { answers: right });
  assert.equal(res.body.result.passed, true);
  res = await omar().get(`/api/me/courses/${firstAid}/lesson`);
  assert.deepEqual(res.body.attempts.map(a => [a.score, a.passed]), [[5, true], [3, false]]);
});

test('suggestions: a failed quiz ranks after deadlines and before "continue" (Phase 12 rule)', () => {
  const NOW = new Date(2026, 11, 7);
  const course = (id, status) => ({ id, name: id, status, completionPct: status === 'completed' ? 100 : 75 });
  const plan = (name, dueDate, list) => ({
    planId: name, planName: name, dueDate, status: 'in_progress', overdue: false, upcoming: false,
    totalCourses: list.length, courses: list,
  });
  const picked = pickCandidates([
    plan('Far', '2027-06-01', [course('started-one', 'in_progress')]),
    plan('Other', '2027-06-01', [course('done', 'completed'), course('lesson', 'in_progress'), course('later', 'not_started')]),
  ], [], NOW, ['lesson']);
  assert.deepEqual(picked.map(p => [p.courseId, p.kind]), [['lesson', 'quiz_failed'], ['started-one', 'continue']]);
  assert.match(picked[0].reason, /quiz/);
});

test('activity: my recent progress, quizzes, feedback and assignments, newest first (Fig. 29)', async () => {
  assert.equal((await trainer().get('/api/me/activity')).status, 403);
  const res = await omar().get('/api/me/activity');
  assert.equal(res.status, 200);
  const { activity } = res.body;
  assert.ok(activity.length > 0 && activity.length <= 8);
  const times = activity.map(a => new Date(a.at).getTime());
  assert.deepEqual(times, [...times].sort((a, b) => b - a));
  assert.ok(activity.some(a => a.type === 'quiz' && a.passed === true));
  assert.ok(activity.every(a => ['progress', 'quiz', 'feedback', 'assigned'].includes(a.type)));
});

// ---------------------------------------------------------------------
// Certificates
// ---------------------------------------------------------------------

test('certificate: a PDF for my completed plan only (Training Materials)', async () => {
  const url = id => `/api/me/plans/${id}/certificate`;
  assert.equal((await trainer().get(url(plans[SERVICE]))).status, 403);
  let res = await omar().get(url(plans[SERVICE]));                   // Omar has not finished it
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'PLAN_NOT_COMPLETED');
  res = await omar().get(url(RANDOM_UUID));
  assert.equal(res.status, 404);
  assert.equal(res.body.error.code, 'PLAN_NOT_FOUND');
  assert.equal((await omar().get(url('not-a-uuid'))).status, 400);

  res = await lina().get(url(plans[SERVICE])).buffer(true).parse(binary);   // Lina finished it
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-type'], 'application/pdf');
  assert.match(res.headers['content-disposition'], /attachment; filename="rj-certificate-customer-service-excellence\.pdf"/);
  assert.equal(res.headers['cache-control'], 'no-store');
  const text = await pdfTextOf(res.body);
  assert.match(text, /Certificate of Completion/);
  assert.match(text, /Lina Saleh/);
  assert.match(text, /Customer Service Excellence/);
  assert.match(text, /RJ-\d{4}-[0-9A-F]{8}/);
});

// ---------------------------------------------------------------------
// Feedback date
// ---------------------------------------------------------------------

test('feedback: saving sets submitted_at; the Feedback report filters by it (Table 31)', async () => {
  const course = courses[CABIN][0];
  const before = await admin().get('/api/reports/feedback');
  const ratingsBefore = before.body.summary.find(s => s.label === 'Ratings').value;

  const res = await omar().put(`/api/me/courses/${course}/feedback`, { rating: 4, comment: 'Updated after the drill.' });
  assert.equal(res.status, 200);
  const { rows } = await db.query(
    'SELECT submitted_at > NOW() - INTERVAL \'1 minute\' AS fresh FROM feedback WHERE trainee_id = $1 AND course_id = $2',
    [ids['trainee@rj.com'], course]);
  assert.equal(rows[0].fresh, true);

  const today = new Date().toISOString().slice(0, 10);
  const recent = await admin().get(`/api/reports/feedback?from=${today}`);
  assert.equal(recent.status, 200);
  assert.equal(recent.body.summary.find(s => s.label === 'Ratings').value, 1);
  assert.deepEqual(recent.body.filters, [{ label: 'Period', value: `From ${today}` }]);
  const all = await admin().get('/api/reports/feedback');
  assert.equal(all.body.summary.find(s => s.label === 'Ratings').value, ratingsBefore);
  assert.equal((await admin().get('/api/reports/feedback?from=2026-02-30')).status, 400);
  assert.equal((await admin().get('/api/reports/feedback?from=2026-12-10&to=2026-12-01')).status, 400);
});

// ---------------------------------------------------------------------
// Analytics
// ---------------------------------------------------------------------

test('analytics: Avg. Quiz Score and Pass Rate come from quiz_attempts (Fig. 32, FR14)', async () => {
  const { rows: [q] } = await db.query(
    `SELECT ROUND(AVG(score * 100.0 / total))::int AS avg, COUNT(*)::int AS n,
            ROUND(100.0 * COUNT(*) FILTER (WHERE passed) / COUNT(*))::int AS pass
       FROM quiz_attempts qa JOIN users u ON u.user_id = qa.trainee_id AND u.is_active`);
  const res = await trainer().get('/api/analytics/overview');
  assert.equal(res.status, 200);
  assert.equal(res.body.summary.avgQuizScore, q.avg);
  assert.equal(res.body.summary.quizPassRate, q.pass);
  assert.equal(res.body.summary.quizAttempts, q.n);
});

test('knowledge gaps: a quiz failed often is a gap, with its most missed question (FR16)', async () => {
  const disruptions = courses[SERVICE][1];
  // Three more failed attempts by Omar on q4, on top of Lina's seeded fail.
  for (let i = 0; i < 3; i += 1) {
    await db.query(
      `INSERT INTO quiz_attempts (trainee_id, course_id, score, total, passed, wrong_question_ids)
       VALUES ($1, $2, 3, 5, FALSE, '{q1,q4}')`, [ids['trainee@rj.com'], disruptions]);
  }
  const res = await trainer().get('/api/analytics/overview');
  const gap = res.body.knowledgeGaps.gaps.find(g => g.courseId === disruptions);
  assert.ok(gap, 'Managing Flight Disruptions should be a gap');
  assert.equal(gap.quiz.attempts, 5);
  assert.equal(gap.quiz.failRatePct, 80);
  assert.equal(gap.quiz.mostMissed.questionId, 'q4');
  assert.equal(gap.quiz.mostMissed.text, 'Which passengers should be rebooked first?');
  assert.equal(gap.severity, 'high');

  // The Knowledge Gaps report shows the same signal and suggests an action.
  const report = await trainer().get('/api/reports/knowledge-gaps');
  assert.equal(report.status, 200);
  const row = report.body.sections[0].rows.find(r => r.topic === 'Managing Flight Disruptions');
  assert.equal(row.quizFailRate, 80);
  assert.equal(row.severity, 'High');
  assert.match(row.action, /Revise the lesson/);
});

test('analytics ROI: completion trend and cost vs outcome (Fig. 33)', async () => {
  const res = await admin().get('/api/analytics/roi');
  assert.equal(res.status, 200);
  const trend = res.body.completionTrend;
  assert.equal(trend.length, 12);
  assert.ok(trend.every(w => /^\d{4}-\d{2}-\d{2}$/.test(w.weekStart)));
  const { rows: [c] } = await db.query(
    `SELECT COUNT(*)::int AS n FROM progress pr JOIN users u ON u.user_id = pr.trainee_id AND u.is_active
      WHERE pr.completion_pct = 100 AND pr.last_accessed > date_trunc('week', NOW()) - INTERVAL '11 weeks'`);
  assert.equal(trend.reduce((s, w) => s + w.coursesCompleted, 0), c.n);

  const plan = res.body.costVsOutcome.find(p => p.planName === SERVICE);
  assert.ok(plan);
  assert.equal(plan.cost, Math.round(plan.trainingHours * res.body.model.costPerTrainingHour));
  assert.ok(plan.avgCompletion >= 0 && plan.avgCompletion <= 100);
});

// ---------------------------------------------------------------------
// Reports (GP1 Table 31)
// ---------------------------------------------------------------------

test('reports: the catalogue follows the role; Admin-only reports refuse trainers (FR17, NFR07)', async () => {
  const staff = ['cohort-progress', 'trainee-progress', 'plan-summary', 'feedback', 'knowledge-gaps', 'roi', 'ai-usage'];
  let res = await trainer().get('/api/reports');
  assert.deepEqual(res.body.reports.map(r => r.id), staff);
  res = await admin().get('/api/reports');
  assert.deepEqual(res.body.reports.map(r => r.id), [...staff, 'user-activity', 'system-health']);

  for (const id of ['user-activity', 'system-health']) {
    res = await trainer().get(`/api/reports/${id}`);
    assert.equal(res.status, 403, id);
    assert.equal(res.body.error.code, 'FORBIDDEN');
    assert.equal((await trainer().get(`/api/reports/${id}/export`)).status, 403);
  }
});

test('reports: Trainee Progress per course, filtered by trainee (Table 31)', async () => {
  let res = await trainer().get(`/api/reports/trainee-progress?traineeId=${ids['trainee2@rj.com']}`);
  assert.equal(res.status, 200);
  const rows = res.body.sections[0].rows;
  assert.deepEqual([...new Set(rows.map(r => r.trainee))], ['Lina Saleh']);
  assert.equal(rows.length, 3);
  assert.ok(rows.every(r => r.status === 'Completed'));
  assert.equal(rows.find(r => r.course === 'Managing Flight Disruptions').quiz, '4 / 5 (passed, 2 tries)');
  assert.deepEqual(res.body.filters, [{ label: 'Trainee', value: 'Lina Saleh' }]);

  res = await trainer().get(`/api/reports/trainee-progress?traineeId=${RANDOM_UUID}`);
  assert.equal(res.status, 404);
  assert.equal(res.body.error.code, 'TRAINEE_NOT_FOUND');
  res = await trainer().get(`/api/reports/trainee-progress?traineeId=${ids['trainer@rj.com']}`);   // not a trainee
  assert.equal(res.status, 404);
});

test('reports: Plan & Course Completion has a per-course section with pass rate (Table 31)', async () => {
  const res = await trainer().get(`/api/reports/plan-summary?planId=${plans[SERVICE]}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.sections[0].rows.length, 1);
  const byCourse = res.body.sections[1].rows;
  assert.deepEqual(byCourse.map(r => r.course),
    ['RJ Service Standards', 'Managing Flight Disruptions', 'Handling Passenger Complaints']);
  const standards = byCourse[0];
  assert.equal(standards.incomplete, standards.enrolled - standards.completed);
  assert.equal(byCourse[2].passRate, null);         // not a lesson: no quiz
});

test('reports: User Activity counts sign-ins per account (Admin, Table 31)', async () => {
  let res = await admin().get('/api/reports/user-activity?role=Trainee');
  assert.equal(res.status, 200);
  const rows = res.body.sections[0].rows;
  assert.ok(rows.every(r => r.role === 'Trainee'));
  const { rows: [l] } = await db.query(
    `SELECT COUNT(*)::int AS n FROM audit_logs WHERE action = 'LOGIN' AND actor_id = $1 AND created_at > NOW() - INTERVAL '30 days'`,
    [ids['trainee2@rj.com']]);
  assert.equal(rows.find(r => r.name === 'Lina Saleh').logins, l.n);
  assert.ok(rows.some(r => r.status === 'Deactivated'));
  assert.equal((await admin().get('/api/reports/user-activity?role=Pilot')).status, 400);
});

test('reports: System Health report and its PDF never contain a secret (Admin, Table 31)', async () => {
  let res = await admin().get('/api/reports/system-health');
  assert.equal(res.status, 200);
  assert.equal(res.body.sections[0].rows.length, 8);
  assert.equal(res.body.sections[1].rows.length, 30);
  res = await admin().get('/api/reports/system-health/export').buffer(true).parse(binary);
  assert.equal(res.status, 200);
  const text = await pdfTextOf(res.body);
  assert.match(text, /System Health/);
  for (const secret of [process.env.JWT_SECRET, process.env.OPENAI_API_KEY, process.env.ANTHROPIC_API_KEY]) {
    if (secret) assert.ok(!text.includes(secret));
  }
});

test('reports: ROI by department counts only that department (Table 31)', async () => {
  const { rows: [d] } = await db.query("SELECT dept_id FROM departments WHERE dept_name = 'Cabin Crew'");
  const all = await admin().get('/api/reports/roi');
  const cabin = await admin().get(`/api/reports/roi?departmentId=${d.dept_id}`);
  assert.equal(cabin.status, 200);
  assert.deepEqual(cabin.body.filters, [{ label: 'Department', value: 'Cabin Crew' }]);
  assert.ok(cabin.body.sections[0].rows.every(r => r.department === 'Cabin Crew'));
  assert.ok(cabin.body.sections[0].rows.length < all.body.sections[0].rows.length);
  assert.equal((await admin().get(`/api/reports/roi?departmentId=${RANDOM_UUID}`)).status, 404);
});

// ---------------------------------------------------------------------
// Quiz reminders
// ---------------------------------------------------------------------

test('reminders: a read lesson whose quiz is not taken gets one reminder (Phase 9 + 12)', async () => {
  const { sendDueReminders } = require('../services/notificationReminders');
  const standards = courses[SERVICE][0];
  // Omar has read every section of RJ Service Standards, three days ago.
  await db.query(
    `UPDATE progress SET completion_pct = 75, last_accessed = NOW() - INTERVAL '3 days'
      WHERE trainee_id = $1 AND course_id = $2`, [ids['trainee@rj.com'], standards]);

  await sendDueReminders();
  await sendDueReminders();
  const { rows } = await db.query(
    'SELECT message, link FROM notifications WHERE user_id = $1 AND event_key = $2',
    [ids['trainee@rj.com'], `quiz-ready:${standards}`]);
  assert.equal(rows.length, 1);
  assert.match(rows[0].message, /Take its quiz/);
  assert.equal(rows[0].link, `/materials?course=${standards}`);
});
