# Schema changes from GP1

`backend/db/schema.sql` is the GP1 baseline (Tables 16–29, 14 tables). Every
change after it is a numbered file in `backend/db/migrations/`, applied once and
in order by `npm run db:migrate`. This file explains each deviation for the GP2
document.

---

## 001_user_management.sql — Phase 4a (User Management)

Approved by the team before implementation.

| Change | Why |
|---|---|
| `users.is_active BOOLEAN NOT NULL DEFAULT TRUE` | **FR19** requires deactivating accounts. A hard `DELETE` would cascade through `progress`, `feedback`, `plan_assignments` and `chat_sessions` (all `ON DELETE CASCADE`) and erase training history that Analytics & ROI needs. A flag keeps the history and makes reactivation possible. |
| `users.password_hash` becomes **nullable** | **FR1** is invite-only: an admin creates the account, then the employee chooses their own password. Between those two moments there is no password. `NULL` is the honest value. Storing a fake placeholder hash would have hidden the state. Sign-in still runs bcrypt against a dummy hash when the column is NULL, so response timing gives nothing away. |
| `users.setup_token_hash CHAR(64) NULL UNIQUE`, `users.setup_token_expires_at TIMESTAMP NULL`, `CHECK` that both are set or both are NULL | **FR1** without an email service: the admin gets a one-time link to send manually (decision (a) in planning). Only the SHA-256 of the token is stored, so a database leak gives no working links. The same two columns serve admin-issued password-reset links, which is why they are named "setup" rather than "invite". There is one active link per user, and issuing a new one replaces the old one. A separate tokens table would have been more normalised, but it would store history nobody reads. |
| New table `audit_logs (log_id, actor_id → users, action, target_user_id → users, details JSONB, created_at)` with indexes on `created_at`, `target_user_id`, `(actor_id, action, created_at)` | **FR2** needs an audit log of admin actions, and none of the 14 GP1 tables can hold one. It records invitations, edits (with from→to values), deactivations, reactivations, setup links, password set, and sign-ins (successful and failed, real accounts only). The FKs use `ON DELETE SET NULL` so log rows outlive the users they mention. `action` is checked in code (`services/audit.js`) rather than by a `CHECK` constraint, so later phases can add actions without a migration. |
| "Last active" on User Management is **derived**, with no new column | It is the newest `LOGIN` row for that user in `audit_logs`. The `(actor_id, action, created_at)` index keeps the lookup fast. A `last_login_at` column would duplicate data the log already has. |
| Account status is **derived**, with no status column | `inactive` when `is_active` is false. `invited` when there is no password and a valid link. `invite_expired` when there is no password and the link has expired. Otherwise `active`. Computed in SQL (`services/users.js`), so it can never drift out of sync. |

### Bookkeeping table (not domain data)

`schema_migrations (filename PK, applied_at)` is created by the migration
runner (`db/migrate.js`) to record which files in `db/migrations/` have run. It
holds no application data and is not part of the GP1 ER model.

### Table count after 001

14 GP1 tables + `audit_logs` + `schema_migrations` = 16 tables.

---

## 002_training_management.sql — Phase 4b (Training Management)

Approved by the team before implementation. The goal was the smallest change
that makes FR7–FR9 possible, so GP1's model is kept: **a course belongs to
exactly one plan** (`courses.plan_id`). A link table (`plan_courses`) was
considered and rejected: it would let one course appear in several plans, but
no requirement asks for that, and it would have meant dropping a GP1 column.
The cost of this choice: using the same material in two plans means two
course rows, each with its own copy of the file and its own progress.

| Change | Why |
|---|---|
| `courses.sequence_order INT NOT NULL`, `CHECK (sequence_order >= 1)` | **FR8**: a training plan is an *ordered* list of courses, and GP1 stores no order. Existing rows were numbered alphabetically within each plan. |
| `UNIQUE (plan_id, sequence_order)` on `courses`, `DEFERRABLE INITIALLY IMMEDIATE` | Two courses cannot share a position. Deferrable because PostgreSQL otherwise checks a unique constraint row by row, and a reorder that swaps positions 1 and 2 in a single `UPDATE` would collide halfway through. Deferred, it is checked once at the end of the statement. |
| `UNIQUE (plan_id, trainee_id)` on `plan_assignments` | **FR8** says to prevent duplicate assignments. A check in code alone can be beaten by two trainers assigning at the same moment; the constraint cannot. The API uses `INSERT ... ON CONFLICT DO NOTHING` and reports who was already assigned. |

### What is deliberately *not* a schema change

