// A trainee's own training (Phase 4c): /api/me on the backend.
// Reads go through useMyTraining() and useFetch (GET /me/recommendations, the
// dashboard's suggestions); these are the writes. Both writes answer
// with the refreshed { summary, plans }, so the caller can show the new
// numbers without a second request.
import api from './client';
import { downloadFile } from './download';
import { downloadMaterial } from './training';

// The backend accepts exactly these steps (decision 1): 0 = started,
// 25/50/75 = in progress, 100 = completed.
export const PROGRESS_STEPS = [0, 25, 50, 75, 100];
export const COMMENT_MAX = 2000;

// FR5
export const setProgress = (courseId, completionPct) => api
  .put(`/me/courses/${courseId}/progress`, { completionPct })
  .then((r) => r.data);

// FR6: creates or edits my one feedback on this course.
export const saveFeedback = (courseId, { rating, comment }) => api
  .put(`/me/courses/${courseId}/feedback`, { rating, comment })
  .then((r) => r.data);

// FR4: only works for courses in my assigned plans (checked by the server).
export const downloadMyMaterial = (course) => downloadMaterial(course, `/me/courses/${course.id}/material`);

// ---------- Phase 11: lessons and quizzes ----------
// The lesson itself is read with useFetch(`/me/courses/${id}/lesson`).

// 0 = opened (marks the course started), 1..3 = sections read. The server
// never lowers progress, so re-reading an early section is safe.
export const setLessonProgress = (courseId, sectionsRead) => api
  .put(`/me/courses/${courseId}/lesson-progress`, { sectionsRead })
  .then((r) => r.data);

// One option index per question, in order. Marked on the server; the
// answer is { result, summary, plans }.
export const submitQuiz = (courseId, answers) => api
  .post(`/me/courses/${courseId}/quiz`, { answers })
  .then((r) => r.data);

// ---------- Phase 12 ----------
// Recent activity is read with useFetch('/me/activity').

// Certificate of completion (PDF) for a plan I have completed.
export const downloadCertificate = (plan) => downloadFile(
  `/me/plans/${plan.planId}/certificate`,
  `rj-certificate-${plan.planName}.pdf`,
);
