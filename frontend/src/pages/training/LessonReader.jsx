// Phase 11: a lesson read inside the course window, then its quiz.
//
// Progress comes from the server (course.completionPct, refreshed after
// every save), never from local state, so the bar here always agrees with
// My Dashboard and My Materials:
//   opened 0% · section 1 read 25% · 2 read 50% · 3 read 75% · quiz passed 100%
//
// The browser never receives the correct answers before submitting: the
// server marks the quiz (POST /me/courses/:id/quiz).
import { useEffect, useState } from 'react';
import { getErrorMessage } from '../../api/client';
import { setLessonProgress, submitQuiz } from '../../api/me';
import Badge from '../../components/Badge';
import Button from '../../components/Button';
import Icon from '../../components/Icon';
import ProgressBar from '../../components/ProgressBar';
import useFetch from '../../hooks/useFetch';
import { formatDateTime } from '../../utils/format';
import './lesson.css';

const SECTION_COUNT = 3;   // fixed by the backend (services/lessons.js)
const QUIZ = SECTION_COUNT; // the step after the last section

// Same rule as lessons.sectionsReadFor on the server: 60% → 2 sections read.
const sectionsReadFor = (pct) => Math.min(SECTION_COUNT, Math.floor((pct || 0) / 25));

export default function LessonReader({ course, onUpdate }) {
  const { data, error, loading, reload } = useFetch(`/me/courses/${course.id}/lesson`);
  const [view, setView] = useState(null);       // null = not chosen yet → resume point
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(null);
  // Attempts after a submit here; until then, the ones the lesson came with.
  const [newAttempts, setNewAttempts] = useState(null);

  const sectionsRead = sectionsReadFor(course.completionPct);
  const passed = course.completionPct === 100;
  const notStarted = course.status === 'not_started';

  // Opening the lesson marks the course started (like opening a file).
  useEffect(() => {
    if (!notStarted) return;
    setLessonProgress(course.id, 0).then(onUpdate).catch(() => { /* retried on the first "Next" */ });
  }, [course.id, notStarted, onUpdate]);

  if (loading && !data) return <p className="text-muted">Loading lesson…</p>;
  if (error && !data) {
    return (
      <div className="inline-error" role="alert">
        {error} <Button variant="ghost" size="sm" onClick={reload}>Try again</Button>
      </div>
    );
  }
  if (!data) return null;

  const { lesson } = data;
  // Resume where the trainee left off; after a pass, start from the top.
  const resumeAt = passed ? 0 : Math.min(sectionsRead, QUIZ);
  const current = view ?? resumeAt;
  const canOpen = (step) => step <= sectionsRead;   // read ones, the next one, and the quiz once all are read

  const goTo = (step) => {
    setSaveError(null);
    setView(step);
  };

  // "Next": section `current` is now read. Saved only when it moves progress
  // forward; going through sections already read needs no request.
  const next = async () => {
    const readNow = current + 1;
    if (readNow <= sectionsRead) {
      goTo(readNow);
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      onUpdate(await setLessonProgress(course.id, readNow));
      setView(readNow);
    } catch (err) {
      setSaveError(getErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="lesson">
      <div className="lesson__progress">
        <ProgressBar value={course.completionPct} tone={passed ? 'success' : 'primary'} label="Lesson progress" />
        <span className="field__hint">
          {passed
            ? 'Completed: you passed the quiz.'
            : sectionsRead < SECTION_COUNT
              ? `${sectionsRead} of ${SECTION_COUNT} sections read. Pass the quiz at the end to complete the course.`
              : `All sections read. Pass the quiz (${lesson.passMark} of ${lesson.questions.length}) to complete the course.`}
        </span>
      </div>

      <nav className="lesson__steps" aria-label="Lesson sections">
        {lesson.sections.map((s, i) => (
          <button key={s.heading} type="button"
            className={`lesson__step ${current === i ? 'is-current' : ''} ${i < sectionsRead ? 'is-done' : ''}`}
            aria-current={current === i ? 'step' : undefined}
            disabled={!canOpen(i) || saving}
            onClick={() => goTo(i)}>
            {i < sectionsRead ? <Icon name="check" size={13} /> : <span>{i + 1}</span>}
            <span className="lesson__step-label">Section {i + 1}</span>
          </button>
        ))}
        <button type="button"
          className={`lesson__step ${current === QUIZ ? 'is-current' : ''} ${passed ? 'is-done' : ''}`}
          aria-current={current === QUIZ ? 'step' : undefined}
          disabled={!canOpen(QUIZ) || saving}
          title={canOpen(QUIZ) ? undefined : 'Read every section to open the quiz'}
          onClick={() => goTo(QUIZ)}>
          {passed ? <Icon name="check" size={13} /> : <Icon name="clipboard" size={13} />}
          <span className="lesson__step-label">Quiz</span>
        </button>
      </nav>

      {saveError && <p className="inline-error" role="alert">{saveError}</p>}

      {current < QUIZ ? (
        <article className="lesson__section" key={current}>
          <h3 className="lesson__heading">{lesson.sections[current].heading}</h3>
          {lesson.sections[current].paragraphs.map((p) => <p key={p}>{p}</p>)}
          {lesson.sections[current].bullets?.length > 0 && (
            <ul className="lesson__points">
              {lesson.sections[current].bullets.map((b) => <li key={b}>{b}</li>)}
            </ul>
          )}
          <div className="lesson__nav">
            <Button variant="secondary" size="sm" icon="chevronLeft" disabled={current === 0 || saving}
              onClick={() => goTo(current - 1)}>Back</Button>
            <Button size="sm" icon={current === SECTION_COUNT - 1 ? 'clipboard' : 'arrowRight'} iconPosition="end"
              loading={saving} onClick={next}>
              {current === SECTION_COUNT - 1 ? 'Finish reading, take the quiz' : 'Next section'}
            </Button>
          </div>
        </article>
      ) : (
        <Quiz key={course.id} lesson={lesson} courseId={course.id} alreadyPassed={passed}
          attempts={newAttempts ?? data.attempts ?? []} onAttempts={setNewAttempts}
          onUpdate={onUpdate} onReview={() => goTo(0)} />
      )}

      {lesson.notice && <p className="lesson__notice">{lesson.notice}</p>}
    </div>
  );
}

// The multiple-choice quiz. One answer per question; marked on the server.
// Phase 12: every attempt is stored (migration 006); the last ones are listed
// under the quiz.
function Quiz({ lesson, courseId, alreadyPassed, attempts, onAttempts, onUpdate, onReview }) {
  const total = lesson.questions.length;
  const [answers, setAnswers] = useState(() => Array(total).fill(null));
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const answeredCount = answers.filter((a) => a !== null).length;
  const locked = result?.passed;   // after a pass the answers are shown, not edited

  const choose = (qi, oi) => {
    if (locked) return;
    setAnswers((prev) => prev.map((a, i) => (i === qi ? oi : a)));
    setResult(null);   // a changed answer makes the old marks meaningless
  };

  const submit = async (event) => {
    event.preventDefault();
    if (answeredCount < total) {
      setError(`Please answer all ${total} questions.`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { result: marked, attempts: latest, summary, plans } = await submitQuiz(courseId, answers);
      setResult(marked);
      if (latest) onAttempts(latest);
      onUpdate({ summary, plans });
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const retry = () => {
    setAnswers(Array(total).fill(null));
    setResult(null);
  };

  return (
    <form className="quiz" onSubmit={submit} noValidate>
      <div className="quiz__intro">
        <h3 className="lesson__heading">Quiz</h3>
        <p className="text-muted">
          {total} questions. Answer at least {lesson.passMark} correctly to complete the course.
          {alreadyPassed && !result && ' You have already passed; taking it again cannot lower your progress.'}
        </p>
      </div>

      {result && (
        <div className={`quiz__result ${result.passed ? 'is-pass' : 'is-fail'}`} role="status">
          <Icon name={result.passed ? 'check' : 'alert'} size={18} />
          <div>
            <strong>{result.passed ? 'Passed' : 'Not passed yet'}: {result.score} of {result.total} correct</strong>
            <span>
              {result.passed
                ? 'The course is now completed. The right answers are shown below.'
                : `You need ${result.passMark}. The questions marked wrong need another look; re-read the lesson if you are unsure.`}
            </span>
          </div>
        </div>
      )}

      <ol className="quiz__questions">
        {lesson.questions.map((q, qi) => {
          const mark = result?.results[qi];
          return (
            <li key={q.id} className={`quiz__question ${mark ? (mark.correct ? 'is-right' : 'is-wrong') : ''}`}>
              <fieldset disabled={busy || locked}>
                <legend>
                  <span>{q.text}</span>
                  {mark && (
                    <span className={`quiz__mark ${mark.correct ? 'is-right' : 'is-wrong'}`}>
                      <Icon name={mark.correct ? 'check' : 'close'} size={13} />
                      {mark.correct ? 'Correct' : 'Wrong'}
                    </span>
                  )}
                </legend>
                {q.options.map((option, oi) => {
                  const isAnswer = mark && Number.isInteger(mark.correctAnswer) && mark.correctAnswer === oi;
                  return (
                    <label key={option} className={`quiz__option ${answers[qi] === oi ? 'is-chosen' : ''} ${isAnswer ? 'is-answer' : ''}`}>
                      <input type="radio" name={`q-${q.id}`} checked={answers[qi] === oi}
                        onChange={() => choose(qi, oi)} />
                      <span>{option}</span>
                      {isAnswer && <span className="quiz__answer-tag">Right answer</span>}
                    </label>
                  );
                })}
                {mark?.explanation && <p className="quiz__explanation">{mark.explanation}</p>}
              </fieldset>
            </li>
          );
        })}
      </ol>

      {error && <p className="inline-error" role="alert">{error}</p>}

      <div className="lesson__nav">
        <Button variant="secondary" size="sm" icon="book" onClick={onReview} disabled={busy}>Review the lesson</Button>
        {locked ? (
          <Button variant="secondary" size="sm" icon="refresh" onClick={retry}>Take it again</Button>
        ) : (
          <Button type="submit" size="sm" icon="check" loading={busy} disabled={answeredCount < total}>
            {`Submit answers (${answeredCount}/${total})`}
          </Button>
        )}
      </div>

      {attempts.length > 0 && (
        <section className="quiz__attempts" aria-labelledby={`attempts-${courseId}`}>
          <h4 id={`attempts-${courseId}`}>Your attempts</h4>
          <ul>
            {attempts.map((a) => (
              <li key={a.submittedAt}>
                <Badge tone={a.passed ? 'success' : 'warning'} dot>{a.passed ? 'Passed' : 'Not passed'}</Badge>
                <strong>{a.score} / {a.total}</strong>
                <span className="table__sub">{formatDateTime(a.submittedAt)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </form>
  );
}
