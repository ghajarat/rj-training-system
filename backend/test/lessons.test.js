// Phase 11 API tests: lessons read in the app, progress that follows the
// reading, and the quiz that completes the course.
//
//   npm test
//
// WARNING: re-runs the migrations and the seed first, so it WIPES the
// database in DATABASE_URL. Dev only.
//
// Seeded lessons (db/seed.js), for Omar Khalil (trainee@rj.com):
//   In-Flight First Aid           Cabin Safety course 3          60 % → 2 sections read
//   RJ Service Standards          Customer Service course 1      30 % → 1 section read
//   Managing Flight Disruptions   Customer Service course 2       0 %, never opened
// Lina Saleh (trainee2@rj.com) has Customer Service only, all 100 %.
const { test, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const request = require('supertest');
const lessons = require('../services/lessons');

const ROOT = path.join(__dirname, '..');
const PASSWORD = process.env.SEED_PASSWORD || 'RJtraining#2026';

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
  };
}
const omar = () => as('trainee@rj.com');
const lina = () => as('trainee2@rj.com');
const trainer = () => as('trainer@rj.com');

const lessonUrl = id => `/api/me/courses/${id}/lesson`;
const readUrl = id => `/api/me/courses/${id}/lesson-progress`;
const quizUrl = id => `/api/me/courses/${id}/quiz`;
const findPlan = (body, name) => body.plans.find(p => p.planName === name);

const firstAid = () => courses[CABIN][2];
const disruptions = () => courses[SERVICE][1];
const correctAnswers = slug => lessons.find(lessons.toLessonUrl(slug)).questions.map(q => q.answer);

async function pctOf(email, courseId) {
  const { rows } = await db.query(
    'SELECT completion_pct FROM progress WHERE trainee_id = $1 AND course_id = $2', [ids[email], courseId]);
  return rows[0]?.completion_pct;
}

before(async () => {
  if (process.env.NODE_ENV === 'production') throw new Error('Refusing to run tests in production.');
  execFileSync('node', ['db/migrate.js'], { cwd: ROOT, stdio: 'ignore' });
  execFileSync('node', ['db/seed.js'], { cwd: ROOT, stdio: 'ignore' });

  app = require('../app');
  db = require('../db');
  // A plan completed through a quiz never needs a real AI service.
  mock.method(require('../services/sentiment'), 'scorePending', async () => 0);

  for (const email of ['trainer@rj.com', 'trainee@rj.com', 'trainee2@rj.com']) {
    const res = await request(app).post('/api/auth/login').send({ email, password: PASSWORD });
    assert.equal(res.status, 200, `seed login failed for ${email}`);
    tokens[email] = res.body.token;
  }
  (await db.query('SELECT user_id, email FROM users')).rows.forEach(r => { ids[r.email] = r.user_id; });
  (await db.query('SELECT plan_id, plan_name FROM training_plans')).rows
    .forEach(r => { plans[r.plan_name] = r.plan_id; });
  (await db.query('SELECT course_id, plan_id FROM courses ORDER BY sequence_order')).rows
    .forEach(r => {
      const name = Object.keys(plans).find(n => plans[n] === r.plan_id);
      (courses[name] ||= []).push(r.course_id);
    });
});

after(async () => {
  await db.pool.end();
});

// ---------------------------------------------------------------------
test('lesson files', async (t) => {
  await t.test('all three load and pass the content checks', () => {
    assert.deepEqual([...lessons.all().keys()].sort(),
      ['in-flight-first-aid', 'managing-flight-disruptions', 'rj-service-standards']);
    for (const lesson of lessons.all().values()) {
      assert.equal(lesson.sections.length, lessons.SECTION_COUNT);
    }
  });

  await t.test('reading maps onto the progress steps', () => {
    assert.deepEqual([0, 1, 2, 3].map(lessons.pctForSections), [0, 25, 50, 75]);
    assert.deepEqual([null, 0, 30, 60, 75, 100].map(lessons.sectionsReadFor), [0, 0, 1, 2, 3, 3]);
  });
});

