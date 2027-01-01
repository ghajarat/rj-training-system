// Phase 10 performance test: N concurrent users (default 200, the GP1
// target) use the running API the way the frontend does.
//
//   1. npm run db:seed  then  npm run loadtest:seed       (200 load-test users)
//   2. start the API with fake AI, in its own terminal:
//        $env:AI_FAKE='1'; $env:PORT='5055'; node server.js
//   3. npm run loadtest -- --base http://localhost:5055/api
//   4. npm run db:seed                                     (clean up)
//
// Options (all optional):
//   --users 200        concurrent virtual users (each a different account)
//   --duration 120     seconds of steady use after everyone has signed in
//   --think 1000-3000  pause between two page views, in ms (a person reading)
//   --target-ms 3000   p95 target for a page view (NFR response time)
//   --base URL         API base, localhost only unless --allow-remote
//   --no-chat          leave the AI Assistant out
//
// What one "page view" is: the API calls a screen makes when it opens, sent
// in parallel like the React page does (e.g. My Dashboard = my plans +
// suggestions + notifications). Users are split like the seed: 180 trainees,
// 15 trainers, 5 admins.
//
// Phase 1 measures the sign-in spike (everyone signs in at the same moment;
// bcrypt makes this the most expensive request). Phase 2 is steady use.
// Results: a table per endpoint, page-view percentiles, and a JSON file in
// eval/results/ (not committed).
//
// Run the API with AI_FAKE=1: the test measures OUR server and database.
// With real keys, 200 users would mostly measure the AI providers' rate
// limits (and cost money); the chat latency script covers real AI timing.
const fs = require('fs');
const path = require('path');

const PASSWORD = process.env.SEED_PASSWORD || 'RJtraining#2026';
const RESULTS_DIR = path.join(__dirname, '..', 'eval', 'results');

// ---------------------------------------------------------------- options
function option(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : fallback;
}
const flag = name => process.argv.includes(`--${name}`);

const USERS = Number(option('users', 200));
const DURATION_S = Number(option('duration', 120));
const [THINK_MIN, THINK_MAX] = option('think', '1000-3000').split('-').map(Number);
const TARGET_MS = Number(option('target-ms', 3000));
const BASE = option('base', 'http://localhost:5000/api').replace(/\/$/, '');
const CHAT = !flag('no-chat');

if (!flag('allow-remote') && !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\//.test(`${BASE}/`)) {
  console.error('Refusing to load-test a non-local server. Pass --allow-remote if you really mean it.');
  process.exit(1);
}

// ---------------------------------------------------------------- recording
const samples = [];            // { name, ms, status, ok, phase }
const pageViews = [];          // { name, ms, ok }
let phase = 'login';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const think = () => sleep(THINK_MIN + Math.random() * (THINK_MAX - THINK_MIN));
const pick = list => list[Math.floor(Math.random() * list.length)];

