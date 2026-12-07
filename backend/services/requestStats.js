// Phase 12: live numbers for the User Management status cards and System
// Health (GP1 Fig. 34: "a real-time System Health summary showing API
// latency, vector index status, and active sessions").
//
// Kept in memory only, like the failed-login counter: the numbers describe
// this server process and start again from zero when it restarts. Nothing
// here is written to the database.
//
//   - API latency: how long the last LATENCY_SAMPLES API requests took
//     (median and 95th percentile). Chat answers are left out: they wait for
//     the AI service and have their own timings (npm run chat:latency).
//   - Active users: signed-in users who made a request in the last
//     ACTIVE_WINDOW_MINUTES. Sign-in uses a JWT, so the server has no list of
//     open sessions; recent activity is the honest equivalent.

const LATENCY_SAMPLES = 500;
const ACTIVE_WINDOW_MINUTES = 15;
const ACTIVE_WINDOW_MS = ACTIVE_WINDOW_MINUTES * 60 * 1000;

const durations = [];          // ring buffer of request times in ms
let next = 0;                  // where the next sample goes
const lastSeen = new Map();    // userId → time of their last request (ms)
let peakActive = 0;            // most active users seen at once since start
let requests = 0;              // API requests answered since start
let serverErrors = 0;          // of those, answered with a 5xx (our fault, not the user's)

const isChatAnswer = req => req.method === 'POST' && /^\/api\/chat\/sessions\/[^/]+\/messages/.test(req.originalUrl);

// Express middleware, mounted before the routes in app.js. It only listens
// for the end of the response, so it adds nothing to the request itself.
// req.user is set later by authenticate, and is there by the time the
// response finishes.
function middleware(req, res, nextHandler) {
  if (!req.originalUrl.startsWith('/api/')) return nextHandler();
  const started = process.hrtime.bigint();
  res.on('finish', () => {
    requests += 1;
    if (res.statusCode >= 500) serverErrors += 1;
    if (!isChatAnswer(req)) {
      durations[next] = Number(process.hrtime.bigint() - started) / 1e6;
      next = (next + 1) % LATENCY_SAMPLES;
    }
    if (req.user && res.statusCode < 400) {
      lastSeen.set(req.user.id, Date.now());
    }
  });
  return nextHandler();
}

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Math.round(sorted[Math.max(0, index)] * 10) / 10;
}

function activeUsers() {
  const cutoff = Date.now() - ACTIVE_WINDOW_MS;
  for (const [userId, at] of lastSeen) {
    if (at < cutoff) lastSeen.delete(userId);   // forget users who went quiet
  }
  peakActive = Math.max(peakActive, lastSeen.size);
  return lastSeen.size;
}

// → { apiLatencyMs: { p50, p95, samples }, activeUsers, activeWindowMinutes, peakActiveUsers,
//     requests, serverErrors }   (counts since the server started)
function snapshot() {
  const sorted = durations.filter(d => d !== undefined).sort((a, b) => a - b);
  const active = activeUsers();
  return {
    apiLatencyMs: { p50: percentile(sorted, 50), p95: percentile(sorted, 95), samples: sorted.length },
    activeUsers: active,
    activeWindowMinutes: ACTIVE_WINDOW_MINUTES,
    peakActiveUsers: peakActive,
    requests,
    serverErrors,
  };
}

module.exports = { middleware, snapshot, ACTIVE_WINDOW_MINUTES };