// ---------------------------------------------------------------------
test('who can read a lesson', async (t) => {
  await t.test('trainers do not use the trainee API → 403', async () => {
    assert.equal((await trainer().get(lessonUrl(firstAid()))).status, 403);
  });

  await t.test('a lesson outside my plans → 404 COURSE_NOT_FOUND', async () => {
    const res = await lina().get(lessonUrl(firstAid()));
    assert.equal(res.status, 404);
    assert.equal(res.body.error.code, 'COURSE_NOT_FOUND');
    assert.equal((await lina().put(readUrl(firstAid()), { sectionsRead: 1 })).status, 404);
    assert.equal((await lina().post(quizUrl(firstAid()), { answers: correctAnswers('in-flight-first-aid') })).status, 404);
    assert.equal(await pctOf('trainee2@rj.com', firstAid()), undefined);
  });

  await t.test('a course that is not a lesson → 404 NO_LESSON', async () => {
    const res = await omar().get(lessonUrl(courses[CABIN][0]));   // the PDF course
    assert.equal(res.status, 404);
    assert.equal(res.body.error.code, 'NO_LESSON');
  });

  await t.test('malformed id → 400', async () => {
    assert.equal((await omar().get(lessonUrl('not-a-uuid'))).status, 400);
  });
});

// ---------------------------------------------------------------------
test('reading a lesson', async (t) => {
  await t.test('the plan list marks lesson courses', async () => {
    const res = await omar().get('/api/me/plans');
    assert.equal(findPlan(res.body, CABIN).courses[2].material.type, 'lesson');
    assert.equal(findPlan(res.body, CABIN).courses[2].material.url, null);
    assert.deepEqual(findPlan(res.body, SERVICE).courses.map(c => c.material?.type ?? null), ['lesson', 'lesson', null]);
  });

  await t.test('sections and questions are sent, the answers are not', async () => {
    const res = await omar().get(lessonUrl(disruptions()));
    assert.equal(res.status, 200);
    const { lesson } = res.body;
    assert.equal(lesson.title, 'Managing Flight Disruptions');
    assert.equal(lesson.sections.length, 3);
    assert.equal(lesson.questions.length, 5);
    assert.equal(lesson.passMark, 4);
    for (const q of lesson.questions) assert.deepEqual(Object.keys(q).sort(), ['id', 'options', 'text']);
    assert.doesNotMatch(JSON.stringify(res.body), /"answer"|explanation/);
    assert.equal(res.body.sectionsRead, 0);
    assert.equal(res.body.passed, false);
  });

  await t.test('resumes from seeded progress that is not on a step (60 % → 2 sections)', async () => {
    const res = await omar().get(lessonUrl(firstAid()));
    assert.equal(res.body.sectionsRead, 2);
    assert.equal(res.body.completionPct, 60);
  });

  await t.test('sectionsRead must be 0..3', async () => {
    for (const sectionsRead of [-1, 4, 1.5, 'abc', null, '', undefined]) {
      const res = await omar().put(readUrl(disruptions()), { sectionsRead });
      assert.equal(res.status, 400, String(sectionsRead));
      assert.equal(res.body.error.code, 'VALIDATION');
    }
  });

  await t.test('opening marks the course started; each section is one step', async () => {
    let res = await omar().put(readUrl(disruptions()), { sectionsRead: 0 });
    assert.equal(res.status, 200);
    assert.equal(findPlan(res.body, SERVICE).courses[1].status, 'started');
    res = await omar().put(readUrl(disruptions()), { sectionsRead: 1 });
    assert.equal(findPlan(res.body, SERVICE).courses[1].completionPct, 25);
    res = await omar().put(readUrl(disruptions()), { sectionsRead: 2 });
    assert.equal(findPlan(res.body, SERVICE).courses[1].completionPct, 50);
    assert.equal(findPlan(res.body, SERVICE).courses[1].status, 'in_progress');
  });

  await t.test('re-reading an earlier section never lowers progress', async () => {
    const res = await omar().put(readUrl(disruptions()), { sectionsRead: 1 });
    assert.equal(findPlan(res.body, SERVICE).courses[1].completionPct, 50);
  });

  await t.test('progress cannot be set by hand on a lesson → 409 LESSON_COURSE', async () => {
    for (const completionPct of [75, 100]) {
      const res = await omar().put(`/api/me/courses/${disruptions()}/progress`, { completionPct });
      assert.equal(res.status, 409);
      assert.equal(res.body.error.code, 'LESSON_COURSE');
    }
    assert.equal(await pctOf('trainee@rj.com', disruptions()), 50);
  });
});

