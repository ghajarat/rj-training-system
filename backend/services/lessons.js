// Phase 11: lessons read inside the app, with a multiple-choice quiz at the end.
//
// A lesson is a third kind of course material, next to a web link and an
// uploaded file. courses.material_url holds "lesson:<slug>" and the content
// lives in backend/content/lessons/<slug>.json (part of the code, reviewed in
// git). No schema change: progress is still the GP1 progress.completion_pct.
//
// A lesson always has exactly 3 sections, so reading maps onto the existing
// progress steps (Phase 4c decision 1) with nothing new to explain:
//   opened 0% · section 1 read 25% · section 2 read 50% · section 3 read 75%
//   quiz passed 100%
// The dashboards, reports and notifications therefore work unchanged.
//
// The correct answers stay on the server. The trainee gets the questions
// without them (forTrainee), and the server marks the answers (grade).
const fs = require('fs');
const path = require('path');

const LESSONS_DIR = path.join(__dirname, '..', 'content', 'lessons');
const LESSON_PREFIX = 'lesson:';
const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const SECTION_COUNT = 3;
const STEP = 25;                       // one section = one progress step
const QUIZ_UNLOCK_PCT = SECTION_COUNT * STEP;   // 75: every section read

// Checks a lesson file once, at load time, so a mistake in the content
// (an answer index out of range, a missing section) fails loudly on start
// instead of confusing a trainee later.
function checkLesson(lesson, file) {
  const fail = (why) => { throw new Error(`Lesson ${file}: ${why}`); };
  if (!SLUG_RE.test(lesson.slug || '') || `${lesson.slug}.json` !== file) fail('slug must match the file name');
  if (!lesson.title) fail('title is missing');
  if (!Array.isArray(lesson.sections) || lesson.sections.length !== SECTION_COUNT) {
    fail(`must have exactly ${SECTION_COUNT} sections`);
  }
  for (const s of lesson.sections) {
    if (!s.heading || !Array.isArray(s.paragraphs) || !s.paragraphs.length) fail('every section needs a heading and paragraphs');
  }
  const qs = lesson.questions;
  if (!Array.isArray(qs) || !qs.length) fail('needs at least one question');
  const ids = new Set();
  for (const q of qs) {
    if (!q.id || ids.has(q.id)) fail('question ids must be present and unique');
    ids.add(q.id);
    if (!Array.isArray(q.options) || q.options.length < 2) fail(`question ${q.id} needs at least 2 options`);
    if (!Number.isInteger(q.answer) || q.answer < 0 || q.answer >= q.options.length) fail(`question ${q.id} has no valid answer`);
  }
  if (!Number.isInteger(lesson.passMark) || lesson.passMark < 1 || lesson.passMark > qs.length) fail('passMark is out of range');
}

// Read once and kept in memory: the files only change with a new release.
let cache = null;
function all() {
  if (!cache) {
    cache = new Map();
    const files = fs.existsSync(LESSONS_DIR) ? fs.readdirSync(LESSONS_DIR).filter(f => f.endsWith('.json')) : [];
    for (const file of files) {
      const lesson = JSON.parse(fs.readFileSync(path.join(LESSONS_DIR, file), 'utf8'));
      checkLesson(lesson, file);
      cache.set(lesson.slug, lesson);
    }
  }
  return cache;
}

const isLesson = (materialUrl) => typeof materialUrl === 'string' && materialUrl.startsWith(LESSON_PREFIX);
const toLessonUrl = (slug) => `${LESSON_PREFIX}${slug}`;

// The lesson a material_url points at, or null (not a lesson, or unknown slug).
function find(materialUrl) {
  if (!isLesson(materialUrl)) return null;
  return all().get(materialUrl.slice(LESSON_PREFIX.length)) || null;
}

// What the trainee's browser receives: everything except the answers and
// their explanations.
function forTrainee(lesson) {
  return {
    title: lesson.title,
    notice: lesson.notice || null,
    passMark: lesson.passMark,
    sections: lesson.sections,
    questions: lesson.questions.map(({ id, text, options }) => ({ id, text, options })),
  };
}

// 0..3 sections read  →  0 / 25 / 50 / 75 %
const pctForSections = (sectionsRead) => sectionsRead * STEP;

// The other way round, for resuming. Works for any stored value (older
// seeded rows are not on the steps): 60 % → 2 sections read.
const sectionsReadFor = (pct) => Math.min(SECTION_COUNT, Math.floor((pct || 0) / STEP));

// Marks the answers. `answers` is already validated: one option index per
// question, in question order.
//
// After a pass the trainee sees every correct answer with its explanation.
// After a fail they only see WHICH questions were wrong, so retrying is a
// reason to re-read the lesson, not to copy the answers from the last try.
function grade(lesson, answers) {
  const results = lesson.questions.map((q, i) => ({ id: q.id, correct: answers[i] === q.answer }));
  const score = results.filter(r => r.correct).length;
  const passed = score >= lesson.passMark;
  return {
    score,
    total: lesson.questions.length,
    passMark: lesson.passMark,
    passed,
    results: passed
      ? results.map((r, i) => ({ ...r, correctAnswer: lesson.questions[i].answer, explanation: lesson.questions[i].explanation || null }))
      : results,
  };
}

module.exports = {
  LESSON_PREFIX,
  SECTION_COUNT,
  QUIZ_UNLOCK_PCT,
  isLesson,
  toLessonUrl,
  find,
  all,
  forTrainee,
  pctForSections,
  sectionsReadFor,
  grade,
};
