-- =====================================================================
-- 006 — GP1 alignment (Phase 12)
-- Deviations from GP1 are explained in docs/schema-changes.md.
-- Runs once, inside a transaction, via db/migrate.js.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Quiz attempts. GP1 builds a lot on assessments (Fig. 10 "Complete
-- Assessments", Fig. 23 "Assessment Submitted → Fail → Retry", Fig. 32
-- "average quiz score", FR16 knowledge gaps from performance data, Table 31
-- "Pass Rate"), but none of the 14 tables can hold a result. One row per
-- submitted quiz. Only the ids of the questions answered wrongly are kept,
-- not the chosen options: that is all the knowledge-gap analysis needs.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS quiz_attempts (
    attempt_id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    trainee_id          UUID NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
    course_id           UUID NOT NULL REFERENCES courses(course_id) ON DELETE CASCADE,
    score               INT  NOT NULL CHECK (score >= 0),
    total               INT  NOT NULL CHECK (total >= 1),
    passed              BOOLEAN NOT NULL,
    wrong_question_ids  TEXT[] NOT NULL DEFAULT '{}',
    submitted_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_quiz_score_total CHECK (score <= total)
);

-- "My attempts on this course, newest first" and "every attempt on a course".
CREATE INDEX IF NOT EXISTS idx_quiz_attempts_trainee_course
    ON quiz_attempts (trainee_id, course_id, submitted_at DESC);
CREATE INDEX IF NOT EXISTS idx_quiz_attempts_course
    ON quiz_attempts (course_id, submitted_at);

-- ---------------------------------------------------------------------
-- When feedback was given. GP1's class diagram has Feedback.submittedDate,
-- but Table 23 has no date, so the Feedback & Sentiment report (Table 31)
-- could not be filtered by date range. Saving feedback again updates it.
-- Rows from before this migration take the trainee's last activity on that
-- course, the closest known time; otherwise the migration time.
-- ---------------------------------------------------------------------
ALTER TABLE feedback
    ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

UPDATE feedback f
   SET submitted_at = pr.last_accessed
  FROM progress pr
 WHERE pr.trainee_id = f.trainee_id
   AND pr.course_id = f.course_id
   AND pr.last_accessed IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_feedback_submitted ON feedback (submitted_at);

-- ---------------------------------------------------------------------
-- Draft / Published plans (GP1 Fig. 23: "Training Plan Draft" → "Training
-- Plan Published" → "Plan Assigned"). A draft can be edited but not
-- assigned. Existing plans are already in use, so they start as published.
-- ---------------------------------------------------------------------
ALTER TABLE training_plans
    ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'published';

ALTER TABLE training_plans
    ADD CONSTRAINT chk_training_plans_status CHECK (status IN ('draft', 'published'));
