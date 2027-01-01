-- Specific reject reasons for the review queue
-- ====================================================================
-- Jan 2027 (MMSS filter review, docs/mmss/ROADMAP.md B3): admins picked
-- "irrelevant" for nearly every decline, so the filter couldn't learn what
-- was wrong. Three specific reasons join the list; 'irrelevant' stays valid
-- so past decisions and the Recheck mapping keep working.
--
-- Apply BEFORE merging the app change, or a reject with a new reason fails
-- the constraint. Idempotent. To undo, re-run the constraint from 0055
-- (only safe while no row uses the new values).

ALTER TABLE staged_jobs DROP CONSTRAINT IF EXISTS staged_jobs_reject_reason_check;
ALTER TABLE staged_jobs ADD CONSTRAINT staged_jobs_reject_reason_check CHECK (
  reject_reason IS NULL OR
  reject_reason IN (
    'irrelevant', 'duplicate', 'expired', 'employer_blocked', 'bad_link', 'other',
    'too_senior', 'experience_required',
    'wrong_duties', 'sales_heavy', 'wrong_hours_or_city'
  )
);
