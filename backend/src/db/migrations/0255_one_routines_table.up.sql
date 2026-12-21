-- One table for every routine. Property Mgmt.'s routines (maint_routines,
-- migration 0214 and after) move into the routines table of Factory and
-- Marketing (wo_routines, 0247) as board 'property', the same way its jobs
-- moved into the work orders table (0252). Each keeps its id and RT number,
-- so its jobs and links still find it. Their log (maint_routine_log) moves
-- into wo_routine_log the same way; its work_order_id is task_id there.
--
-- The fields only a property routine has (place, kind of job, the one it is
-- given to, the link, photos, time of day, the sheet row) are columns of
-- wo_routines, empty for the other boards; whose place it is is
-- for_company_id. The one it is given to is also its team (assignee_ids).
--
-- maint_routines and maint_routine_log stay as names: views of the property
-- rows, with the old column names, that can be read and written as before,
-- so the property screens, My Jobs, the sheet import and the staff app work
-- on the one table unchanged. A property job still points at its routine by
-- tasks.maint_routine_id; Factory and Marketing WOs by tasks.routine_id.

-- 1. The property fields on wo_routines.
ALTER TABLE wo_routines
  ADD COLUMN location          text NOT NULL DEFAULT '',
  ADD COLUMN category          text NULL,
  ADD COLUMN assigned_to_id    uuid NULL REFERENCES employees(id) ON DELETE SET NULL,
  ADD COLUMN assigned_to_name  text NOT NULL DEFAULT '',
  ADD COLUMN link              text NOT NULL DEFAULT '',
  ADD COLUMN sheet_key         text NULL UNIQUE,
  ADD COLUMN sheet_synced_at   timestamptz NULL,
  ADD COLUMN photos            jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN place_lat         double precision NULL CHECK (place_lat BETWEEN -90 AND 90),
  ADD COLUMN place_lng         double precision NULL CHECK (place_lng BETWEEN -180 AND 180),
  ADD COLUMN place_link        text NOT NULL DEFAULT '',
  ADD COLUMN time_of_day       text NULL CHECK (time_of_day IN ('morning', 'afternoon', 'evening'));
ALTER TABLE wo_routines DROP CONSTRAINT wo_routines_board_check;
ALTER TABLE wo_routines ADD CONSTRAINT wo_routines_board_check CHECK (board IN ('bpl', 'marketing', 'property'));
ALTER TABLE wo_routines ADD CONSTRAINT wo_routines_property_check CHECK (board <> 'property' OR (
  category IN ('electrical', 'plumbing', 'hvac', 'facilities', 'it', 'mason', 'other') AND length(name) <= 120));
CREATE INDEX idx_wo_routines_assigned_to ON wo_routines(assigned_to_id) WHERE assigned_to_id IS NOT NULL;
ALTER TABLE wo_routine_log ADD COLUMN photos jsonb NOT NULL DEFAULT '[]'::jsonb;

-- 2. The routines and their log move across, ids and all.
INSERT INTO wo_routines (id, board, ref, name, description, for_company_id, assignee_ids, schedule_note, every_days,
  last_done_on, next_on, notes, archived_at, created_by, created_at, updated_at,
  location, category, assigned_to_id, assigned_to_name, link, sheet_key, sheet_synced_at, photos, place_lat, place_lng, place_link, time_of_day)
SELECT m.id, 'property', m.ref, m.name, m.description, m.company_id,
  CASE WHEN m.assigned_to_id IS NULL THEN '{}'::uuid[] ELSE ARRAY[m.assigned_to_id] END, m.schedule_note, m.every_days,
  m.last_done_on, m.next_on, m.notes, m.archived_at, m.created_by, m.created_at, m.updated_at,
  m.location, m.category, m.assigned_to_id, m.assigned_to_name, m.link, m.sheet_key, m.sheet_synced_at, m.photos, m.place_lat, m.place_lng, m.place_link, m.time_of_day