| Need | How it is met with the GP1 columns |
|---|---|
| Material type (PDF, DOCX, PPTX, MP4, link) | Derived from `courses.material_url`: `https://...` is a link; `upload:<uuid>.<ext>` is a file in `backend/uploads/materials/`, and its extension is the type. |
| Plan due date | `training_plans.end_date`. |
| Completion %, last activity, overdue (**FR9**) | Computed from `progress` in `services/progress.js`: the average of the plan's courses (a course with no progress row counts as 0%), the newest `progress.last_accessed`, and overdue = `end_date` has passed and completion is under 100%. Nothing is stored, so it cannot go stale. |
| Who created / changed a course | Recorded in `audit_logs` (`COURSE_CREATED`, `COURSE_UPDATED`, ...). Plans already have `training_plans.created_by`. |

`plan_assignments.status` (GP1) is not updated by Phase 4b; the trainee side
(Phase 4c) owns course completion. The Trainer screens show the derived
status from `services/progress.js`.

### Table count after 002

Unchanged: 14 GP1 tables + `audit_logs` + `schema_migrations` = 16 tables.

---

## 003_trainee_feedback.sql — Phase 4c (Training Management for Trainees)

Approved by the team before implementation.

| Change | Why |
|---|---|
| `UNIQUE (trainee_id, course_id)` on `feedback` | **FR6**: a trainee gives one piece of feedback per course and can edit it. Without the constraint, a double click or two open tabs could store two rows, and that trainee would count twice in the course's average rating (Analytics, Phase 7). The API saves with `INSERT ... ON CONFLICT (trainee_id, course_id) DO UPDATE`. Any duplicates from before the rule are removed first. |

### What is deliberately *not* a schema change

| Need | How it is met with the existing columns |
|---|---|
| Course status (not started / started / in progress / completed) | Derived from `progress`: no row = not started; `completion_pct` 0 = started; 1–99 = in progress; 100 = completed. A trainee sets 0, 25, 50, 75 or 100. Opening a material marks the course started. |
| When a trainee last worked on a course | `progress.last_accessed`, set on every progress change. |
| Plan completion (**FR5**) | Still computed in `services/progress.js`. `plan_assignments.status` (GP1) is now kept in step: `completed` when every course of the plan is at 100%, otherwise `active`. It is updated in the same transaction as the progress change, and again when a trainer adds or deletes a course (a new course reopens a finished plan). |
| Sentiment of a feedback comment | `feedback.sentiment_score` (GP1) stays NULL until Phase 7. Editing a comment sets it back to NULL so it is scored again. |

### Table count after 003

Unchanged: 14 GP1 tables + `audit_logs` + `schema_migrations` = 16 tables.

---

## 004_chatbot.sql — Phase 5 (AI Chatbot)

Approved by the team before implementation. GP1's `documents`, `embeddings`,
`chat_sessions` and `chat_messages` tables are kept; each gains only the
columns the chatbot cannot work without. No table is added.

| Change | Why |
|---|---|
| `documents.status` (`processing` / `ready` / `failed`, `CHECK`), `documents.error_message` | **FR13**: an SOP is indexed in the background after upload, because embedding a 20 MB PDF can take longer than an HTTP request should stay open. The admin screen needs to show where each SOP stands, and why it failed (e.g. "scanned PDF, needs OCR"). Status cannot be derived: a document with no chunks could be still processing or have failed. |
| `documents.embedding_model` | Vectors from two different embedding models cannot be compared. Retrieval only searches documents embedded with the configured model, and the SOP Library flags any that need re-indexing after a model change. The Phase 3 spike hid this in a `#embed=` suffix on `file_url`; it now has a proper column. |
| `embeddings.chunk_index` (`NOT NULL`, `>= 0`), `UNIQUE (doc_id, chunk_index)` | Order of a chunk inside its document. The unique index also serves "all chunks of a document", so the GP1 index `idx_embeddings_doc` was dropped as redundant. |
| `embeddings.section`, `embeddings.page` (nullable, `page >= 1`) | **FR11**: a citation shows the heading and PDF page an answer came from. The spike stored the section inside `chunk_text` and parsed it back out; PDFs gave no page at all. DOCX and TXT files have no pages, so `page` is NULL for them. |
| `chat_messages.citations JSONB NOT NULL DEFAULT '[]'` | **FR11 + FR12**: the history must show each answer with its sources. A JSON snapshot (document id and title, section, page, excerpt, similarity) rather than a link table to `embeddings`, because chunks are replaced when an SOP is re-indexed and deleted with it, and an old answer must keep the sources it was given. This is a documented denormalisation. |
| `chat_messages.outcome` (`answered` / `not_found` / `refused`, `CHECK`; NULL for user messages) | Whether a bot reply answered from the SOPs, found nothing, or was refused by the safety filter (**NFR18**). Replaces the spike's string match on a fixed sentence, and lets Analytics (Phase 7) count unanswered questions. |
| `chat_messages.related_course_ids UUID[]` | The 0–3 courses suggested with an answer, so reopening a conversation shows the same side panel. Only ids are stored; names and progress are looked up when the history is read, and deleted courses simply drop out. |

