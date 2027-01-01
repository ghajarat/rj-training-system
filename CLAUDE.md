# RJ Training System — Project Context for Claude Code

AI-powered employee training platform for Royal Jordanian Airlines. PSUT graduation project (GP2 = implementation phase). Supervisor: Dr. Mohammad Abu Snober.

Team: Ghaith (frontend + docs), Zaid Alsaleh (backend + database + docs), Ahmad Mashal (diagrams + docs).
Every line of code here will be questioned at an oral defense. Prefer clear, conventional code over clever code, and explain non-obvious decisions briefly.

## Stack

- Frontend: React + Vite, react-router-dom, axios, React Context for auth
- Backend: Node.js + Express, node-postgres, bcrypt, jsonwebtoken, dotenv
- Database: PostgreSQL (local v18 on Windows) + pgvector
- AI (later phases): OpenAI text-embedding-ada-002 (1536 dims), Claude/OpenAI for generation
- Dev machine: Windows, PowerShell, VS Code. Repo: ghajarat/rj-training-system
- The final GP1 submission names this stack (Node.js + Express backend, OR02). Never introduce Python.

## Codebase map & commands

Versions in use: React 19, Vite 8, react-router-dom 7, axios 1; Express 5 (CommonJS), pg 8, bcrypt 6, jsonwebtoken 9, pdfkit 0.20.

### Backend (`backend/`)

