// Phase 10 performance test: adds 200 load-test users (180 trainees,
// 15 trainers, 5 admins) so scripts/load-test.js can sign in 200 DIFFERENT
// people at once, as the GP1 target of 200 concurrent users describes.
//
//   npm run db:seed            (normal demo data first)
//   npm run loadtest:seed      (this file; run it again to start fresh)
//   ... run the load test ...
//   npm run db:seed            (removes the load-test users again)
//
// Every load-test user has an email starting "load." and ending "@rj.test",
// and the seed password. Re-running deletes the previous ones first. Each
// trainee is assigned two existing plans with some progress, so their pages
// return realistic amounts of data. Refuses to run in production.
require('dotenv').config();
const bcrypt = require('bcrypt');
const db = require('./index');

const SEED_PASSWORD = process.env.SEED_PASSWORD || 'RJtraining#2026';
const COUNTS = { Trainee: 180, Trainer: 15, Admin: 5 };
const STEPS = [0, 25, 50, 75, 100];

async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('Refusing to seed load-test users in production.');

  // One hash for all: hashing 200 passwords at 12 rounds would take about a
  // minute and proves nothing. Sign-in still runs a full bcrypt check each time.
  const hash = await bcrypt.hash(SEED_PASSWORD, 12);

  await db.transaction(async (client) => {
    const removed = await client.query("DELETE FROM users WHERE email LIKE 'load.%@rj.test'");
    if (removed.rowCount) console.log(`Removed ${removed.rowCount} earlier load-test users.`);

    const roles = Object.fromEntries((await client.query('SELECT role_id, role_name FROM roles')).rows
      .map(r => [r.role_name, r.role_id]));
    const depts = (await client.query('SELECT dept_id FROM departments ORDER BY dept_name')).rows.map(r => r.dept_id);
    // Plans that are already running (assignable), with their courses.
    const plans = (await client.query(
      `SELECT p.plan_id, ARRAY_AGG(c.course_id ORDER BY c.sequence_order) AS course_ids
         FROM training_plans p JOIN courses c ON c.plan_id = p.plan_id
        WHERE p.end_date >= CURRENT_DATE AND p.start_date <= CURRENT_DATE
        GROUP BY p.plan_id ORDER BY p.plan_id`)).rows;
    if (plans.length < 2) throw new Error('Not enough plans to assign. Run npm run db:seed first.');

    let n = 0;
    for (const [role, count] of Object.entries(COUNTS)) {
      for (let i = 1; i <= count; i++) {
        n += 1;
        const label = String(n).padStart(3, '0');
        const { rows: [user] } = await client.query(
          `INSERT INTO users (role_id, dept_id, full_name, email, password_hash)
           VALUES ($1, $2, $3, $4, $5) RETURNING user_id`,
          [roles[role], depts[n % depts.length], `Load ${role} ${label}`, `load.${role.toLowerCase()}.${label}@rj.test`, hash]);
        if (role !== 'Trainee') continue;

        for (const plan of [plans[n % plans.length], plans[(n + 1) % plans.length]]) {
          await client.query(
            "INSERT INTO plan_assignments (plan_id, trainee_id, assigned_date, status) VALUES ($1, $2, CURRENT_DATE, 'active')",
            [plan.plan_id, user.user_id]);
          // Deterministic spread of progress: the first course(s) partly done.
          for (const [k, courseId] of plan.course_ids.entries()) {
            const pct = STEPS[(n + k) % STEPS.length];
            if (k > 1 || pct === 0) continue;
            await client.query(
              'INSERT INTO progress (trainee_id, course_id, completion_pct, last_accessed) VALUES ($1, $2, $3, NOW())',
              [user.user_id, courseId, pct]);
          }
        }
      }
    }
    console.log(`Added ${n} load-test users (${Object.entries(COUNTS).map(([r, c]) => `${c} ${r}s`).join(', ')}).`);
    console.log('Emails: load.trainee.001@rj.test … load.admin.200@rj.test, seed password.');
  });
}

main()
  .catch((err) => {
    console.error('Load-test seed failed:', err.message);
    process.exitCode = 1;
  })
  .finally(() => db.pool.end());
