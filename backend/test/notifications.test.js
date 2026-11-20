// Phase 9 tests: in-app notifications.
//
//   npm test
//
// WARNING: re-runs the migrations and the seed first, so it WIPES the
// database in DATABASE_URL. Dev only. Uses db/seed.js alone; the seeded
// notifications are listed in that file.
process.env.AI_FAKE = '1';

const { test, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const request = require('supertest');

const ROOT = path.join(__dirname, '..');
const PASSWORD = process.env.SEED_PASSWORD || 'RJtraining#2026';
const RANDOM_UUID = '00000000-0000-4000-8000-000000000000';

const notifications = require('../services/notifications');

let app;
let db;
let ingest;
let reminders;
const tokens = {};
const ids = {};
const plans = {};     // plan name → id
const courses = {};   // plan name → [course id in plan order]

const CABIN = 'Cabin Safety Recurrent 2026';
const SERVICE = 'Customer Service Excellence';
const AVSEC = 'Aviation Security Refresher';
const GROUND = 'Ground Handling Fundamentals';

function as(email) {
  const auth = { Authorization: `Bearer ${tokens[email]}` };
  return {
    get: url => request(app).get(url).set(auth),
    post: (url, body) => request(app).post(url).set(auth).send(body),
    put: (url, body) => request(app).put(url).set(auth).send(body),
    patch: (url, body) => request(app).patch(url).set(auth).send(body),
    upload: (url, fields, file) => {
      let req = request(app).post(url).set(auth);
      for (const [key, value] of Object.entries(fields)) req = req.field(key, value);
      if (file) req = req.attach('file', file.buffer, file.name);
      return req;
    },
  };
}

// Every notification of a user, newest first, straight from the database.
async function rowsOf(email) {
  const { rows } = await db.query(
    'SELECT * FROM notifications WHERE user_id = $1 ORDER BY created_at DESC', [ids[email]]);
  return rows;
}

const withText = (rows, text) => rows.filter(r => r.message.includes(text));

before(async () => {
  if (process.env.NODE_ENV === 'production') throw new Error('Refusing to run tests in production.');
  execFileSync('node', ['db/migrate.js'], { cwd: ROOT, stdio: 'ignore' });
  execFileSync('node', ['db/seed.js'], { cwd: ROOT, stdio: 'ignore' });

  app = require('../app');
  db = require('../db');
  ingest = require('../services/rag/ingest');
  reminders = require('../services/notificationReminders');
  // Feedback saves start sentiment scoring; not needed here.
  mock.method(require('../services/sentiment'), 'scorePending', async () => 0);

  for (const email of ['admin@rj.com', 'trainer@rj.com', 'trainee@rj.com', 'trainee2@rj.com', 'trainee3@rj.com']) {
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
  await ingest.whenIdle();
  await db.pool.end();
});

// ---------------------------------------------------------------------
// Units
// ---------------------------------------------------------------------

test('links: only paths inside the app are accepted', () => {
  assert.ok(notifications.isAppLink('/plans/123'));
  assert.ok(notifications.isAppLink('/materials?plan=1'));
  for (const bad of ['https://evil.example', '//evil.example', 'plans/1', '', null, `/${'a'.repeat(300)}`]) {
    assert.equal(notifications.isAppLink(bad), false, String(bad));
  }
});

test('dates are written the same way on every server', () => {
  assert.equal(notifications.formatDay('2026-12-04'), '4 Dec 2026');
  assert.equal(notifications.formatDay('2027-01-31'), '31 Jan 2027');
});

test('the database refuses an outside link too', async () => {
  for (const link of ['https://evil.example', '//evil.example']) {
    await assert.rejects(
      db.query('INSERT INTO notifications (user_id, message, link) VALUES ($1, $2, $3)',
        [ids['trainee@rj.com'], 'x', link]),
      /chk_notifications_link/);
  }
});

// ---------------------------------------------------------------------
// API: reading and marking
// ---------------------------------------------------------------------

test('signed-out users are refused', async () => {
  assert.equal((await request(app).get('/api/notifications')).status, 401);
  assert.equal((await request(app).post('/api/notifications/read-all')).status, 401);
});

test('every role sees its own notifications, newest first', async () => {
  const omar = await as('trainee@rj.com').get('/api/notifications');
  assert.equal(omar.status, 200);
  assert.equal(omar.body.notifications.length, 3);
  assert.equal(omar.body.unreadCount, 1);
  const times = omar.body.notifications.map(n => new Date(n.createdAt).getTime());
  assert.deepEqual(times, [...times].sort((a, b) => b - a));
  const first = omar.body.notifications[0];
  assert.deepEqual(Object.keys(first).sort(), ['createdAt', 'id', 'isRead', 'link', 'message']);
  assert.match(first.message, /Ground Handling Fundamentals/);
  assert.equal(first.link, `/materials?plan=${plans[GROUND]}`);

  const trainer = await as('trainer@rj.com').get('/api/notifications');
  assert.equal(trainer.status, 200);
  assert.equal(trainer.body.unreadCount, 2);
  assert.ok(trainer.body.notifications.every(n => !n.message.includes('You have been assigned')));

  const admin = await as('admin@rj.com').get('/api/notifications');
  assert.equal(admin.status, 200);
  assert.deepEqual(admin.body.notifications, []);
  assert.equal(admin.body.unreadCount, 0);
});

test('list: unread filter, paging and validation', async () => {
  const unread = await as('trainee@rj.com').get('/api/notifications?status=unread');
  assert.equal(unread.body.notifications.length, 1);
  assert.equal(unread.body.pagination.total, 1);
  assert.ok(unread.body.notifications.every(n => !n.isRead));

  const paged = await as('trainee@rj.com').get('/api/notifications?pageSize=2&page=2');
  assert.equal(paged.body.notifications.length, 1);
  assert.equal(paged.body.pagination.totalPages, 2);

  for (const qs of ['status=old', 'pageSize=500', 'page=0']) {
    const res = await as('trainee@rj.com').get(`/api/notifications?${qs}`);
    assert.equal(res.status, 400, qs);
    assert.equal(res.body.error.code, 'VALIDATION');
  }
});

test('mark one read and unread; someone else’s answers 404', async () => {
  const [mine] = (await as('trainee@rj.com').get('/api/notifications?status=unread')).body.notifications;

  const read = await as('trainee@rj.com').patch(`/api/notifications/${mine.id}`, { isRead: true });
  assert.equal(read.status, 200);
  assert.equal(read.body.notification.isRead, true);
  assert.equal(read.body.unreadCount, 0);

  const unread = await as('trainee@rj.com').patch(`/api/notifications/${mine.id}`, { isRead: false });
  assert.equal(unread.body.unreadCount, 1);

  // Lina cannot touch Omar's, and cannot tell it exists.
  const other = await as('trainee2@rj.com').patch(`/api/notifications/${mine.id}`, { isRead: true });
  assert.equal(other.status, 404);
  assert.equal(other.body.error.code, 'NOTIFICATION_NOT_FOUND');
  assert.equal((await as('trainee@rj.com').get('/api/notifications')).body.unreadCount, 1);

  assert.equal((await as('trainee@rj.com').patch(`/api/notifications/${RANDOM_UUID}`, { isRead: true })).status, 404);
  assert.equal((await as('trainee@rj.com').patch('/api/notifications/not-an-id', { isRead: true })).status, 400);
  const bad = await as('trainee@rj.com').patch(`/api/notifications/${mine.id}`, { isRead: 'yes' });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.code, 'VALIDATION');
});

test('read-all marks only my own', async () => {
  const before = (await as('trainer@rj.com').get('/api/notifications')).body.unreadCount;
  const res = await as('trainee@rj.com').post('/api/notifications/read-all');
  assert.equal(res.status, 200);
  assert.equal(res.body.updated, 1);
  assert.equal(res.body.unreadCount, 0);
  assert.equal((await as('trainee@rj.com').get('/api/notifications')).body.unreadCount, 0);
  assert.equal((await as('trainer@rj.com').get('/api/notifications')).body.unreadCount, before);
});

// ---------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------

test('assigning a plan tells the trainee once', async () => {
  const assign = () => as('trainer@rj.com').post(`/api/plans/${plans[GROUND]}/assignments`,
    { traineeIds: [ids['trainee2@rj.com']] });
  assert.equal((await assign()).status, 200);
  let lina = withText(await rowsOf('trainee2@rj.com'), `assigned "${GROUND}"`);
  assert.equal(lina.length, 1);
  assert.equal(lina[0].is_read, false);
  assert.equal(lina[0].link, `/materials?plan=${plans[GROUND]}`);
  assert.match(lina[0].message, /It is due on \d{1,2} [A-Z][a-z]{2} \d{4}\./);

  // Already assigned: skipped, so no second notification.
  assert.deepEqual((await assign()).body.assigned, []);
  lina = withText(await rowsOf('trainee2@rj.com'), `assigned "${GROUND}"`);
  assert.equal(lina.length, 1);
});

test('a new course is announced to the plan’s trainees', async () => {
  const res = await as('trainer@rj.com').upload('/api/courses',
    { planId: plans[SERVICE], name: 'Cultural Awareness Onboard', durationMinutes: '30' });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  for (const email of ['trainee@rj.com', 'trainee2@rj.com']) {
    const rows = withText(await rowsOf(email), '"Cultural Awareness Onboard"');
    assert.equal(rows.length, 1, email);
    assert.equal(rows[0].link, `/materials?plan=${plans[SERVICE]}`);
  }
  // Not trainees of the plan
  assert.equal(withText(await rowsOf('trainee3@rj.com'), 'Cultural Awareness').length, 0);

  // Lina had finished the plan; finishing the new course does not congratulate
  // her a second time (event key from the seed).
  const newId = res.body.course.id;
  const done = await as('trainee2@rj.com').put(`/api/me/courses/${newId}/progress`, { completionPct: 100 });
  assert.equal(done.status, 200);
  assert.equal(withText(await rowsOf('trainee2@rj.com'), `completed every course in "${SERVICE}"`).length, 1);
  assert.equal(withText(await rowsOf('trainer@rj.com'), `Lina Saleh completed "${SERVICE}"`).length, 1);
});

test('finishing a plan tells the trainee and the plan’s creator, once', async () => {
  const lastCourse = courses[AVSEC][1];   // Yousef: [100, 20]
  const yousef = as('trainee3@rj.com');
  assert.equal((await yousef.put(`/api/me/courses/${lastCourse}/progress`, { completionPct: 100 })).status, 200);

  const mine = withText(await rowsOf('trainee3@rj.com'), `completed every course in "${AVSEC}"`);
  assert.equal(mine.length, 1);
  assert.equal(mine[0].event_key, `plan-completed:${plans[AVSEC]}`);
  const trainers = withText(await rowsOf('trainer@rj.com'), `Yousef Nasser completed "${AVSEC}"`);
  assert.equal(trainers.length, 1);
  assert.equal(trainers[0].link, `/plans/${plans[AVSEC]}`);

  // Back to 75% and done again: no repeat.
  await yousef.put(`/api/me/courses/${lastCourse}/progress`, { completionPct: 75 });
  await yousef.put(`/api/me/courses/${lastCourse}/progress`, { completionPct: 100 });
  assert.equal(withText(await rowsOf('trainee3@rj.com'), `completed every course in "${AVSEC}"`).length, 1);
  assert.equal(withText(await rowsOf('trainer@rj.com'), `Yousef Nasser completed "${AVSEC}"`).length, 1);
});

test('a 1–2 star rating is flagged to the trainer without the comment', async () => {
  const course = courses[CABIN][1];   // Omar has finished it
  const omar = as('trainee@rj.com');
  const secret = 'the instructor kept checking the phone';
  assert.equal((await omar.put(`/api/me/courses/${course}/feedback`, { rating: 1, comment: secret })).status, 200);

  const flagged = withText(await rowsOf('trainer@rj.com'), 'Omar Khalil rated "Fire Fighting On Board" 1 out of 5');
  assert.equal(flagged.length, 1);
  assert.equal(flagged[0].link, `/plans/${plans[CABIN]}`);
  const all = JSON.stringify(await rowsOf('trainer@rj.com'));
  assert.ok(!all.includes(secret), 'the comment text reached a notification');

  // The same rating again: no repeat. A good rating: nothing.
  await omar.put(`/api/me/courses/${course}/feedback`, { rating: 1, comment: 'edited' });
  await omar.put(`/api/me/courses/${course}/feedback`, { rating: 5 });
  assert.equal(withText(await rowsOf('trainer@rj.com'), 'Omar Khalil rated').length, 1);
});

test('due-date reminders are sent once per plan and due date', async () => {
  const setDue = days => db.query(
    'UPDATE training_plans SET end_date = CURRENT_DATE + $2::int WHERE plan_id = $1', [plans[CABIN], days]);
  const cabinReminders = async () => (await rowsOf('trainee@rj.com'))
    .filter(r => r.message.startsWith(`"${CABIN}" is`));

  await setDue(3);
  assert.equal(await reminders.sendDueReminders(), 1);
  let rows = await cabinReminders();
  assert.equal(rows.length, 1);
  assert.match(rows[0].message, /is due in 3 days, on /);
  assert.equal(rows[0].link, `/materials?plan=${plans[CABIN]}`);

  // Running again sends nothing.
  assert.equal(await reminders.sendDueReminders(), 0);

  // A new due date is a new reminder; so is passing it.
  await setDue(0);
  assert.equal(await reminders.sendDueReminders(), 1);
  assert.match((await cabinReminders())[0].message, /is due today/);
  await setDue(-1);
  assert.equal(await reminders.sendDueReminders(), 1);
  rows = await cabinReminders();
  assert.equal(rows.length, 3);
  assert.match(rows[0].message, /is overdue\. It was due on /);
  assert.equal(await reminders.sendDueReminders(), 0);

  await setDue(56);   // as seeded
});

test('completed plans and deactivated users get no reminders', async () => {
  // Lina has completed Customer Service Excellence again (earlier test).
  await db.query('UPDATE training_plans SET end_date = CURRENT_DATE + 2 WHERE plan_id = $1', [plans[SERVICE]]);
  await reminders.sendDueReminders();
  assert.equal(withText(await rowsOf('trainee2@rj.com'), `"${SERVICE}" is due`).length, 0);
  assert.equal(withText(await rowsOf('trainee@rj.com'), `"${SERVICE}" is due`).length, 1);
  await db.query('UPDATE training_plans SET end_date = CURRENT_DATE + 25 WHERE plan_id = $1', [plans[SERVICE]]);

  const wrote = await notifications.notify(db, { userId: ids['huda.mansour@rj.com'], message: 'hello' });
  assert.equal(wrote, false);
  assert.equal((await rowsOf('huda.mansour@rj.com')).length, 0);
});

test('SOP indexing tells the admin when it is ready or has failed', async () => {
  const admin = as('admin@rj.com');
  const good = Buffer.from('1. Purpose\nThis procedure describes how cabin crew check the galley '
    + 'equipment before every flight, including ovens, boilers and trolleys.\n');
  let res = await admin.upload('/api/documents', { title: 'Galley Checks' }, { buffer: good, name: 'galley.txt' });
  assert.equal(res.status, 202, JSON.stringify(res.body));
  await ingest.whenIdle();
  let rows = withText(await rowsOf('admin@rj.com'), '"Galley Checks"');
  assert.equal(rows.length, 1);
  assert.match(rows[0].message, /is indexed/);
  assert.equal(rows[0].link, '/admin/sop-library');

  res = await admin.upload('/api/documents', { title: 'Too Short' }, { buffer: Buffer.from('Hi.'), name: 'short.txt' });
  assert.equal(res.status, 202, JSON.stringify(res.body));
  await ingest.whenIdle();
  rows = withText(await rowsOf('admin@rj.com'), '"Too Short"');
  assert.equal(rows.length, 1);
  assert.match(rows[0].message, /could not be indexed: No text could be read/);
});
