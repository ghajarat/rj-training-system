# Functional testing: the 20 GP1 requirements

Each functional requirement from GP1 (Table of functional requirements) is matched to:

- the code that implements it,
- the automated API tests that check it (`backend/test/`, run with `npm test`; the FR id is in each test's name), and
- the manual check of the screen, done in the browser for each role at desktop and phone width (NFR10).

Status uses three values. **Met** means the requirement works as written. **Met, differently** means the requirement is met in a different way than GP1 describes, for a recorded reason. **Partly met** means part of the requirement is not built. The GP2 document must explain every row that is not **Met**.

Results of the last run are in [README.md](README.md#results).

| FR | Requirement (GP1) | Where it is built | Automated tests | Manual UI check | Status |
|---|---|---|---|---|---|
| FR1 | Admins invite new users and assign roles in User Management | `routes/users.js` (`POST /`, `POST /:id/setup-link`), `routes/auth.js` (setup), `/admin/users`, `/set-password` | userManagement: *invite → set password → sign in (FR1)*, *password-reset link for an active user* | Admin invites a Trainee and copies the link. The link opens Set Password, and the new user can sign in. | Met |
| FR2 | Audit log of administrative actions, viewable from User Management | `services/audit.js`, `routes/auditLogs.js`, `/admin/audit-log` | userManagement: *GET /api/audit-logs (FR2)*; trainingManagement: *audit log covers training actions (FR2)*; reports: *export … is audited*; chatbot: *opening the log is audited* | Audit log button on User Management. Filters by action and date. A user's "View activity" entry opens their rows. | Met |
| FR3 | Users reset their password via email verification | One-time reset link that an admin issues: `POST /api/users/:id/setup-link` → `/set-password`. **No email is sent.** | userManagement: *password-reset link for an active user (FR3 as built, FR1)* | Forgot Password tells the user to ask an admin. The admin issues a reset link, and the link sets a new password. | **Met, differently.** There is no email service in scope. The admin hands over the one-time link (Phase 4a decision). |
| FR4 | Trainees view their assigned plans and materials | `routes/me.js` `GET /plans`, `GET /courses/:id/material`, `/dashboard`, `/materials` | traineeTraining: *my plans (FR4, FR5)*, *opening a material (FR4)* | Trainee sees only their own plans. A file opens, a web link opens, and a course outside their plans is 404. | Met |
| FR5 | Trainees track their progress across courses | `PUT /me/courses/:id/progress`, `services/progress.js` | traineeTraining: *updating my progress (FR5)*, *plan completion follows trainer changes (FR5)* | Progress steps in the course window. Dashboard totals update. | Met |
| FR6 | Trainees submit feedback after completing a course | `PUT /me/courses/:id/feedback` | traineeTraining: *feedback on a course (FR6)* | Stars and comment in the course window. Saving again edits the same feedback. | **Met, differently.** Feedback opens once a course is *started*, not only when it is completed (Phase 4c decision 3). |
| FR7 | Trainers upload, update and delete training materials | `routes/courses.js`, `middleware/uploadMaterial.js`, `/materials` | trainingManagement: *courses and materials (FR7)*, *role-based access (NFR07)* | Trainer adds a course with a PDF, replaces it with a link, and deletes it. Delete is refused once trainees have started the course. | Met |
| FR8 | Trainers assign plans to individual trainees or groups | `routes/plans.js` `POST /:id/assignments` (`traineeIds` or `departmentId`) | trainingManagement: *plans CRUD (FR8)*, *assign plans (FR8)*; userManagement: *GET /api/departments (FR8 groups)* | Assign a plan to two trainees, then to a department. Duplicates are skipped. | Met (groups = departments) |
| FR9 | Trainers monitor trainee progress and completion rates | `GET /plans/:id/progress`, `routes/trainees.js`, `/plans/:id`, `/trainees` | trainingManagement: *progress (FR9)* | Plan detail progress table. My Trainees opens a trainee's progress. | Met |
| FR10 | AI chatbot answers training-related questions | `routes/chat.js`, `services/rag/answer.js`, `/assistant` | chatbot: *chat: grounded answers with citations (FR10, FR11)*; chatbotUnits: *prompt building (FR10)*; **accuracy eval** | Ask an SOP question, then an off-topic one. | Met. Accuracy eval (final run): 36/36 correct and cited, 14/15 out-of-scope declined (the one "answer" was accurate), 4/4 harmful refused, p95 1.9 s ([details](README.md#3-chatbot-accuracy-eval)). |
| FR11 | Chatbot answers from uploaded SOPs using RAG | `services/rag/` (chunker, pgvector retrieve, citations) | chatbot: *grounded answers…*, *citations survive the SOP being deleted*; chatbotUnits: *citation mapping (FR11)*; **accuracy eval** (retrieval hit, right SOP cited) | Each answer shows [n] markers. Clicking one opens the cited SOP. | Met. Eval: evidence retrieved 36/36, right SOP cited 36/36. |
| FR12 | Conversation history kept within a session | `services/chatHistory.js` | chatbot: *chat: history and ownership (FR12)*, *refused messages are saved…* | Reload the page and the conversation is still there. A follow-up question uses the earlier context. | Met |
| FR13 | Admins upload and manage SOP documents | `routes/documents.js`, `services/rag/ingest.js`, `/admin/sop-library` | chatbot: *SOP upload and indexing (FR13)*, *SOP changes… (FR13)*; chatbotUnits: *chunker (FR13)* | Upload TXT, DOCX and PDF files. A status badge shows indexing. Rename, re-upload, re-index and delete all work. | Met |
| FR14 | Analytics dashboard of training metrics and KPIs | `services/analytics.js`, `/trainer`, `/analytics` | analytics: *(FR14)* tests: access, cohort numbers, ROI maths, deactivated users left out | Trainer Overview and Analytics & ROI both load, and the numbers agree with Reports. | Met. ROI uses the stated demo assumptions in `roiModel.js`. |
| FR15 | Sentiment analysis of trainee feedback, shown visually | `services/sentiment.js`, `SentimentGauge` | analytics: *sentiment: … (FR15)* (6 tests) | Sentiment gauge and sentiment by plan. | Met |
| FR16 | Identify and highlight knowledge gaps from trainee performance | `services/analytics.js` (knowledge gaps) | analytics: *knowledge gaps: … (FR16)* | Knowledge gaps card on Trainer Overview. | **Met, differently.** There are no quizzes in the GP1 schema, so gaps come from AI Assistant questions per course (Phase 7 decision). |
| FR17 | Admins and trainers generate and export reports in PDF | `services/reports.js`, `services/reportExport.js`, `/reports` | reports: 19 tests *(FR17)* incl. PDF read back, CSV, filters, audit | Each report previews correctly, and the PDF and CSV downloads open. | Met. PDFs print only Latin text (built-in Helvetica font). |
| FR18 | Personalised training paths from role and performance history | `services/recommendations.js`, `AiSuggestions` card on `/dashboard` | recommendations: 16 tests *(FR18)* | The "Suggested by your AI Assistant" card shows up to 3 courses, each with a reason. | **Met, differently.** Suggestions come from the trainee's own assigned plans (which follow their role and department), their progress, due dates and chat questions. No new path is generated. |
| FR19 | Admins create, edit and deactivate accounts | `routes/users.js` | userManagement: *GET /api/users (FR19)*, *PATCH /api/users/:id (FR19)*, *deactivate / reactivate (FR19)* | Edit a role, deactivate a user (they are signed out at once), reactivate. The self and last-admin guards block those actions. | Met |
| FR20 | Logs of chatbot interactions for review and quality improvement | **Phase 10:** `services/assistantLog.js`, `GET /api/assistant-log` (Admin), `/admin/assistant-log` (from SOP Library) | chatbot: *assistant log for review and quality improvement (FR20)* (6 subtests) | Open "Not found", see the unanswered questions, then filter by cited SOP. The asker is shown by role only. | Met. A user who deletes a conversation also removes it from the log (GP1 `ON DELETE CASCADE`). |

## Non-functional checks covered by the same tests

| NFR | Checked by |
|---|---|
| NFR05 passwords hashed | userManagement *login (NFR05)*; `password_hash` is never returned (checked in user DTO tests) |
| NFR07 role-based access | a *role-based access (NFR07)* test in every area. Every route is called by each wrong role and must return 403 or 404. |
| NFR10 phone width | manual UI check at 375 px (see README) |
| NFR12 clear error messages | every 400/403/404/409 test checks `error.code` and a readable `message`; Phase 10 adds the expired-API-key message |
| NFR18 AI safety | chatbot *chat: safety filter (NFR18)*, chatbotUnits *safety rules (NFR18)* and *moderation: weak "illicit" signals…*; accuracy eval out-of-scope set (4/4 harmful refused) |
| Performance (200 concurrent users) | `npm run loadtest`, see [README.md](README.md#2-performance-test) |

## Built but not in GP1's FR list

In-app notifications (Phase 9, `test/notifications.test.js`, 15 tests) have no FR in GP1's table. The GP2 document should describe them as an addition. The GP1 FR list has no requirement for them.