### What is deliberately *not* a schema change

| Need | How it is met without a new column |
|---|---|
| Session title | The session's first question, shortened (`services/chatHistory.js`). |
| Session order and preview | Newest message time and text, from `chat_messages`. |
| Chunk count, file type | `COUNT(*)` on `embeddings`; the extension in `documents.file_url` (`upload:<uuid>.pdf`). |
| Vector index | The HNSW cosine index `idx_embeddings_vector` is already in `schema.sql`. |
| Course ↔ document link for "Related courses" | Not stored: courses are matched to the question by meaning (embedding of "course — plan"), see `services/rag/relatedCourses.js`. |

Rows from before this migration (the Phase 3 spike) are marked `ready` with no
`embedding_model`, so they stay out of search until re-indexed. `npm run db:seed`
removes them anyway.

### Table count after 004

Unchanged: 14 GP1 tables + `audit_logs` + `schema_migrations` = 16 tables.

## Phase 7 — Trainer Overview, Analytics & ROI (no migration)

Phase 7 needs **no schema change**. It reads the GP1 tables and the columns
added earlier:

| Need | Where it comes from |
|---|---|
| Feedback sentiment | GP1's `feedback.sentiment_score` (FLOAT, "computed by the AI module"), now filled by `services/sentiment.js` on a −1…+1 scale. Migration 003 already resets it to NULL when a comment changes. |
| Knowledge gaps | `chat_messages.related_course_ids`, `outcome` and `citations` (migration 004). |
| KPIs before / after | GP1's `kpis` table. Which direction is better, and what one unit is worth, are demo assumptions in `services/roiModel.js`, not columns: they are financial inputs RJ would supply, and the table has no place for them. |
| Costs, time-to-competency, compliance | Derived from `progress`, `courses.duration`, `plan_assignments.assigned_date` and `training_plans.end_date`. |

Considered and rejected: a `feedback.topic` column for the design's
"Sentiment by Topic". Sentiment is shown per training plan instead, which
needs no change and answers the same question for a trainer (which training
is landing badly).

## Phase 8 — Reports (FR17) and System Health (no migration)

Phase 8 needs **no schema change**. Reports are built on each request from
the same tables and SQL as the dashboards (`services/progress.js`,
`services/analytics.js`), so nothing is stored. Each export is written to the
existing `audit_logs` table with a new action, `REPORT_EXPORTED`; actions are
checked in code (`services/audit.js`), not by a CHECK constraint, so no
migration was needed. System Health only reads (`pg_extension`,
`schema_migrations`, `documents`, `feedback`, `users`, `audit_logs`).

Considered and rejected: a `reports` table keeping generated files. A report
is cheap to rebuild and always up to date when rebuilt; a stored copy would
hold personal data that goes stale, and the audit log already records who
exported what and when.

## Phase 9 — In-app notifications (migration 005)

GP1 Table 29 (`notifications`) has `notif_id`, `user_id`, `message` and
`is_read`. Migration `005_notifications.sql` adds three columns. Nothing is
removed or renamed, and no new table is added.

| Change | Why |
|---|---|
| `notifications.created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()` (+ index `(user_id, created_at DESC)`) | The bell and the Notifications page list a user's notifications newest first and show "2 hours ago". GP1 stores no time, so there is no order to show them in. Rows from before the migration get the migration time. |
| `notifications.link TEXT NULL`, `CHECK` it starts with one `/` and is at most 300 characters | Clicking a notification opens the page it is about (a plan, My Materials filtered to a plan, the SOP Library). The link is stored, not rebuilt from the message, so wording can change freely. Only paths inside the app are allowed (also checked in `services/notifications.js`), so a notification can never send someone to an outside site. |
| `notifications.event_key VARCHAR(120) NULL`, `UNIQUE (user_id, event_key)` | Due-date reminders come from a job that runs every 10 minutes; "You completed this plan" can be triggered again if a trainee moves a course back and forward. The key names the event (`plan-due-soon:<planId>:<dueDate>`, `plan-completed:<planId>`, ...) and `INSERT ... ON CONFLICT DO NOTHING` makes a repeat insert nothing. NULL for notifications that may legitimately repeat (a new course added); PostgreSQL treats NULLs as distinct, so those never collide. |

What creates a notification (all in the same transaction as the change that
causes it, so there is never a notification for a change that failed):

