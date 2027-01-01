// Starts the HTTP server. The app itself is built in app.js.
const os = require('os');
const config = require('./config');

// Phase 10 load-test finding: bcrypt runs on Node's worker thread pool,
// which has only 4 threads by default, so 200 people signing in at the same
// moment queue behind each other (p95 sign-in 12.4 s). One thread per CPU
// core brought it to 4.6 s. It must be set before the pool is first used,
// which is why it is here, before anything else runs. UV_THREADPOOL_SIZE
// in .env (read by config.js above) still wins.
process.env.UV_THREADPOOL_SIZE ||= String(Math.max(4, os.availableParallelism()));
const app = require('./app');
const ingest = require('./services/rag/ingest');
const sentiment = require('./services/sentiment');
const { sendDueReminders } = require('./services/notificationReminders');
const lessons = require('./services/lessons');

// Phase 11: read and check every lesson file now, so a mistake in the
// content stops the server here instead of failing for a trainee later.
console.log(`Lessons loaded: ${lessons.all().size}`);

const SENTIMENT_SWEEP_MS = 10 * 60 * 1000;
const REMINDER_SWEEP_MS = 10 * 60 * 1000;

// Express 5 hands startup errors (e.g. "port already in use") to this
// callback instead of throwing. Ignoring `err` made a failed start print
// "API on ..." and then exit quietly, so check it and fail loudly.
app.listen(config.port, (err) => {
  if (err) {
    if (err.code === 'EADDRINUSE') {
      console.error(`Port ${config.port} is already in use — another API server is probably still running.`);
      console.error('Stop it (or set a different PORT in .env) and start again.');
    } else {
      console.error('Could not start the API server:', err.message);
    }
    process.exit(1);
  }
  console.log(`API on http://localhost:${config.port}`);

  // FR13: SOPs that were being indexed when the server stopped are picked
  // up again from their stored files.
  ingest.resumePending()
    .then(n => { if (n) console.log(`Resuming indexing of ${n} SOP(s).`); })
    .catch(e => console.error('Could not resume SOP indexing:', e.message));

  // Phase 7: score feedback comments that have no sentiment yet (saved while
  // the AI was unavailable, or seeded), now and then every 10 minutes.
  // unref() so this timer never keeps the process alive on its own.
  sentiment.scorePending();
  setInterval(() => sentiment.scorePending(), SENTIMENT_SWEEP_MS).unref();

  // Phase 9: due-soon and overdue reminders. Each is sent once per plan and
  // due date (event keys), so running often never repeats one.
  sendDueReminders();
  setInterval(() => sendDueReminders(), REMINDER_SWEEP_MS).unref();
});