// `name` groups requests in the report, e.g. "GET /plans/:id/progress".
async function call(user, method, url, { name, body } = {}) {
  const start = performance.now();
  let status = 0;
  let data = null;
  try {
    const res = await fetch(`${BASE}${url}`, {
      method,
      headers: {
        ...(user.token ? { Authorization: `Bearer ${user.token}` } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30000),
    });
    status = res.status;
    data = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.arrayBuffer();
  } catch {
    status = 0; // network error or timeout
  }
  const ms = performance.now() - start;
  const ok = status >= 200 && status < 300;
  samples.push({ name: name || `${method} ${url.split('?')[0]}`, ms, status, ok, phase });
  return { ok, status, data };
}

// A page view: its requests in parallel, timed as a whole.
async function page(user, name, requests) {
  const start = performance.now();
  const results = await Promise.all(requests.map(fn => fn()));
  pageViews.push({ name: `${user.role}: ${name}`, ms: performance.now() - start, ok: results.every(r => r.ok) });
  return results;
}

const bell = user => () => call(user, 'GET', '/notifications?status=unread&pageSize=8', { name: 'GET /notifications' });

// ---------------------------------------------------------------- scenarios
const TRAINEE_PAGES = {
  async dashboard(u) {
    const [plans] = await page(u, 'My Dashboard', [
      () => call(u, 'GET', '/me/plans'), () => call(u, 'GET', '/me/recommendations'), bell(u)]);
    if (plans.ok) u.courses = plans.data.plans.filter(p => !p.upcoming).flatMap(p => p.courses.map(c => c.id));
  },
  async materials(u) {
    await page(u, 'My Materials', [() => call(u, 'GET', '/me/plans'), bell(u)]);
  },
  async progress(u) {
    if (!u.courses?.length) return TRAINEE_PAGES.dashboard(u);
    await page(u, 'Update progress', [() => call(u, 'PUT', `/me/courses/${pick(u.courses)}/progress`,
      { name: 'PUT /me/courses/:id/progress', body: { completionPct: pick([25, 50, 75, 100]) } })]);
  },
  async assistant(u) {
    await page(u, 'AI Assistant', [() => call(u, 'GET', '/chat/sessions'), bell(u)]);
    if (!CHAT) return;
    if (!u.sessionId) {
      const res = await call(u, 'POST', '/chat/sessions');
      u.sessionId = res.data?.session?.id;
    }
    if (u.sessionId) {
      await page(u, 'Ask a question', [() => call(u, 'POST', `/chat/sessions/${u.sessionId}/messages`, {
        name: 'POST /chat/sessions/:id/messages',
        body: { text: pick(['What is the minimum pressure for a portable oxygen bottle?',
          'What do I do if the lavatory door feels hot?', 'Can a passenger put a power bank in checked baggage?']) },
      })]);
    }
  },
};

const TRAINER_PAGES = {
  async overview(u) {
    await page(u, 'Trainer Overview', [() => call(u, 'GET', '/analytics/overview'), bell(u)]);
  },
  async plans(u) {
    const [list] = await page(u, 'Training Plans', [() => call(u, 'GET', '/plans'), bell(u)]);
    const id = list.ok && list.data.plans.length ? pick(list.data.plans).id : null;
    if (id) {
      await page(u, 'Plan detail', [
        () => call(u, 'GET', `/plans/${id}`, { name: 'GET /plans/:id' }),
        () => call(u, 'GET', `/plans/${id}/progress`, { name: 'GET /plans/:id/progress' })]);
    }
  },
  async trainees(u) {
    await page(u, 'My Trainees', [() => call(u, 'GET', '/trainees'), bell(u)]);
  },
  async analytics(u) {
    await page(u, 'Analytics & ROI', [() => call(u, 'GET', '/analytics/roi'), bell(u)]);
  },
  async reports(u) {
    await page(u, 'Reports', [() => call(u, 'GET', '/reports'), () => call(u, 'GET', '/reports/cohort-progress',
      { name: 'GET /reports/:id' })]);
  },
};

const ADMIN_PAGES = {
  async users(u) {
    await page(u, 'User Management', [() => call(u, 'GET', '/users'), () => call(u, 'GET', '/departments'), bell(u)]);
  },
  async audit(u) {
    await page(u, 'Audit Log', [() => call(u, 'GET', '/audit-logs')]);
  },
  async health(u) {
    await page(u, 'System Health', [() => call(u, 'GET', '/system/health')]);
  },
  async sops(u) {
    await page(u, 'SOP Library', [() => call(u, 'GET', '/documents'), bell(u)]);
  },
  async assistantLog(u) {
    await page(u, 'Assistant Log', [() => call(u, 'GET', '/assistant-log')]);
  },
};

const PAGES = { Trainee: TRAINEE_PAGES, Trainer: TRAINER_PAGES, Admin: ADMIN_PAGES };

// ---------------------------------------------------------------- run
function accounts() {
  const split = { Trainee: Math.round(USERS * 0.9), Trainer: Math.round(USERS * 0.075) };
  split.Admin = USERS - split.Trainee - split.Trainer;
  const list = [];
  let n = 0;
  // Same numbering as db/seedLoadTest.js: trainees 001–180, trainers 181–195, admins 196–200.
  const firstNumber = { Trainee: 1, Trainer: 181, Admin: 196 };
  for (const [role, count] of Object.entries(split)) {
    for (let i = 0; i < count; i++) {
      n += 1;
      const label = String(firstNumber[role] + i).padStart(3, '0');
      list.push({ id: n, role, email: `load.${role.toLowerCase()}.${label}@rj.test` });
    }
  }
  return list;
}

async function signIn(user) {
  const res = await call(user, 'POST', '/auth/login', { body: { email: user.email, password: PASSWORD } });
  user.token = res.ok ? res.data.token : null;
  return res.ok;
}

async function runUser(user, stopAt) {
  const pages = Object.values(PAGES[user.role]);
  await PAGES[user.role][Object.keys(PAGES[user.role])[0]](user);       // land on the home page
  while (Date.now() < stopAt) {
    await think();
    if (Date.now() >= stopAt) break;
    await pick(pages)(user);
  }
}

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

function stats(list) {
  const ms = list.map(s => s.ms);
  return {
    count: list.length,
    errors: list.filter(s => !s.ok).length,
    p50: Math.round(percentile(ms, 50)),
    p95: Math.round(percentile(ms, 95)),
    p99: Math.round(percentile(ms, 99)),
    max: Math.round(Math.max(...ms)),
  };
}

function table(rows) {
  const header = `${'endpoint'.padEnd(38)}${'count'.padStart(7)}${'errors'.padStart(8)}${'p50'.padStart(7)}${'p95'.padStart(7)}${'p99'.padStart(7)}${'max'.padStart(7)}   ms`;
  console.log(header);
  for (const [name, s] of rows) {
    console.log(`${name.slice(0, 37).padEnd(38)}${String(s.count).padStart(7)}${String(s.errors).padStart(8)}${String(s.p50).padStart(7)}${String(s.p95).padStart(7)}${String(s.p99).padStart(7)}${String(s.max).padStart(7)}`);
  }
}

function groupBy(list, key) {
  const groups = new Map();
  for (const item of list) {
    if (!groups.has(item[key])) groups.set(item[key], []);
    groups.get(item[key]).push(item);
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, items]) => [name, stats(items)]);
}