| Path | Purpose |
|---|---|
| `server.js` | Starts the HTTP server on `PORT` (default 5000). |
| `app.js` | Builds the Express app: CORS (`CLIENT_ORIGIN`), JSON body (1 MB), `GET /api/health`, route mounting, `/api` 404, central error handler. Kept apart from `server.js` so tests can import it. |
| `config.js` | Loads `.env` once and fails fast if `DATABASE_URL` / `JWT_SECRET` are missing or the secret is under 32 chars. Exposes `port`, `clientOrigin`, `jwt`, `login` (lock settings), `setup`, `materials.maxMb`. |
| `db/index.js` | Shared `pg` Pool. Use `db.query(text, params)`; for multi-step writes use `db.transaction(async (client) => ...)` (BEGIN/COMMIT, ROLLBACK on error). |
| `db/schema.sql` | The 14 GP1 tables, FK indexes, unique `progress(trainee_id, course_id)`, HNSW cosine index on `embeddings`. Idempotent (`IF NOT EXISTS`). |
| `db/migrate.js` | Applies `schema.sql`, then each not-yet-run file in `db/migrations/` in its own transaction, recorded in `schema_migrations`. `--reset` drops all tables first; refuses in production. |
| `db/migrations/001_user_management.sql` | Phase 4a: `users.is_active`, nullable `password_hash`, `setup_token_hash/_expires_at`, `audit_logs` table. Explained in `docs/schema-changes.md`. |
| `db/migrations/002_training_management.sql` | Phase 4b: `courses.sequence_order` + deferrable `UNIQUE (plan_id, sequence_order)`, `UNIQUE (plan_id, trainee_id)` on `plan_assignments`. A course still belongs to one plan (GP1). |
| `db/migrations/003_trainee_feedback.sql` | Phase 4c: `UNIQUE (trainee_id, course_id)` on `feedback` (one editable feedback per course). |
| `db/migrations/004_chatbot.sql` | Phase 5: `documents.status/error_message/embedding_model`, `embeddings.chunk_index/section/page` (+ `UNIQUE (doc_id, chunk_index)`), `chat_messages.citations` (JSONB snapshot), `outcome`, `related_course_ids`. |
| `db/migrations/005_notifications.sql` | Phase 9: `notifications.created_at`, `link` (app path only, `CHECK`), `event_key` + `UNIQUE (user_id, event_key)` so a reminder or completion is sent once. |
| `db/migrations/006_gp1_alignment.sql` | Phase 12: `quiz_attempts` table (score, total, passed, wrong question ids), `feedback.submitted_at`, `training_plans.status` (`draft`/`published`, existing plans published). |
| `db/seed.js` | Truncates everything, then inserts roles, 4 departments, 7 users (incl. one pending invite and one deactivated), 4 plans with ordered courses (one overdue plan, one demo PDF in `uploads/materials/`, one web link), assignments, progress, feedback, KPIs, notifications (Phase 9 wording, links and event keys), audit rows, Phase 12 quiz attempts (Lina: one pass, one fail then pass) and feedback dates. Clears old material files. Prints a demo invite link. Refuses in production. Used alone by the tests. |
| `db/seedDemoCohort.js` | Phase 7, runs after `seed.js` in `npm run db:seed`/`db:reset` (not in tests): **invented** demo cohort from a seeded random generator — 36 trainees (e.g. reem.abbadi@rj.com), the Ramp Operations Safety plan, progress, 67 feedback rows with pre-filled `sentiment_score`, 25 AI Assistant questions linked to courses (knowledge gaps), 3 more KPIs, LOGIN rows. Phase 12: 11 quiz attempts (on whichever lessons the cohort has read; with today's data all on RJ Service Standards, from a separate random generator so the other numbers did not change) and one draft plan, Winter Operations Readiness (2 courses, not assigned). |
| `middleware/auth.js` | `authenticate` (Bearer JWT, then loads current role + `is_active` from the DB every request → `req.user = { id, role, name }`; 401 `ACCOUNT_DEACTIVATED`) and `authorize(...roles)` (403 if role not allowed). |
| `routes/auth.js` | `POST /api/auth/login` → `{ token, user }` (403 `ACCOUNT_DEACTIVATED`, logs LOGIN / LOGIN_FAILED); `GET /api/auth/me`; public `POST /api/auth/setup/verify` and `POST /api/auth/setup` (one-time invite / reset links). Phase 12: `POST /api/auth/change-password` (signed in; 400 `WRONG_PASSWORD`, audited `PASSWORD_CHANGED`). |
| `routes/users.js` | Admin only. `GET /` (search, role, departmentId, status, page, pageSize), `POST /` (invite), `GET/PATCH /:id`, `POST /:id/setup-link`, `/:id/deactivate`, `/:id/reactivate`. Self-deactivate, self-role-change and last-active-admin guards. |
| `routes/departments.js` | `GET /api/departments` → `{ departments }`, Trainer + Admin. |
| `routes/auditLogs.js` | `GET /api/audit-logs` (action, userId, search, from, to, page), Admin only, read-only. |
| `routes/courses.js` | FR7, Trainer + Admin. `GET /` (planId, type, search, page), `POST /` (multipart: planId, name, durationMinutes, link, file), `GET/PATCH/DELETE /:id`, `GET /:id/material` (authenticated download). Delete refused (409 `COURSE_HAS_PROGRESS`) once trainees started it. |
| `routes/plans.js` | FR8/FR9, Trainer + Admin. `GET /` (`status=draft|published`), `POST /` (always a draft), `GET/PATCH/DELETE /:id`, `POST /:id/publish` (Phase 12; 409 `PLAN_ALREADY_PUBLISHED`, `PLAN_HAS_NO_COURSES`), `PUT /:id/order`, `POST /:id/assignments` (`traineeIds` or `departmentId`; 409 `PLAN_NOT_PUBLISHED` for a draft), `DELETE /:id/assignments/:traineeId`, `GET /:id/progress`. |
| `routes/trainees.js` | FR8/FR9, Trainer + Admin. `GET /` (search, departmentId, planId → `assignedToPlan`), `GET /:id/progress`. Active trainees only. |
| `services/sentiment.js` | Phase 7: `scorePending()` scores comments with no `sentiment_score` (-1…1), 20 per LLM call, answers read only as numbers; runs after a feedback save, on server start and every 10 min. `bucketOf` (±0.25). |
| `services/analytics.js` | Phase 7: `overview()` (cohort, at risk, sentiment, completion by plan, knowledge gaps from chat questions, trainees needing attention) and `roi()` (KPIs, cost, ROI, time-to-competency, compliance, sentiment by plan). Definitions at the top. Phase 12: Avg. Quiz Score and Pass Rate from `quiz_attempts`; quiz-based knowledge gaps (≥ 3 attempts in 90 days, ≥ 30 % failed, most-missed question); `completionTrend()` (completed courses/plans per week) and `costVsOutcome()` (per plan) added to the ROI response. |
| `services/roiModel.js` | Phase 7 **demo assumptions**: cost per training hour, platform cost per trainee, 45-day competency target, value per KPI unit and direction. Returned by the API so the page shows the working. |
| `services/reports.js` | Phase 8 (FR17), nine since Phase 12 (GP1 Table 31): `cohort-progress`, `trainee-progress`, `plan-summary` (with Draft/Published), `feedback` (date range on `submitted_at`), `knowledge-gaps`, `roi`, `ai-usage`, and Admin-only `user-activity` and `system-health`. `list()` gives each report's `filters`, `roles` and `periodDefaultDays`. Each is built into one shape `{ title, filters, summary, sections: [{ columns, rows }], notes }` that the preview, PDF and CSV all read. Filters are checked (ids must exist). Reuses `PROGRESS_CTE` and `analytics.js`. |
| `services/reportExport.js` | Phase 8: `toPdf` (pdfkit, A4 landscape, RJ colours, repeated table headers, "Page x of y"; built-in Helvetica, so non-Latin text becomes `?`), `toCsv` (UTF-8 BOM, quoting, formula-injection guard), `fileName`. |
| `routes/reports.js` | Phase 8, Trainer + Admin: `GET /api/reports`, `GET /:id` (preview), `GET /:id/export?format=pdf\|csv` (download, `Cache-Control: no-store`, audit `REPORT_EXPORTED`). |
| `services/systemHealth.js`, `routes/system.js` | Phase 8, Admin: `GET /api/system/health` → overall + per-check status (database, migrations, SOP index, AI config, sentiment backlog, storage, accounts, server; Phase 12 adds API latency p50/p95, active users and the last SOP upload). Read-only, never calls an AI service, never returns secrets. Phase 12: `GET /api/system/settings` (the values the API runs with, for the Settings page; keys only as set / not set). |
| `services/requestStats.js` | Phase 12: in-memory middleware (mounted in `app.js`): duration of the last 500 API requests (chat answers left out) and users seen in the last 15 min. Resets when the API restarts. |
| `routes/search.js` | Phase 12, all roles: `GET /api/search?q=` (2–100 chars) → `{ query, results: { courses, plans, documents, people } }`, 5 per group, each role only what it can already see (Trainee: own plans' courses, ready SOPs; people for Trainer = active trainees, Admin = everyone). |
| `services/notifications.js` | Phase 9: `notify(client, { userId, message, link, eventKey })` (active users only, `ON CONFLICT DO NOTHING` on the event key), `links`, and one function per event: `planAssigned`, `courseAdded`, `plansCompleted` (called by `syncAssignmentStatus`), `feedbackSaved` (1–2 stars → plan creator, no comment text), `sopIndexed`. Call with the transaction's client. |
| `services/notificationReminders.js` | Phase 9: `sendDueReminders()` — due within 7 days / overdue, once per plan and due date; runs on server start and every 10 min. Separate file because it reads `PROGRESS_CTE`. Phase 12: quiz reminders, once per lesson, when every section is read but the quiz is not passed after 2 idle days (`quiz-ready` / `quiz-retry`). |
| `routes/notifications.js` | Phase 9, all roles, own only: `GET /api/notifications` (`status=all|unread`, page, pageSize ≤ 50) → `{ unreadCount, notifications, pagination }`, `PATCH /:id` `{ isRead }`, `POST /read-all`. Someone else's → 404 `NOTIFICATION_NOT_FOUND`. |
| `routes/analytics.js` | Phase 7, Trainer + Admin: `GET /api/analytics/overview`, `GET /api/analytics/roi` (+ `completionTrend`, `costVsOutcome` in Phase 12). |
| `services/assistantLog.js`, `routes/assistantLog.js` | Phase 10 (FR20), Admin: `GET /api/assistant-log` (outcome, search, documentId, from, to, page, pageSize ≤ 50) → `{ summary, exchanges, pagination }`. Bot reply + the question before it; asker by role only; audited `ASSISTANT_LOG_VIEWED` on page 1. |
| `services/recommendations.js` | Phase 6: `pickCandidates` (rules choose up to 3 courses), `askForReasons` (LLM words them, 8 s deadline, falls back to rule reasons), in-memory cache per trainee. Phase 12: a lesson whose latest quiz attempt failed is a candidate (`quiz_failed`, after due dates). |
| `routes/me.js` | FR4–FR6, **Trainee only**. `GET /recommendations` → `{ suggestions, source }` (Phase 6). `GET /plans` → `{ summary, plans }` (courses with status, material, my feedback), `GET /courses/:id/material`, `PUT /courses/:id/progress` (`completionPct` 0/25/50/75/100), `PUT /courses/:id/feedback` (`rating` 1–5, `comment` ≤ 2000, stored as written). Trainee is always `req.user.id`; a course outside my plans is 404 `COURSE_NOT_FOUND`; feedback needs a started course (409 `COURSE_NOT_STARTED`). Writes return the refreshed `{ summary, plans }`. Phase 12: every quiz submit is stored in `quiz_attempts` and the lesson returns my `attempts`; `GET /activity` (Recent Activity, newest 8: progress, quiz, feedback, assigned); `GET /plans/:planId/certificate` (PDF for a completed plan, 409 `PLAN_NOT_COMPLETED`). |
| `services/certificate.js` | Phase 12: certificate of completion `toPdf(...)` (pdfkit, A4 landscape, RJ colours). Built on request, never stored; Latin text only like the reports. |
| `middleware/uploadMaterial.js` | multer 2 disk upload of one `file` to `uploads/materials/<uuid>.<ext>`: extension, size (`MATERIAL_MAX_MB`) and magic-byte checks; `discardUpload(req)` on failure. |
| `services/users.js` | `USER_SELECT` (with derived `status` and `last_active_at`), `toUserDto` (the one user shape sent to the frontend; never includes secrets), `findUserById`. |
| `services/audit.js` | `ACTIONS` and `record(client, { actorId, action, targetUserId, details })` — call with the transaction's client. |
| `services/materialFiles.js` | Where material files live, `material_url` format (`https://...` or `upload:<uuid>.<ext>`), `describe(url)` → `{ type, label, url }`, safe `pathFor`, `removeStored` (call after COMMIT). |
| `services/courses.js` | `COURSE_SELECT`, `toCourseDto`, `findCourseById`, `findCoursesByPlan`. |
| `services/plans.js` | `PLAN_SELECT` (with progress totals), `toPlanDto`, `findPlanById`, `lockPlan` (plan row `FOR UPDATE`; always lock plan before course). |
| `services/progress.js` | FR9 definitions in one place: `PROGRESS_CTE` (per assignment: completion % = FLOOR of course average, missing progress = 0; last activity; overdue; status), `PLAN_STATS_CTE`, `planProgress`, `traineeProgress` (`withFeedback` for the trainee), `COURSE_STATUS_SQL` (not_started / started / in_progress / completed), `syncAssignmentStatus` (keeps `plan_assignments.status` in step; called on progress change, course add/delete and assignment; updates only rows that change and sends the plan-completed notifications). Reuse for Phase 7. |
| `utils/setupToken.js` | Random one-time token, its SHA-256, the link URL, and `expirySql()` (expiry uses the DB clock). |
| `utils/validate.js` | `requireUuid`, `parsePagination`, `paginationDto`, `likePattern`, `isDate` (rejects impossible dates like 2026-02-30), `readText`, `readHttpUrl`, `EMAIL_RE`. |
| `test/userManagement.test.js` | `npm test`: node:test + supertest, Phase 4a. **Re-seeds the dev database.** |
| `test/trainingManagement.test.js` | Phase 4b (FR7–FR9), runs with `MATERIAL_MAX_MB=1`. |
| `test/traineeTraining.test.js` | Phase 4c (FR4–FR6): own-data-only access, progress steps, plan completion sync, feedback upsert. |
| `test/chatbot.test.js` | Phase 5 API (runs with `AI_FAKE=1`): SOP upload/validation/indexing (TXT, DOCX, PDF pages, scanned/damaged PDF), re-upload, re-index, delete, role access, grounded answers + citations, not-found, refusals, session ownership, rate limit. |
| `test/chatbotUnits.test.js` | Phase 5 unit tests, no DB: chunker, safety rules, citation mapping, prompt history. |
| `test/recommendations.test.js` | Phase 6 (runs with `AI_FAKE=1`): candidate rules, parsing the LLM's answer, own-data-only access, fallback to rules, caching. |
| `test/analytics.test.js` | Phase 7 (runs with `AI_FAKE=1`; fake sentiment = word list): role access, cohort numbers, sentiment scoring and failure, knowledge gaps, ROI maths, deactivated users left out. |
| `test/reports.test.js` | Phase 8 (runs with `AI_FAKE=1`): role access, every report's shape, filters and their errors, numbers matching the dashboards, no comment/question text, PDF (read back with pdf-parse) and CSV export (BOM, formula-injection guard), audit row, System Health checks and no secrets. |
| `test/notifications.test.js` | Phase 9 (runs with `AI_FAKE=1`): link rules (code and `CHECK`), own-data-only list/mark/read-all, each event (assign, new course, completion, low rating, SOP ready/failed), no repeats, reminders per due date, deactivated users skipped. All nine files: 303 tests. |
| `test/chatbotEval.test.js` | Phase 10: the eval answer key (no DB, no keys): every evidence passage and expected phrase is in its SOP. FR20 tests are at the end of `chatbot.test.js`. All ten files: 316 tests. |
| `test/lessons.test.js` | Phase 11: lesson files, access (own courses only), answers never sent, reading steps, no manual progress on a lesson, quiz lock/validation/fail/pass, plan completion, trainer filter. All eleven files: 345 tests. |
| `test/gp1Alignment.test.js` | Phase 12 (runs with `AI_FAKE=1`): change password, settings without secrets, search per role, System Health latency/active users, draft → publish (drafts not assignable), quiz attempts, quiz suggestion and reminder, recent activity, certificate PDF, feedback dates, quiz score/pass rate/gaps, completion trend and cost vs outcome, the nine reports and their role rules. All twelve files: 367 tests. |
| `services/lessons.js`, `content/lessons/` | Phase 11: lessons read in the app. `material_url = 'lesson:<slug>'` → `content/lessons/<slug>.json` (3 sections, MCQ questions with answers, `passMark`), checked on server start. `forTrainee` (no answers), `pctForSections` / `sectionsReadFor` (section = 25 %), `grade` (after a fail: which were wrong only; after a pass: right answers + explanations). Three **fictional** lessons: In-Flight First Aid, RJ Service Standards, Managing Flight Disruptions. |
| `test/fixtures/` | `galley-equipment.docx` and `makePdf.js` (builds small text PDFs in memory). |
| `routes/documents.js` | FR13 SOP library, **Admin**: `GET /`, `POST /` (multipart `file`, `title?` → 202 processing), `GET/PUT/DELETE /:id`, `POST /:id/reindex`. `GET /:id/file` for any signed-in user (opening a citation). 409 `DOCUMENT_EXISTS` (same title), `DOCUMENT_PROCESSING`. |
| `routes/chat.js` | FR10–FR12, all roles, own sessions only (404 `SESSION_NOT_FOUND` otherwise): `GET/POST /sessions`, `GET /sessions/:id/messages`, `DELETE /sessions/:id`, `POST /sessions/:id/messages` (`text` ≤ 2000) → `{ userMessage, message, citations, relatedCourses, session, timings }`. Per-user rate limit (429 `RATE_LIMITED`). Refusals are normal replies with `outcome: 'refused'`. |
| `middleware/uploadSop.js` | Like `uploadMaterial.js` for SOPs: PDF/DOCX/TXT, `SOP_MAX_MB`, content check (TXT must be UTF-8 without NUL bytes) → `uploads/sops/`. |
| `services/sopFiles.js` | SOP files on disk (`file_url` = `upload:<uuid>.<ext>`), `typeOf`, safe `pathFor`, `sendSopFile` (PDF inline). |
| `services/ai/` | `clients.js` (OpenAI/Anthropic SDK clients, retries with backoff, 503 `AI_NOT_CONFIGURED` (also for a refused key) / `AI_UNAVAILABLE`), `embeddings.js` (batched ada-002), `moderation.js` (fails open; "illicit" counts only from 0.5), `llm.js` (`LLM_PROVIDER`/`LLM_MODEL`, default `claude-haiku-5-5`, effort low, handles `refusal`), `fake.js` (`AI_FAKE=1` stand-ins). |
| `services/rag/` | `extract.js` (pdf-parse pages, mammoth headings), `chunker.js` (section-aware, ~800 tokens, ~100 overlap), `ingest.js` (background queue, one transaction per document, `resumePending` on start), `retrieve.js` (pgvector top-k + similarity floor), `prompt.js` (system prompt, `NOT_IN_SOPS` token, 6-message history), `citations.js` (drop/renumber `[n]`), `safety.js` (rule layer), `relatedCourses.js` (course embeddings cached in memory), `answer.js` (the whole pipeline + per-stage timings). |
| `services/chatHistory.js` | Sessions (title = first question, derived) and messages, every query scoped to the owner; `saveExchange` writes question + answer in one transaction. |
| `scripts/ingest-sample-sops.js` | `npm run sop:samples`: loads the three **fictional** SOPs in `samples/sops/`. |
| `scripts/measure-chat-latency.js` | `npm run chat:latency`: 10 questions through the real pipeline, p50/p95 per stage vs the 5 s target. |
| `scripts/eval-chatbot.js`, `eval/` | Phase 10: `npm run chat:eval` grades the real pipeline on `eval/chatbot-questions.json` (36 in-scope with evidence + expected phrases, 15 out-of-scope): retrieval hit, correct, right SOP cited, declined, latency, similarity floor. `eval/answerKey.js` is shared with `test/chatbotEval.test.js`. Results in `eval/results/` (gitignored). |
| `db/seedLoadTest.js`, `scripts/load-test.js` | Phase 10: `npm run loadtest:seed` adds 200 users `load.<role>.NNN@rj.test` (180/15/5); `npm run loadtest -- --base http://localhost:5055/api` runs a sign-in spike then N users browsing with think time (page views = parallel calls). Run the API with `AI_FAKE=1`. Localhost only. `npm run db:seed` removes them. |
| `uploads/` | Uploaded materials (gitignored). Not served statically. |
| `services/loginAttempts.js` | In-memory failed-login counter and temporary lock (resets on server restart). |
| `utils/httpError.js` | `throw new HttpError(status, code, message)` from any route; `app.js` turns it into the JSON error response. |
| `utils/jwt.js` | `signToken(userRow)` / `verifyToken(token)` — HS256, issuer `rj-training-system`, payload `{ sub, role, name }`. |
| `utils/password.js` | `hashPassword` / `verifyPassword` (bcrypt, 12 rounds) with a dummy hash so unknown emails take as long as wrong passwords; `checkPasswordStrength` (10–72 chars, letter + digit). |
| `.env.example` | `PORT`, `DATABASE_URL`, `JWT_SECRET`, `JWT_EXPIRES_IN`, `CLIENT_ORIGIN` (also the base of invite links), `LOGIN_MAX_ATTEMPTS`, `LOGIN_LOCK_MINUTES`, `INVITE_EXPIRES_HOURS`, `MATERIAL_MAX_MB`, `SEED_PASSWORD`; Phase 5: `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `LLM_PROVIDER`, `LLM_MODEL`, `LLM_EFFORT`, `EMBEDDING_MODEL`, `MODERATION_MODEL`, `AI_TIMEOUT_MS`, `RAG_TOP_K`, `RAG_MIN_SIMILARITY`, `RAG_CHUNK_TOKENS`, `RAG_CHUNK_OVERLAP_TOKENS`, `SOP_MAX_MB`, `CHAT_RATE_LIMIT_PER_MIN`, `CHAT_LOG_TIMINGS`, `AI_FAKE`. |

Express 5 forwards errors thrown in async handlers to the error handler, so routes `throw` instead of calling `next(err)`.

### Frontend (`frontend/`)

| Path | Purpose |
|---|---|
| `index.html` | Loads Montserrat from Google Fonts. |
| `src/main.jsx` | Imports `tokens.css` + `global.css`, renders `<App />`. |
| `src/App.jsx` | **All routes.** Public: `/signin`, `/forgot-password`, `/set-password`. Everything else sits inside `<ProtectedRoute>` → `<AppShell>`, with per-route `<ProtectedRoute roles={[...]}>`. `*` → `RoleHomeRedirect`. |
| `src/api/client.js` | Shared axios instance (`VITE_API_URL`, 15 s timeout). Adds `Authorization: Bearer`; on a 401 (except login) clears the token and fires `rj:session-expired`. `getErrorMessage(err)` turns any error into a user-facing sentence. |
| `src/auth/AuthContext.jsx` | `AuthProvider`: `user`, `status` (`loading`/`authenticated`/`anonymous`), `notice`, `login(email, pw, remember)`, `logout()`, `clearNotice()`. Restores the session via `GET /auth/me` on load. |
| `src/auth/useAuth.js` | `AuthContext` + `useAuth()` hook. |
| `src/auth/ProtectedRoute.jsx` | Route guard (signed out → `/signin`; wrong role → own home) and `RoleHomeRedirect`. |
| `src/auth/roles.js` | `ROLES`, `ROLE_HOME`, `homeFor(role)`. Role strings must match `roles.role_name`. |
| `src/auth/tokenStorage.js` | JWT in `localStorage` ("Remember this device") or `sessionStorage`, key `rj.token`. |
| `src/layout/AppShell.jsx` | Signed-in layout: 240px sidebar, top bar (breadcrumb, search, bell, user), `<Outlet />`. Sidebar becomes a drawer under 900px. Phase 12: Settings and Help in the sidebar's bottom group, and the inactivity sign-out (warning modal with a countdown 2 minutes before). |
| `src/layout/TopSearch.jsx` | Phase 12: top-bar search. Sidebar pages matched in the browser; courses, plans, SOPs and people from `GET /api/search`. ↑/↓, Enter, Esc. |
| `src/auth/useIdleLogout.js` | Phase 12 (NFR08): sign-out after `VITE_IDLE_TIMEOUT_MINUTES` (30) without mouse/keyboard/touch/scroll. Last activity in `localStorage`, shared by every open tab; background polling does not count. `IDLE_TIMEOUT_MINUTES`, `markActive`. |
| `src/layout/navigation.js` | `NAV_SECTIONS` (sidebar items + allowed roles), `navFor(role)`, `titleFor(path)`. Keep in sync with `App.jsx`. |
| `src/components/` | Shared UI: `Button` (primary/accent/secondary/ghost/danger, sm/md, icon, loading; `btn` classes also work on `<Link>`), `Input` (label, icon, error/hint, password toggle), `Textarea`, `Select`, `FileUpload` (drag-and-drop, type/size check), `ProgressBar` (tones), `Modal` (native `<dialog>`, sizes sm/md/lg), `ConfirmDialog`, `Badge` (tones), `Menu` (row action dropdown), `Pagination`, `StarRating` (radio-based 1–5 picker or read-only), `Icon` (inline SVG set — add paths to `PATHS`), `BrandMark`. Phase 12 charts: `ColumnChart` (one series over weeks), `BubbleChart` (x, y and size), `ChartParts` (tooltip, Chart/Table toggle, table), `Chart.css`; helpers in `utils/chart.js` (`niceScale`, `clampTip`, `placeLabels` so bubble names never overlap). |
| `src/hooks/` | `useFetch(url, params)` → `{ data, error, loading, reload }` (ignores stale responses; null url = skip); `useDebouncedValue`; Phase 12 `useElementWidth` (charts draw at their real width). |
| `src/api/admin.js` | User-management and set-password API calls. |
| `src/api/training.js` | Course (multipart, upload progress, no timeout), material download (blob; takes the URL so trainees can reuse it), plan, reorder and assignment calls. |
| `src/utils/format.js` | `initials`, `formatDate`, `formatDateTime`, `formatDay` (API `YYYY-MM-DD` as a local date), `todayIso`, `formatMinutes`, `formatBytes`, `timeAgo`, `plural`. |
| `src/pages/` | `SignIn`, `ForgotPassword` (tells users to ask an admin for a reset link), `SetPassword`, `MyDashboard` (Phase 4c: stats, learning paths, due dates; `dashboard.css`), `AiSuggestions` (Phase 6 dashboard card), `RecentActivity` (Phase 12 dashboard card), `PageHeader`, shared `pages.css` (card, panel, stat-grid, table, empty-state, inline-error/success, modal-form, hide-sm, toolbar, filters, user-cell, table__actions, back-link, table__link/sub, icon-button). |
| `src/pages/admin/` | `UserManagement` (+ `InviteUserModal`, `EditUserModal`, `SetupLinkModal`, `UserBadges`, `userOptions`, Phase 12 `StatusCards`: System Status, AI Knowledge Base, Active users from `GET /api/system/health`), `AuditLog` (+ `auditLabels`), `admin.css`. |
| `src/pages/settings/`, `src/pages/help/` | Phase 12, all roles: `Settings` (`/settings`: profile read-only, change password, session facts; Admin also sees the read-only system configuration) and `Help` (`/help`: getting started for the role, FAQ). |
| `src/pages/training/` | Phase 4b, Trainer + Admin: `TrainingMaterials` (`/materials`; Trainees get `MyMaterials`), `TrainingPlans` (`/plans`), `PlanDetail` (`/plans/:id`: course order, assign, progress), `MyTrainees` (`/trainees`) + `CourseFormModal`, `PlanFormModal`, `AssignPlanModal`, `TraineeProgressModal`, `trainingOptions`, `training.css`. Phase 4c, Trainee: `MyMaterials` (tabs, plan filter, search; `?plan=` / `?course=`), `CourseModal` (open material, progress steps, feedback), `useMyTraining` (+ `flattenCourses`, `nextCourse`). Phase 12: `PlanState` (Draft/Published badge; plans list has a status filter, PlanDetail a draft banner and Publish), `MyCertificates` (the Certifications tab of My Materials). |
| `src/api/me.js` | Trainee calls: `setProgress`, `saveFeedback`, `downloadMyMaterial`, `PROGRESS_STEPS`; Phase 11 `setLessonProgress`, `submitQuiz`; Phase 12 `downloadCertificate`. |
| `src/api/account.js`, `src/api/download.js` | Phase 12: `changePassword`, `search`; `downloadFile(url, fallbackName)` (authenticated blob download, used by report exports and certificates). |
| `src/pages/training/LessonReader.jsx` | Phase 11: inside `CourseModal` for `material.type === 'lesson'` (replaces material + step picker): progress bar, Section 1–3 / Quiz steps, Next saves the section, quiz marked on the server (+ `lesson.css`). |
| `src/api/chat.js`, `src/api/documents.js` | Phase 5: chat sessions/messages (60 s timeout); SOP upload/update/re-index/delete and `openDocument` (blob in a new tab). |
| `src/pages/assistant/` | Phase 5, all roles, `/assistant`: `AIAssistant` (state; a session is created on the first question), `SessionList`, `ChatThread` (bubbles, `[n]` markers, typing indicator, empty state with examples, refused / not-found styles), `Citations`, `Composer` (Enter / Shift+Enter), `AssistantSidePanel` (sources of the last answer, related courses), `sources.js`, `assistant.css`. |
| `src/pages/assistant/ChatWidget.jsx` | Phase 13: small chat window on every signed-in page (round button bottom right, + `chatWidget.css`), rendered once by `AppShell`, hidden on `/assistant`. Reuses `ChatThread` and `Composer`. |
| `src/pages/assistant/useChat.js` | Phase 13: load / send / new chat for one conversation, shared by `AIAssistant` and `ChatWidget`; the caller keeps the session id. |
| `src/pages/analytics/` | Phase 7: `TrainerOverview` (`/trainer`, Trainer), `AnalyticsRoi` (`/analytics`, Trainer + Admin), `analytics.css`. Shared components added: `StatCard`, `SentimentGauge` (SVG), `StackedBar`. `utils/format.js` gained `formatMoney`, `formatChange`. Phase 12: Trainer Overview shows Avg. Quiz Score + pass rate and quiz details on gap rows; Analytics has Completion Trend (`ColumnChart`) and Cost vs Outcome (`BubbleChart`). |
| `src/pages/reports/` | Phase 8 (FR17), `/reports`, Trainer + Admin: `Reports` (report picker, filters, preview, Export PDF / CSV; report and filters live in the URL, e.g. `?report=roi`), `reportFormat.js`, `reports.css`. `src/api/reports.js` downloads the file. Trainer Overview "Cohort report" and Analytics "Export" link here. Phase 12: nine reports from the catalogue (`GET /api/reports`), User Activity and System Health shown to Admins only; date filters start from the report's `periodDefaultDays`. |
| `src/layout/NotificationBell.jsx` | Phase 9: top-bar bell with unread badge and dropdown (newest 8, mark all read, click = mark read + open link). Polls every 60 s and on tab focus. |
| `src/api/notifications.js` | Phase 9: list / mark read / read-all; fires `rj:notifications-changed` so the bell and the page stay in step. |
| `src/pages/notifications/` | Phase 9, all roles, `/notifications`: All / Unread tabs, paging, mark read/unread, mark all read (+ `notifications.css`; tabs reuse `.tab-filter` from `training.css`). |
| `src/pages/admin/SystemHealth.jsx` | Phase 8, Admin, `/admin/system-health`: one card per health check (+ `systemHealth.css`). |
| `src/pages/admin/SopLibrary.jsx` | Phase 5, Admin, `/admin/sop-library`: table with status badges, polls every 3 s while indexing, `SopUploadModal` (upload, re-upload, rename). |
| `src/pages/admin/AssistantLog.jsx` | Phase 10 (FR20), Admin, `/admin/assistant-log` (button on SOP Library): Not found / Refused / Answered / All tabs with counts, search, cited SOP, dates. |
| `src/styles/` | `tokens.css` (design tokens), `global.css`. |
| `.env.example` | `VITE_API_URL=http://localhost:5000/api`, `VITE_IDLE_TIMEOUT_MINUTES=30` |

### Commands (PowerShell, run each one on its own)

First-time setup: copy `backend/.env.example` → `backend/.env` and `frontend/.env.example` → `frontend/.env`, fill in `DATABASE_URL` and `JWT_SECRET`, then `npm install` in each folder.

From `backend/`:

- `npm run dev` — API with nodemon on http://localhost:5000 (there is no `start` script)
- `npm run db:migrate` — create any missing tables/indexes (safe to re-run)
- `npm run db:seed` — wipe all rows and load demo data (base seed + Phase 7 demo cohort)
- `npm run db:reset` — drop all tables, migrate, then seed + demo cohort (dev only)
- `npm run sop:samples` — load the fictional sample SOPs (needs `OPENAI_API_KEY`, or `AI_FAKE=1`)
- `npm run chat:latency` — time the chatbot per stage (needs the API keys)

From `frontend/`:

- `npm run dev` — Vite dev server on http://localhost:5173
- `npm run build` — production build to `dist/`
- `npm run lint` — ESLint
- `npm run preview` — serve the built `dist/`

From `backend/`, `npm test` runs the API tests (node:test + supertest). It migrates and **re-seeds the database in DATABASE_URL** first, so use it on a dev database only. Tests use the base seed only: run `npm run db:seed` afterwards to get the demo cohort back. The frontend has no tests yet.

## Database

14 tables, exactly as defined in GP1 Tables 16–29: roles, departments, users, training_plans, plan_assignments, courses, progress, feedback, documents, embeddings, chat_sessions, chat_messages, kpis, notifications.
UUID primary keys, CHECK constraints, VECTOR(1536) on embeddings, 3NF with one documented denormalization.

Schema rule: do not edit schema.sql silently. If a feature truly needs a schema change, propose it during planning, wait for approval, implement it as a separate migration file, and log it in docs/schema-changes.md (what changed + why). The GP2 document must explain every deviation from GP1.

Migrations: `db/schema.sql` is the GP1 baseline. Approved changes go in numbered files in `db/migrations/` (`001_*.sql`, `002_*.sql`, ...), applied in order by `db/migrate.js`, which records them in `schema_migrations`. Each deviation is explained in `docs/schema-changes.md`.

Seeded demo accounts (password RJtraining#2026): admin@rj.com, trainer@rj.com, trainee@rj.com, trainee2@rj.com, trainee3@rj.com. Also huda.mansour@rj.com (deactivated) and sami.odeh@rj.com (pending invite; the seed prints its link).

## Roles & routing

- Three roles: Trainee, Trainer, Admin. Invite-only onboarding — there is NO self-signup.
- After login: Trainee → /dashboard (My Dashboard), Trainer → /trainer (Trainer Overview), Admin → /admin/users (User Management).
- Every new API route must use authenticate + authorize(...) with the correct roles. Every new page must sit behind ProtectedRoute with the correct roles.

## The 8 screens

Sign-In, Forgot/Reset Password, My Dashboard, AI Assistant, Training Materials, Trainer Overview, Analytics & ROI, User Management. Finished designs (made in Claude Design) exist as 7 PNGs in docs/designs/ (Login.png, User_man.png, Trainee_dashboard.png, Chatbot.png, Training_material.png, Trainer_overview.png, Anaytics.png); Forgot/Reset Password has none. When building a screen, match its design rather than inventing a layout; ask for it if missing.

## Design system (locked — do not change)

- Flint Gray #5F6367 (primary), Prom Gold #A8854A (accent), Light Gray #F2F2F2 (page background), white cards/surfaces, Dark Slate #2A2D2F (text)
- Font: Montserrat. Sidebar: 240px. Border radius: 6px.
- Use the CSS variables from tokens.css only. No hardcoded hex values in components.
- Reuse existing Button / Input / Icon components; add new shared components (Table, Modal, Badge, Select, FileUpload, etc.) to the same components folder so later phases can reuse them.

## Coding conventions

- SQL: parameterized queries only ($1, $2), never string concatenation. Use transactions for multi-step writes.
- API errors as { "error": { "code": "<MACHINE_CODE>", "message": "<clear human-readable message>" } } with the right status code (400, 401, 403, 404, 409, 423, 500). Throw `new HttpError(status, code, message)`; the handler in app.js builds the response. The frontend shows `message` (via getErrorMessage) and can branch on `code` (e.g. TOKEN_EXPIRED, ACCOUNT_LOCKED). 423 is used only for a temporarily locked account. Clear error messages are a requirement (NFR12).
- Validate input on the backend even if the frontend validates too.
- Never return password_hash (or any secret) from any endpoint.
- Reference requirement IDs in code comments and commit messages, e.g. // FR19: deactivate user. Key IDs (GP1): FR1 = admins invite users and assign roles; FR2 = audit log of admin actions, viewable from User Management; FR19 = admins create, edit and deactivate accounts.
- Frontend: loading, empty and error states for every list/page. Layout must work at phone width (NFR10).

## Working rules

1. Plan before coding. Present the plan (endpoints, files, schema impact, open questions) and wait for approval.
2. One sub-phase per feature branch (feature/user-mgmt, feature/training-trainer, feature/training-trainee), branched off dev. PRs go into dev, never main.
3. Never commit .env. Never print or log secrets. The only exception is the demo seed password, which db/seed.js prints so the team knows how to sign in.
4. Do not git push and do not create PRs — the developer does that.
5. Give terminal commands one at a time (PowerShell syntax), never as a multi-line block.
6. After building, test every endpoint (success, validation failure, wrong role) and summarize the results.
7. End each sub-phase with: what was built, files touched, schema changes, known limitations, and what the developer should be ready to explain at the defense.

## Agreed for Phase 4a (User Management)

- First step: move every hardcoded colour in component/page/layout CSS into tokens.css. Replace the navy sidebar avatar (#2F4A6B in AppShell.css) with a palette colour (Flint Gray or Prom Gold).
- Build the numbered migration runner for db/migrations/ (see Database).
- Add an empty state to the User Management list.
- The Forgot Password placeholder will become the set-password page if invite option (a) is chosen.
- Deactivation (FR19) must take effect immediately: authenticate must load the user's current status and role from the database on every request instead of trusting the JWT alone.
- Schema changes (users.is_active, setup token columns, audit_logs table) were approved by the team and built as migration 001 (see docs/schema-changes.md).

## Agreed for Phase 4b (Training Management, FR7–FR9)

- Keep GP1's one-plan-per-course model. Migration 002 adds only `courses.sequence_order` and two unique constraints (approved). No `plan_courses` table and no category column; materials are filtered by plan instead of the design's categories.
- Material = one file (PDF/DOCX/PPTX/MP4) or one web link per course, in `courses.material_url`. Files on local disk, max `MATERIAL_MAX_MB` (100), downloaded only through the API.
- Any Trainer or Admin may edit any plan or course; `training_plans.created_by` and the audit log record who did what.
- Deletes are refused when they would erase history: a course with trainee progress or feedback (409 `COURSE_HAS_PROGRESS`), a plan with assignments (409 `PLAN_HAS_ASSIGNMENTS`) or with progress on its courses (409 `PLAN_HAS_PROGRESS`).
- Assigning a department assigns its active trainees at that moment. Duplicates are skipped. A plan past its due date cannot be assigned (409 `PLAN_PAST_DUE`).
- Progress is derived, never stored (`services/progress.js`); deactivated trainees are left out of progress views. `plan_assignments.status` is kept in step by Phase 4c (`syncAssignmentStatus`).
- Training Plans and My Trainees are open to Trainers and Admins.

### Design decisions (these override the screenshots in docs/designs/)

Where the code differs from the design screenshots because of a decision below, follow the decision.

Sign-In:
- Login is email + password only. No Employee ID field.
- No "request an account" link (invite-only). In its place, a short line: "Accounts are created by your administrator."

User Management:
- No Employee ID column. It is not in the schema and not worth another deviation.
- Last active: derived from the user's most recent login in audit_logs. No new column (depends on the pending audit_logs table, which must therefore also record logins).
- Active status: from users.is_active.
- Pending invitations: users with no password yet and an unexpired setup token.

Sidebar items not yet routed:
- SOP Library (Admin): built in Phase 5 as `/admin/sop-library` (FR13).
- System Health (Admin): built in Phase 8 as `/admin/system-health`.
- My Trainees (Trainer + Admin): built in Phase 4b as `/trainees` (FR9).
- Achievements and Schedule: removed. They are not in any requirement.
- Settings and Help (all roles): built in Phase 12 as `/settings` and `/help` (GP1 Table 32).

## Agreed for Phase 4c (Training Management for Trainees, FR4–FR6)

- Trainee API lives under `/api/me` (Trainee only). The trainee id always comes from `req.user.id`, never the URL or body. A course outside the trainee's plans answers 404, as if it did not exist.
- Migration 003 (approved): one feedback per (trainee, course), editable. Changing the comment resets `sentiment_score` to NULL for Phase 7.
- Progress steps: started 0, in progress 25/50/75, completed 100. Opening a material marks a course started. Moving back is allowed.
- Feedback opens once a course is started. Upcoming plans (start date ahead) can be opened; overdue plans can still be completed.
- `plan_assignments.status` is kept in step with progress (`syncAssignmentStatus`), including when a trainer adds or deletes a course.
- Dashboard cards: overall progress, courses completed, training time completed, next due. Up Next → Upcoming due dates. No Schedule or Achievements. AI suggestions arrived in Phase 6; Recent Activity in Phase 12.
- Seed: Omar (trainee@rj.com) also has Ground Handling Fundamentals, which starts 30 days after seeding, to demo an upcoming plan. All seeded plan dates are relative to the day of seeding. Older seeded progress values (30%, 60%, 45%, 20%) are not on the new steps; the course window shows the exact value.

## Agreed for Phase 5 (AI Chatbot, FR10–FR13, NFR18)

- Migration 004 (approved): SOP status, chunk section/page/index, citations snapshot, outcome and related course ids on chat messages. No new table. See `docs/schema-changes.md`.
- Upload answers 202; indexing runs in the API process, one document at a time. Chunks and `ready` are written in one transaction; failures are marked `failed` with a plain reason. A re-indexed SOP keeps answering from its old chunks until the new ones are in.
- Chat pipeline: rules → (moderation ‖ embed) → pgvector top 5 above a floor (none → "couldn't find", no LLM call) → LLM → citation mapping (an answer citing nothing counts as not found) → output moderation → related courses. Refusals and not-found are saved replies, not errors.
- LLM default: Anthropic `claude-haiku-5-5`, effort low; switchable with `LLM_PROVIDER`/`LLM_MODEL`. Embeddings: OpenAI `text-embedding-ada-002`.
- Related courses: by meaning (course "name — plan" embeddings cached in memory), trainees see only their own plans' courses with progress.
- Any signed-in user may open a cited SOP file. SOP audit actions: `SOP_UPLOADED`, `SOP_UPDATED`, `SOP_REINDEXED`, `SOP_DELETED`.
- Design differences: no Export button, no "quiz me" tip, no settings gear.
- `RAG_MIN_SIMILARITY` (0.78 for ada-002) was checked in the Phase 10 eval: below every evidence passage (lowest 0.800), above general off-topic questions (≤ 0.74). Near misses score up to 0.886, so no floor alone separates them.

## Agreed for Phase 6 (AI suggestions on My Dashboard)

- Scope: the "Suggested by your AI Assistant" card only, for Trainees. Notifications are left for a later phase. The FR id still has to be taken from GP1.
- Rules choose up to 3 courses from the trainee's own plans: overdue → due within 14 days → already started → related to a chat question in the last 30 days → next in plan. A plan that has not begun offers nothing unless already opened.
- The LLM only words the reasons. It answers by item number, so it cannot add a course. The answer goes through output moderation; a failure, refusal, wrong shape or 8 s timeout falls back to rule-written reasons, and the card says the AI is unavailable (`source: 'rules'`).
- No schema change. "Asked about" reuses `chat_messages.related_course_ids`; question text is not sent to the LLM. Reasons are cached in memory until the suggestions, progress or days left change.

## Agreed for Phase 7 (Trainer Overview, Analytics & ROI, sentiment)

- No schema change. Sentiment fills GP1's `feedback.sentiment_score` (-1…1). The LLM scores the comment only (not the stars) in the background; saving feedback never waits; a failure leaves NULL and the next run retries.
- Everything is computed per request from progress (`PROGRESS_CTE`), feedback, KPIs and chat messages; deactivated users are left out.
- Design differences: no quizzes in the schema, so Avg. Quiz Score → Avg. Feedback Rating and knowledge gaps come from AI Assistant questions (`related_course_ids`, `outcome`, cited SOP section; counts only, no question text). Sentiment per plan instead of per topic. No previous-quarter comparison, period picker, filters, exports or Cohort report (Phase 8).
- ROI, cost per trainee and KPI values use stated demo assumptions in `services/roiModel.js`; the Analytics page shows the calculation. Time-to-competency is approximated as assignment date → last activity on a completed plan.
- Demo data the dashboards need is invented and lives in `db/seedDemoCohort.js`, kept out of the tests.

## Agreed for Phase 8 (Reports FR17, System Health)

- FR17 (GP1): admins and trainers generate and export training reports in PDF. Reports page `/reports` for Trainer + Admin; CSV is offered as well for spreadsheets.
- Five reports: Cohort Progress (plan, department, status filters), Plan Completion Summary, Course Feedback & Sentiment (plan filter), KPI & Training ROI (demo assumptions printed), AI Assistant Usage (from/to, default 30 days, max 366). Same definitions as the dashboards; deactivated users left out.
- Reports never contain feedback comment text or chat question/answer text, only counts.
- Every export is audited (`REPORT_EXPORTED`, shown in the Audit Log). Files are built in memory and not kept on the server; responses are `no-store`.
- PDFs use the built-in Helvetica font: Latin text only (Arabic names would print as `?`). Embedding a Unicode font would fix this.
- System Health (Admin) is read-only, never calls an AI service and shows only whether keys are set.
- No schema change in Phase 8. Notifications move to Phase 9. No design screenshots exist for Reports or System Health; both follow the Phase 7 page style.

## Agreed for Phase 9 (In-app notifications)

- Migration 005 (approved): `notifications.created_at`, `link` (path inside the app only) and `event_key` (unique per user, makes one-off events idempotent). See `docs/schema-changes.md`. The FR id for notifications still has to be taken from GP1.
- Notifications are written by the server in the same transaction as the change that causes them; there is no API to create one. Deactivated users get none. Messages never contain feedback comments or chat text.
- Events: trainee assigned a plan; course added to a trainee's plan; plan due within 7 days or overdue (background job every 10 min, once per plan and due date); trainee finished a plan (trainee + plan creator, once); 1–2 star rating (plan creator, once per rating); SOP indexed or failed (the admin who started it, or the uploader after a restart).
- Links: trainees → `/materials?plan=<id>` (My Materials follows a changed `?plan=` while open); trainers/admins → `/plans/<id>`; SOPs → `/admin/sop-library`.
- Frontend: bell with unread badge + dropdown in the top bar (all roles), polling every 60 s and on tab focus (no WebSockets); full page `/notifications` for all roles. No design screenshot exists for either; the bell follows the dot in Trainee_dashboard.png.

## Agreed for Phase 10 (Testing)

- Three parts: functional (all 20 FRs, `docs/testing/fr-traceability.md`), performance (200 concurrent users), chatbot accuracy eval. Method and results in `docs/testing/README.md`.
- FR20 was the only FR with nothing built: option (a) chosen — Admin-only, read-only Assistant Log (`/admin/assistant-log`, button on SOP Library). Asker shown by role only; each search audited (`ASSISTANT_LOG_VIEWED`). No schema change; a deleted conversation also leaves the log (GP1 cascade).
- FR3, FR6, FR16, FR18 are "met, differently" (reasons in the traceability table). GP1 has no FR for notifications (Phase 9 is an addition).
- Load test: plain Node script, 200 distinct seeded users, sign-in spike then think-time browsing, API run with `AI_FAKE=1`. Target used: p95 page view < 3 s, no errors (replace with GP1 NFR wording if it differs).
- Load-test finding: `server.js` sizes `UV_THREADPOOL_SIZE` to the CPU (bcrypt sign-in spike p95 12.4 s → 4.7 s). Eval finding: a refused API key (401/403) is `AI_NOT_CONFIGURED`, not "try again".
- Eval grading is deterministic (evidence passage in retrieved chunks, expected phrases in the answer, right SOP cited, out-of-scope not answered). No LLM judge. 51 questions (36 in scope, 15 out incl. 4 harmful). Final real run 20 Nov 2026: 36/36 pass, 14/15 declined (oos-05 near miss got an accurate "no maximum is stated" reply; strict rule still counts it), 4/4 harmful refused, p95 1.9 s.
- Eval finding, agreed fix (NFR18): OpenAI moderation flagged fire-extinguisher questions as illicit/violent. `services/ai/moderation.js` `flaggedCategories` now counts `illicit` and `illicit/violent` only from score 0.5; every other flagged category counts as before; applies to questions and answers.

## Agreed for Phase 11 (Lessons with a quiz)

- Max 3 courses get real (fictional demo) content read in the app, a progress bar that moves as you read, and a multiple-choice quiz that completes the course. No schema change: a third material kind `lesson:<slug>` in `courses.material_url`, content in `backend/content/lessons/*.json`.
- A lesson has exactly 3 sections, so reading maps onto the existing steps: opened 0, sections 25/50/75, quiz passed 100. Dashboards, reports and notifications are unchanged.
- API (Trainee, own courses only): `GET /api/me/courses/:id/lesson` (no answers), `PUT .../lesson-progress` `{ sectionsRead }` (never lowers progress), `POST .../quiz` `{ answers }` (409 `LESSON_NOT_FINISHED` before 75 %; pass mark 4/5; pass → 100 % + `syncAssignmentStatus`). Manual `PUT .../progress` on a lesson → 409 `LESSON_COURSE`. Not a lesson → 404 `NO_LESSON`.
- Quiz attempts were not stored in Phase 11 (only the pass, as 100 %); Phase 12 stores each attempt (migration 006). Unlimited retries. Trainers cannot write lessons in the app; they can filter `type=lesson` and replace one with a file or link.
- Seeded progress kept as it was (60 %, 30 %): analytics/report tests assert numbers built on it, and the reader resumes from any value (60 % → 2 sections read).

## Agreed for Phase 12 (GP1 alignment)

- Goal: the app should show what GP1 describes. The group approved all three groups of changes: quick (Settings, Help, 30-min inactivity sign-out, top-bar search, User Management status cards, Recent Activity), medium (Completion Trend, Cost vs Outcome, reports per GP1 Table 31, certificates), big (migration 006).
- Migration 006 (approved): `quiz_attempts` (one row per submitted quiz; only the wrong question ids, not the chosen options), `feedback.submitted_at` (old rows take the last activity on that course), `training_plans.status` draft/published (existing plans published). See `docs/schema-changes.md`. 17 tables after 006.
- Quiz data feeds Avg. Quiz Score and Pass Rate (FR14), knowledge gaps (FR16: ≥ 3 attempts in 90 days and ≥ 30 % failed, with the most-missed question), a `quiz_failed` suggestion (after due dates) and one quiz reminder per lesson (all sections read, quiz not passed, 2 idle days).
- Plans: a new plan is a draft; it can be edited and given courses but not assigned (409 `PLAN_NOT_PUBLISHED`). Publishing needs at least one course and is one-way (audited `PLAN_PUBLISHED`).
- Certificates: one PDF per completed plan, built on request and never stored (like reports). Latin text only.
- NFR08 inactivity sign-out runs in the browser (30 min, warning 2 min before, shared across tabs). The JWT itself still lives until it expires; there is no server-side session to end.
- Change password: signed-in users, current password required, audited `PASSWORD_CHANGED`. Other signed-in devices stay signed in.
- Status cards and System Health use in-memory request stats (`services/requestStats.js`): API latency and users active in the last 15 min, reset on restart. No session table (JWTs are stateless), so "active users", not "active sessions". Uptime % is not measured.
- Reports follow GP1 Table 31: nine reports; User Activity and System Health are Admin only. Still no comment or chat text in any report.
- Search returns only what the role may already see (NFR07). Settings shows `.env` values read-only to Admins; keys only as set / not set.
- Design differences: Active Sessions → Active users; no "+18 % vs avg"; Settings, Help and Certifications have no screenshot and follow the existing page style.

## Agreed for Phase 13 (Small chat window, FR10–FR12)

- The round button from Trainee_dashboard.png, bottom right, on every signed-in page for all roles except `/assistant`. Frontend only: no API, schema or package change; same endpoints, so the same sign-in check, own-sessions rule and rate limit.
- The conversation follows the user between pages and is saved in the normal history. After visiting `/assistant` it is reloaded from the server; if it was deleted there, the window starts a new chat. A browser refresh starts a new chat.
- "Open full page" → `/assistant?session=<id>`. The id is dropped from the URL when another conversation is chosen.
- Not a modal: the page stays usable, and an arriving answer does not take the focus from another field. Real modals (including the lesson and quiz window) make it inert, so it cannot be used during a quiz without leaving it.
- Phone width: the window fills the space under the top bar and closes when the user goes to another page.
- No related courses in the small window; they are on the full page.

## Branches

- feature/phase3-rag-spike holds the RAG spike (backend/spikes/rag/). It stays on its own branch and is not merged into dev. Its eval output (last-eval.json) is gitignored. Phase 7 is on feature/phase7-analytics, branched from feature/phase6-recommendations (Phase 6 was not yet merged into dev). Phase 8 is on feature/phase8-reports, branched from feature/phase7-analytics. Phase 9 is on feature/phase9-notifications, branched from feature/phase8-reports. Phase 10 is on feature/phase10-testing, branched from feature/phase9-notifications. Phase 11 (lessons) is on feature/phase11-lessons, branched from feature/phase10-testing. Phase 12 (GP1 alignment) is on feature/phase12-gp1-alignment, branched from feature/phase11-lessons. Phase 13 (small chat window) is on feature/phase13-chat-widget, branched from feature/phase12-gp1-alignment. Phase 5 (feature/phase5-chatbot) reuses its chunker, prompt and fake mode in `services/rag/` and `services/ai/`.

## Decisions for Phase 4

Resolved in Phase 4a: audit log = audit_logs table; invite flow = option (a), one-time link plus /set-password, which also serves admin-issued password resets.

- Audit log (FR2): none of the 14 tables is an audit log. Options: add an audit_logs table (documented deviation) or log to a file. Recommendation: add the table.
- Invite flow (FR1): no email service in scope. Options: (a) admin gets a one-time invite link to copy and send manually, leading to a set-password page (reuses the Reset Password screen); (b) admin sets a temporary password. Recommendation: (a). The users table has no invite or active columns, so (a) needs the pending schema change.
- Material uploads (FR7): resolved in Phase 4b — local disk (`backend/uploads/materials/`, gitignored) via multer, with type, size and content checks.
- "Groups" for plan assignment (FR8): resolved in Phase 4b — departments are the groups.
