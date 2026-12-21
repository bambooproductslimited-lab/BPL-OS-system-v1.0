-- Back to two routines tables: the property routines and their log return
-- to maint_routines and maint_routine_log (as after 0244 and 0252).
DROP TRIGGER maint_place_spelling ON wo_routines;
DROP TRIGGER wo_routines_property_team ON wo_routines;
DROP FUNCTION wo_routines_property_team();
DROP VIEW maint_routine_log;
DROP VIEW maint_routines;

CREATE TABLE maint_routines (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ref              text NOT NULL DEFAULT '',
  name             text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  description      text NOT NULL DEFAULT '',
  location         text NOT NULL DEFAULT '',
  company_id       uuid NULL REFERENCES companies(id) ON DELETE SET NULL,
  category         text NOT NULL DEFAULT 'other' CHECK (category IN ('electrical', 'plumbing', 'hvac', 'facilities', 'it', 'mason', 'other')),
  schedule_note    text NOT NULL DEFAULT '',
  assigned_to_id   uuid NULL REFERENCES employees(id) ON DELETE SET NULL,
  assigned_to_name text NOT NULL DEFAULT '',
  every_days       integer NULL CHECK (every_days IS NULL OR every_days BETWEEN 1 AND 3660),
  last_done_on     date NULL,
  next_on          date NULL,
  notes            text NOT NULL DEFAULT '',
  link             text NOT NULL DEFAULT '',
  archived_at      timestamptz NULL,
  sheet_key        text NULL UNIQUE,
  sheet_synced_at  timestamptz NULL,
  created_by       uuid NULL REFERENCES employees(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  photos           jsonb NOT NULL DEFAULT '[]'::jsonb,
  place_lat        double precision NULL CHECK (place_lat BETWEEN -90 AND 90),
  place_lng        double precision NULL CHECK (place_lng BETWEEN -180 AND 180),
  place_link       text NOT NULL DEFAULT '',
  time_of_day      text NULL CHECK (time_of_day IN ('morning', 'afternoon', 'evening'))
);
CREATE INDEX idx_maint_routines_next ON maint_routines(next_on) WHERE archived_at IS NULL;
CREATE TABLE maint_routine_log (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  routine_id     uuid NOT NULL REFERENCES maint_routines(id) ON DELETE CASCADE,
  done_on        date NOT NULL,
  done_by_id     uuid NULL REFERENCES employees(id) ON DELETE SET NULL,
  note           text NOT NULL DEFAULT '',
  work_order_id  uuid NULL REFERENCES tasks(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  photos         jsonb NOT NULL DEFAULT '[]'::jsonb
);
CREATE INDEX idx_maint_routine_log ON maint_routine_log(routine_id, done_on DESC);

INSERT INTO maint_routines (id, ref, name, description, location, company_id, category, schedule_note, assigned_to_id, assigned_to_name,
  every_days, last_done_on, next_on, notes, link, archived_at, sheet_key, sheet_synced_at, created_by, created_at, updated_at,
  photos, place_lat, place_lng, place_link, time_of_day)
SELECT id, ref, name, description, location, for_company_id, category, schedule_note, assigned_to_id, assigned_to_name,
  every_days, last_done_on, next_on, notes, link, archived_at, NULL, sheet_synced_at, created_by, created_at, updated_at,
  photos, place_lat, place_lng, place_link, time_of_day
FROM wo_routines WHERE board = 'property';
UPDATE maint_routines m SET sheet_key = w.sheet_key FROM wo_routines w WHERE w.id = m.id;
INSERT INTO maint_routine_log (id, routine_id, done_on, done_by_id, note, work_order_id, created_at, photos)
SELECT l.id, l.routine_id, l.done_on, l.done_by_id, l.note, l.task_id, l.created_at, l.photos
FROM wo_routine_log l JOIN wo_routines w ON w.id = l.routine_id WHERE w.board = 'property';

ALTER TABLE tasks DROP CONSTRAINT tasks_maint_routine_id_fkey;
UPDATE tasks SET maint_routine_id = NULL WHERE maint_routine_id IS NOT NULL AND maint_routine_id NOT IN (SELECT id FROM maint_routines);
ALTER TABLE tasks ADD CONSTRAINT tasks_maint_routine_id_fkey
  FOREIGN KEY (maint_routine_id) REFERENCES maint_routines(id) ON DELETE SET NULL;
DELETE FROM wo_routines WHERE board = 'property';
CREATE TRIGGER maint_place_spelling BEFORE INSERT OR UPDATE OF location ON maint_routines
  FOR EACH ROW EXECUTE FUNCTION maint_place_spelling_set();

ALTER TABLE wo_routine_log DROP COLUMN photos;
DROP INDEX idx_wo_routines_assigned_to;
ALTER TABLE wo_routines DROP CONSTRAINT wo_routines_property_check;
ALTER TABLE wo_routines DROP CONSTRAINT wo_routines_board_check;
ALTER TABLE wo_routines ADD CONSTRAINT wo_routines_board_check CHECK (board IN ('bpl', 'marketing'));
ALTER TABLE wo_routines
  DROP COLUMN location, DROP COLUMN category, DROP COLUMN assigned_to_id, DROP COLUMN assigned_to_name, DROP COLUMN link,
  DROP COLUMN sheet_key, DROP COLUMN sheet_synced_at, DROP COLUMN photos, DROP COLUMN place_lat, DROP COLUMN place_lng,
  DROP COLUMN place_link, DROP COLUMN time_of_day;