FROM maint_routines m;
INSERT INTO wo_routine_log (id, routine_id, done_on, done_by_id, task_id, note, created_at, photos)
SELECT id, routine_id, done_on, done_by_id, work_order_id, note, created_at, photos FROM maint_routine_log;

-- Nothing is lost: the same routines, the same log, the same photos.
DO $$
DECLARE a bigint; b bigint; c bigint; d bigint;
BEGIN
  SELECT count(*) INTO a FROM maint_routines;
  SELECT count(*) INTO b FROM wo_routines w JOIN maint_routines m ON m.id = w.id
   WHERE w.board = 'property' AND w.name = m.name AND w.ref = m.ref AND w.location = m.location AND w.photos = m.photos
     AND w.next_on IS NOT DISTINCT FROM m.next_on AND w.every_days IS NOT DISTINCT FROM m.every_days
     AND w.assigned_to_id IS NOT DISTINCT FROM m.assigned_to_id AND w.archived_at IS NOT DISTINCT FROM m.archived_at;
  IF a <> b THEN RAISE EXCEPTION 'Property routines did not all move across (% of %)', b, a; END IF;
  SELECT count(*) INTO c FROM maint_routine_log;
  SELECT count(*) INTO d FROM wo_routine_log w JOIN maint_routine_log m ON m.id = w.id
   WHERE w.routine_id = m.routine_id AND w.done_on = m.done_on AND w.photos = m.photos AND w.task_id IS NOT DISTINCT FROM m.work_order_id;
  IF c <> d THEN RAISE EXCEPTION 'Property routine log did not all move across (% of %)', d, c; END IF;
END $$;

-- 3. A property job points at its routine in the one table.
ALTER TABLE tasks DROP CONSTRAINT tasks_maint_routine_id_fkey;
ALTER TABLE tasks ADD CONSTRAINT tasks_maint_routine_id_fkey
  FOREIGN KEY (maint_routine_id) REFERENCES wo_routines(id) ON DELETE SET NULL;

-- 4. The old tables go; their names are now views of the property rows.
DROP TABLE maint_routine_log;
DROP TABLE maint_routines;
CREATE VIEW maint_routines AS
SELECT id, ref, name, description, location, for_company_id AS company_id, category, schedule_note, assigned_to_id,
  assigned_to_name, every_days, last_done_on, next_on, notes, link, archived_at, sheet_key, sheet_synced_at, created_by,
  created_at, updated_at, photos, place_lat, place_lng, place_link, time_of_day, board
FROM wo_routines WHERE board = 'property'
WITH LOCAL CHECK OPTION;
ALTER VIEW maint_routines ALTER COLUMN board SET DEFAULT 'property';
ALTER VIEW maint_routines ALTER COLUMN category SET DEFAULT 'other';
ALTER VIEW maint_routines ALTER COLUMN id SET DEFAULT gen_random_uuid();
CREATE VIEW maint_routine_log AS
SELECT id, routine_id, done_on, done_by_id, note, task_id AS work_order_id, created_at, photos
FROM wo_routine_log WHERE routine_id IN (SELECT id FROM wo_routines WHERE board = 'property')
WITH LOCAL CHECK OPTION;
ALTER VIEW maint_routine_log ALTER COLUMN id SET DEFAULT gen_random_uuid();

-- 5. A property routine's team is the one it is given to, and its place
-- keeps one spelling (0244).
CREATE FUNCTION wo_routines_property_team() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.assignee_ids := CASE WHEN NEW.assigned_to_id IS NULL THEN '{}'::uuid[] ELSE ARRAY[NEW.assigned_to_id] END;
  RETURN NEW;
END $$;
CREATE TRIGGER wo_routines_property_team BEFORE INSERT OR UPDATE ON wo_routines
  FOR EACH ROW WHEN (NEW.board = 'property') EXECUTE FUNCTION wo_routines_property_team();
CREATE TRIGGER maint_place_spelling BEFORE INSERT OR UPDATE OF location ON wo_routines
  FOR EACH ROW WHEN (NEW.board = 'property') EXECUTE FUNCTION maint_place_spelling_set();
