-- Marketing's scheduled WOs go back to "For approval" (under_review).
UPDATE tasks SET status = 'under_review' WHERE board = 'marketing' AND status = 'scheduled';
ALTER TABLE tasks DROP CONSTRAINT tasks_status_check;
ALTER TABLE tasks ADD CONSTRAINT tasks_status_check CHECK (CASE WHEN board = 'property'
  THEN status IN ('new', 'scheduled', 'in_progress', 'on_hold', 'completed', 'cancelled')
  ELSE status IN ('discussing', 'not_started', 'in_progress', 'awaiting_material', 'waiting', 'under_review', 'completed', 'cancelled') END);