// ---------------------------------------------------------------------
test('the quiz', async (t) => {
  const answers = () => correctAnswers('managing-flight-disruptions');

  await t.test('locked until every section is read → 409 LESSON_NOT_FINISHED', async () => {
    const res = await omar().post(quizUrl(disruptions()), { answers: answers() });
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'LESSON_NOT_FINISHED');
    assert.equal(await pctOf('trainee@rj.com', disruptions()), 50);
  });

  await t.test('reading the last section unlocks it (75 %)', async () => {
    const res = await omar().put(readUrl(disruptions()), { sectionsRead: 3 });
    assert.equal(findPlan(res.body, SERVICE).courses[1].completionPct, 75);
  });

  await t.test('every question must be answered with a valid option', async () => {
    const bad = [undefined, 'a,b', [], [0, 1, 2], [0, 1, 2, 3, 9], [0, 1, 2, 3, -1], [0, 1, 2, 3, 1.5], [0, 1, 2, 3, null]];
    for (const a of bad) {
      const res = await omar().post(quizUrl(disruptions()), { answers: a });
      assert.equal(res.status, 400, JSON.stringify(a));
      assert.equal(res.body.error.code, 'VALIDATION');
    }
  });

  await t.test('a fail shows which were wrong, not the right answers, and changes nothing', async () => {
    const wrong = answers().map(a => (a + 1) % 4);
    const res = await omar().post(quizUrl(disruptions()), { answers: wrong });
    assert.equal(res.status, 200);
    const { result } = res.body;
    assert.equal(result.passed, false);
    assert.equal(result.score, 0);
    assert.equal(result.total, 5);
    assert.ok(result.results.every(r => r.correct === false && !('correctAnswer' in r) && !('explanation' in r)));
    assert.equal(await pctOf('trainee@rj.com', disruptions()), 75);
  });

  await t.test('3 of 5 is below the pass mark of 4', async () => {
    const a = answers();
    a[0] = (a[0] + 1) % 4;
    a[1] = (a[1] + 1) % 4;
    const res = await omar().post(quizUrl(disruptions()), { answers: a });
    assert.equal(res.body.result.score, 3);
    assert.equal(res.body.result.passed, false);
  });

  await t.test('4 of 5 passes: the course is completed and the answers are explained', async () => {
    const a = answers();
    a[4] = (a[4] + 1) % 4;
    const res = await omar().post(quizUrl(disruptions()), { answers: a });
    assert.equal(res.status, 200);
    const { result } = res.body;
    assert.equal(result.score, 4);
    assert.equal(result.passed, true);
    assert.deepEqual(result.results.map(r => r.correct), [true, true, true, true, false]);
    assert.ok(result.results.every(r => Number.isInteger(r.correctAnswer) && r.explanation));
    const course = findPlan(res.body, SERVICE).courses[1];
    assert.equal(course.completionPct, 100);
    assert.equal(course.status, 'completed');
  });

  await t.test('after passing, re-reading or failing again keeps 100 %', async () => {
    await omar().put(readUrl(disruptions()), { sectionsRead: 1 });
    await omar().post(quizUrl(disruptions()), { answers: answers().map(a => (a + 1) % 4) });
    assert.equal(await pctOf('trainee@rj.com', disruptions()), 100);
    assert.equal((await omar().get(lessonUrl(disruptions()))).body.passed, true);
  });

  await t.test('passing the last lesson completes the plan', async () => {
    const standards = courses[SERVICE][0];
    await omar().put(`/api/me/courses/${courses[SERVICE][2]}/progress`, { completionPct: 100 });
    await omar().put(readUrl(standards), { sectionsRead: 3 });
    const res = await omar().post(quizUrl(standards), { answers: correctAnswers('rj-service-standards') });
    assert.equal(res.body.result.passed, true);
    assert.equal(findPlan(res.body, SERVICE).status, 'completed');
    const { rows: [a] } = await db.query(
      'SELECT status FROM plan_assignments WHERE plan_id = $1 AND trainee_id = $2',
      [plans[SERVICE], ids['trainee@rj.com']]);
    assert.equal(a.status, 'completed');
  });

  await t.test('my quiz never touches another trainee\'s progress', async () => {
    assert.equal(await pctOf('trainee2@rj.com', disruptions()), 100);
  });
});

// ---------------------------------------------------------------------
test('trainer side', async (t) => {
  await t.test('courses can be filtered by type=lesson', async () => {
    const res = await trainer().get('/api/courses?type=lesson');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.courses.map(c => c.name).sort(),
      ['In-Flight First Aid', 'Managing Flight Disruptions', 'RJ Service Standards']);
    assert.ok(res.body.courses.every(c => c.material.type === 'lesson'));
  });

  await t.test('a lesson has no file to download', async () => {
    const res = await trainer().get(`/api/courses/${firstAid()}/material`);
    assert.equal(res.status, 404);
    assert.equal(res.body.error.code, 'NO_FILE');
    assert.match(res.body.error.message, /lesson/);
  });
});