async function main() {
  const health = await fetch(`${BASE}/health`).catch(() => null);
  if (!health?.ok) throw new Error(`The API is not answering at ${BASE}/health. Start it first.`);

  const users = accounts();
  console.log(`${USERS} users (${users.filter(u => u.role === 'Trainee').length} trainees, ${users.filter(u => u.role === 'Trainer').length} trainers, ${users.filter(u => u.role === 'Admin').length} admins) against ${BASE}`);
  console.log(`Think time ${THINK_MIN}–${THINK_MAX} ms, ${DURATION_S} s of steady use, chat ${CHAT ? 'on' : 'off'}.\n`);

  // Phase 1: the sign-in spike.
  const loginStart = performance.now();
  const signedIn = await Promise.all(users.map(signIn));
  const loginWall = performance.now() - loginStart;
  const failedLogins = signedIn.filter(ok => !ok).length;
  console.log(`Sign-in spike: ${USERS} at once, all done in ${Math.round(loginWall)} ms, ${failedLogins} failed.`);
  if (failedLogins === USERS) throw new Error('Nobody could sign in. Did you run npm run loadtest:seed?');

  // Phase 2: steady use.
  phase = 'steady';
  const steadyStart = Date.now();
  const stopAt = steadyStart + DURATION_S * 1000;
  const ticker = setInterval(() => {
    const done = samples.filter(s => s.phase === 'steady').length;
    process.stdout.write(`\r  ${Math.round((Date.now() - steadyStart) / 1000)} s · ${done} requests`);
  }, 5000);
  await Promise.all(users.filter(u => u.token).map(u => runUser(u, stopAt)));
  clearInterval(ticker);
  const steadySeconds = (Date.now() - steadyStart) / 1000;

  const steady = samples.filter(s => s.phase === 'steady');
  const login = samples.filter(s => s.phase === 'login');
  const all = stats(steady);
  const pages = stats(pageViews);
  const statusCounts = steady.filter(s => !s.ok).reduce((acc, s) => ({ ...acc, [s.status]: (acc[s.status] || 0) + 1 }), {});

  console.log('\n\nRequests during steady use');
  table(groupBy(steady, 'name'));
  console.log('\nPage views (parallel requests of one screen)');
  table(groupBy(pageViews, 'name'));

  const summary = {
    ranAt: new Date().toISOString(),
    base: BASE,
    users: USERS,
    durationSeconds: Math.round(steadySeconds),
    thinkMs: [THINK_MIN, THINK_MAX],
    chat: CHAT,
    login: { ...stats(login), wallMs: Math.round(loginWall) },
    steady: { ...all, requestsPerSecond: Math.round((steady.length / steadySeconds) * 10) / 10,
      errorRate: Math.round((1000 * all.errors) / Math.max(1, all.count)) / 10, errorStatuses: statusCounts },
    pageViews: pages,
    targetMs: TARGET_MS,
    meetsTarget: pages.p95 < TARGET_MS && all.errors === 0,
  };

  console.log(`\nSign-in: p50 ${summary.login.p50} ms, p95 ${summary.login.p95} ms, max ${summary.login.max} ms, ${summary.login.errors} errors.`);
  console.log(`Steady: ${all.count} requests in ${summary.durationSeconds} s = ${summary.steady.requestsPerSecond}/s, errors ${all.errors} (${summary.steady.errorRate}%)${all.errors ? ` ${JSON.stringify(statusCounts)}` : ''}.`);
  console.log(`Page views: ${pages.count}, p50 ${pages.p50} ms, p95 ${pages.p95} ms, p99 ${pages.p99} ms, max ${pages.max} ms.`);
  console.log(`Target: p95 page view under ${TARGET_MS} ms with no errors → ${summary.meetsTarget ? 'MET' : 'NOT MET'}.`);

  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  const file = path.join(RESULTS_DIR, `loadtest-${summary.ranAt.replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(file, JSON.stringify({ summary, endpoints: Object.fromEntries(groupBy(steady, 'name')),
    pages: Object.fromEntries(groupBy(pageViews, 'name')) }, null, 2));
  console.log(`\nSaved ${path.relative(process.cwd(), file)}`);
}

main().catch((err) => {
  console.error('Load test failed:', err.message);
  process.exitCode = 1;
});
