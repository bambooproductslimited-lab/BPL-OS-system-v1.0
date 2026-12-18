DROP TABLE IF EXISTS wo_routine_log;
DROP INDEX IF EXISTS idx_tasks_routine;
ALTER TABLE tasks DROP COLUMN IF EXISTS auto_made;
ALTER TABLE tasks DROP COLUMN IF EXISTS routine_id;
DROP TABLE IF EXISTS wo_routines;