| Recipient | Event |
|---|---|
| Trainee | Assigned a plan (FR8); a course added to one of their plans (FR7); a plan due within 7 days or overdue (job, once per plan and due date); finished every course of a plan (FR5, once) |
| Plan creator (Trainer/Admin) | A trainee finished their plan (once per trainee); a trainee rated a course 1 or 2 stars (FR6, star rating only, never the comment) |
| Admin who started the indexing | An SOP is ready, or failed with the reason (FR13) |

Deactivated users get no notifications. Notifications are read and marked
read only by their owner (`/api/notifications`); there is no API to create
one.

Considered and rejected: a `type` column with message templates in the
frontend. Storing the finished sentence is what GP1 already does
(`message TEXT`), keeps old notifications readable if templates change, and
needs one column less. Also rejected: real-time push (WebSockets). The bell
polls once a minute, which is enough for training reminders and needs no
extra server infrastructure.

## Phase 12 — GP1 alignment (migration 006)

Phase 12 closes the gaps between the app and what GP1 describes. Three of
them need data that none of the GP1 tables can hold. Migration
`006_gp1_alignment.sql` adds one table and two columns. Nothing is removed or
renamed. The group approved these changes before they were built.

| Change | Why (GP1 source) |
|---|---|
| New table `quiz_attempts` (`attempt_id`, `trainee_id`, `course_id`, `score`, `total`, `passed`, `wrong_question_ids TEXT[]`, `submitted_at`; `CHECK score <= total`; indexes on `(trainee_id, course_id, submitted_at DESC)` and `(course_id, submitted_at)`) | GP1 builds a lot on assessments: Fig. 10 "Complete Assessments", Fig. 23 "Assessment Submitted → Fail → Retry", Fig. 32 "average quiz score", FR16 "knowledge gaps from performance data", Table 31 "Pass Rate". Phase 11 kept only a pass, as 100 % progress, so none of these could be measured. One row per submitted quiz. Only the ids of the wrongly answered questions are kept, not the chosen options, because that is all the knowledge-gap analysis needs. Deleting a user or course deletes their attempts (cascade, like `progress`). |
| `feedback.submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()` (+ index) | GP1's class diagram has `Feedback.submittedDate`, but Table 23 has no date, so the Feedback & Sentiment report (Table 31) could not be limited to a period. Saving feedback again updates it. Existing rows were backfilled from the trainee's last activity on that course, the closest known time. |
| `training_plans.status VARCHAR(20) NOT NULL DEFAULT 'published'`, `CHECK (status IN ('draft', 'published'))` | GP1 Fig. 23: "Training Plan Draft" → "Training Plan Published" → "Plan Assigned". The API creates every new plan as `draft`. A draft can be edited, and courses can be added to it, but it cannot be assigned (409 `PLAN_NOT_PUBLISHED`), so trainees never see it. `POST /api/plans/:id/publish` publishes it, needs at least one course and cannot be undone. The column default is `published` so that the plans already in use stay assignable. |

What uses the new data:

- **Quiz attempts.** Avg. Quiz Score and pass rate (Trainer Overview). Knowledge
  gaps: a course is also flagged when at least 3 attempts in 90 days fail 30 %
  or more of the time, and the most-missed question is shown. Suggestions: a
  failed quiz suggests that course again. Reminders: a quiz ready but not taken
  for 2 days, and a failed quiz not retried for 2 days, once each. "Your
  attempts" in the lesson. Recent Activity. The quiz columns of the Trainee
  Progress and Plan & Course Completion reports.
- **`feedback.submitted_at`.** The from/to filter of the Feedback & Sentiment
  report, and Recent Activity.
- **`training_plans.status`.** The Draft/Published badge and filter (Training
  Plans), the Publish button, the refusal to assign a draft, and the
  `PLAN_PUBLISHED` audit action.

What is deliberately *not* a schema change:

- **Certificates.** The PDF is built when it is downloaded, from the completed
  assignment (`plan_assignments`). The certificate number is derived from the
  assignment id and the completion date, so it is the same every time. Nothing
  is stored.
- **Recent Activity.** A read-only union of `progress`, `quiz_attempts`,
  `feedback` and `plan_assignments`.
- **Search.** Plain `ILIKE` queries over existing tables. The roles rules decide
  what each user may find.
- **Password change and 30-minute inactivity logout (NFR08).** Reuse
  `users.password_hash`. The timeout runs in the browser, so there is no
  session table.
- **API response times and active users** (System Health, User Management
  cards). These are kept in memory since the server started, not stored.
- **New audit actions** `PASSWORD_CHANGED` and `PLAN_PUBLISHED`. Like the
  earlier ones, they are checked in code (`services/audit.js`).

### Table count after 006

14 GP1 tables + `audit_logs` + `quiz_attempts` + `schema_migrations` = 17 tables.
