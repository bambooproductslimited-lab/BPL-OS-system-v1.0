ALTER TABLE tasks
  DROP COLUMN IF EXISTS completed_on_reason,
  DROP COLUMN IF EXISTS completed_on_set_by,
  DROP COLUMN IF EXISTS completed_on_set_at;
