-- One table for every work order. Property Mgmt.'s jobs (maint_work_orders,
-- migration 0214 and after) move into the work orders table (tasks) beside
-- BPL's (Factory) and Marketing's, as board 'property', numbered PWO-
-- (their WO-1001 … becomes PWO-1001 …, so a number no longer clashes with a
-- Factory WO-). Each job keeps its id, so links to it still open it.
--
-- The fields only a property job has (place, kind of job, who reported it,
-- photos, costs …) are columns of tasks, empty for the other boards. Where
-- both had the same thing it is one column: the day asked = issued_on, the
-- planned day = due_date, whose place it is = for_company_id. A property job
-- keeps its own statuses (new, scheduled, in progress, on hold, completed,
-- cancelled) and the urgent priority; the other boards keep theirs.
--
-- maint_work_orders stays as a name: a view of the property rows of tasks,
-- with the old column names, that can be read and written as before — so
-- the property screens, My Jobs, the sheet import and the staff app work on
-- the one table unchanged. Its title is the job's description (kept by a
-- trigger), and the one it is given to is also its team (task_assignees),
-- so it shows like any other work order.
--
-- Property routines (maint_routines) stay as they are; their log points at
-- the work orders table now.

-- 1. The property fields on tasks.
ALTER TABLE tasks
  ADD COLUMN ref               text NULL,
  ADD COLUMN requested_by_id   uuid NULL REFERENCES employees(id) ON DELETE SET NULL,
  ADD COLUMN requested_by_name text NOT NULL DEFAULT '',
  ADD COLUMN location          text NOT NULL DEFAULT '',
  ADD COLUMN category          text NULL,
  ADD COLUMN assigned_to_id    uuid NULL REFERENCES employees(id) ON DELETE SET NULL,
  ADD COLUMN assigned_to_name  text NOT NULL DEFAULT '',
  ADD COLUMN completed_on      date NULL,
  ADD COLUMN currency          text NOT NULL DEFAULT 'GHS' CHECK (currency ~ '^[A-Z]{3}$'),
  ADD COLUMN estimated_cost    numeric(12,2) NULL CHECK (estimated_cost IS NULL OR estimated_cost >= 0),
  ADD COLUMN actual_cost       numeric(12,2) NULL CHECK (actual_cost IS NULL OR actual_cost >= 0),
  ADD COLUMN notes             text NOT NULL DEFAULT '',
  ADD COLUMN audited_at        timestamptz NULL,
  ADD COLUMN audited_by        uuid NULL REFERENCES employees(id) ON DELETE SET NULL,
  ADD COLUMN maint_routine_id  uuid NULL REFERENCES maint_routines(id) ON DELETE SET NULL,
  ADD COLUMN sheet_key         text NULL UNIQUE,
  ADD COLUMN sheet_synced_at   timestamptz NULL,
  ADD COLUMN updated_at        timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN photos            jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN place_lat         double precision NULL CHECK (place_lat BETWEEN -90 AND 90),
  ADD COLUMN place_lng         double precision NULL CHECK (place_lng BETWEEN -180 AND 180),
  ADD COLUMN place_link        text NOT NULL DEFAULT '',
  ADD COLUMN time_of_day       text NULL CHECK (time_of_day IN ('morning', 'afternoon', 'evening')),
  ADD COLUMN extra_categories  text[] NOT NULL DEFAULT '{}';

-- 2. Each board its own statuses and priorities; a property job may have no
-- creator on record (an old sheet row), the others always have one.
ALTER TABLE tasks DROP CONSTRAINT tasks_board_check;
ALTER TABLE tasks ADD CONSTRAINT tasks_board_check CHECK (board IN ('bpl', 'marketing', 'property'));
ALTER TABLE tasks DROP CONSTRAINT tasks_status_check;
ALTER TABLE tasks ADD CONSTRAINT tasks_status_check CHECK (CASE WHEN board = 'property'
  THEN status IN ('new', 'scheduled', 'in_progress', 'on_hold', 'completed', 'cancelled')
  ELSE status IN ('discussing', 'not_started', 'in_progress', 'awaiting_material', 'waiting', 'under_review', 'completed', 'cancelled') END);
ALTER TABLE tasks DROP CONSTRAINT tasks_priority_check;
ALTER TABLE tasks ADD CONSTRAINT tasks_priority_check CHECK (CASE WHEN board = 'property'
  THEN priority IN ('low', 'medium', 'high', 'urgent') ELSE priority IN ('low', 'medium', 'high') END);
ALTER TABLE tasks ALTER COLUMN created_by DROP NOT NULL;
ALTER TABLE tasks ADD CONSTRAINT tasks_created_by_check CHECK (board = 'property' OR created_by IS NOT NULL);
ALTER TABLE tasks ADD CONSTRAINT tasks_property_check CHECK (board <> 'property' OR (
  category IN ('electrical', 'plumbing', 'hvac', 'facilities', 'it', 'mason', 'other')
  AND length(description) BETWEEN 1 AND 2000
  AND ref IS NOT NULL
  AND (status <> 'completed' OR completed_on IS NOT NULL)));
CREATE SEQUENCE tasks_pwo_no_seq;
CREATE INDEX idx_tasks_assigned_to ON tasks(assigned_to_id) WHERE assigned_to_id IS NOT NULL;
CREATE INDEX idx_tasks_requested_by ON tasks(requested_by_id) WHERE requested_by_id IS NOT NULL;
CREATE INDEX idx_tasks_maint_routine ON tasks(maint_routine_id) WHERE maint_routine_id IS NOT NULL;

-- 3. The jobs move across, ids and all.
INSERT INTO tasks (id, board, wo_no, ref, title, description, priority, status, created_by, created_at, updated_at,
  issued_on, due_date, for_company_id, requested_by_id, requested_by_name, location, category, assigned_to_id, assigned_to_name,
  completed_on, completed_at, currency, estimated_cost, actual_cost, notes, audited_at, audited_by, maint_routine_id,
  sheet_key, sheet_synced_at, done_photos, auto_made, photos, place_lat, place_lng, place_link, time_of_day, extra_categories)
SELECT w.id, 'property', row_number() OVER (ORDER BY w.created_at, w.ref, w.id),
  regexp_replace(w.ref, '^WO-', 'PWO-'), left(w.description, 200), w.description, w.priority, w.status, w.created_by, w.created_at, w.updated_at,
  w.requested_on, w.scheduled_on, w.company_id, w.requested_by_id, w.requested_by_name, w.location, w.category, w.assigned_to_id, w.assigned_to_name,
  w.completed_on, CASE WHEN w.status = 'completed' THEN w.completed_on::timestamptz END, w.currency, w.estimated_cost, w.actual_cost, w.notes, w.audited_at, w.audited_by, w.routine_id,
  w.sheet_key, w.sheet_synced_at, w.done_photos, w.auto_made, w.photos, w.place_lat, w.place_lng, w.place_link, w.time_of_day, w.extra_categories
FROM maint_work_orders w;
SELECT setval('tasks_pwo_no_seq', greatest((SELECT count(*) FROM maint_work_orders), 1), (SELECT count(*) > 0 FROM maint_work_orders));
INSERT INTO task_assignees (task_id, employee_id)
SELECT id, assigned_to_id FROM tasks WHERE board = 'property' AND assigned_to_id IS NOT NULL ON CONFLICT DO NOTHING;

-- Nothing is lost: the same jobs, the same photos, the same people.
DO $$
DECLARE a bigint; b bigint;
BEGIN
  SELECT count(*) INTO a FROM maint_work_orders;
  SELECT count(*) INTO b FROM tasks t JOIN maint_work_orders w ON w.id = t.id
   WHERE t.board = 'property' AND t.description = w.description AND t.status = w.status
     AND t.photos = w.photos AND t.done_photos = w.done_photos
     AND t.assigned_to_id IS NOT DISTINCT FROM w.assigned_to_id AND t.location = w.location
     AND t.issued_on = w.requested_on AND t.due_date IS NOT DISTINCT FROM w.scheduled_on;
  IF a <> b THEN RAISE EXCEPTION 'Property jobs did not all move across (% of %)', b, a; END IF;
END $$;

-- 4. The routines' log points at the one table.
ALTER TABLE maint_routine_log DROP CONSTRAINT maint_routine_log_work_order_id_fkey;
ALTER TABLE maint_routine_log ADD CONSTRAINT maint_routine_log_work_order_id_fkey
  FOREIGN KEY (work_order_id) REFERENCES tasks(id) ON DELETE SET NULL;

-- 5. The old table goes; its name is now a view of the property rows.
DROP TABLE maint_work_orders;
CREATE VIEW maint_work_orders AS
SELECT id, ref, issued_on AS requested_on, requested_by_id, requested_by_name, location, for_company_id AS company_id,
  category, description, priority, status, assigned_to_id, assigned_to_name, due_date AS scheduled_on, completed_on,
  currency, estimated_cost, actual_cost, notes, audited_at, audited_by, maint_routine_id AS routine_id, sheet_key,
  sheet_synced_at, created_by, created_at, updated_at, done_photos, auto_made, photos, place_lat, place_lng, place_link,
  time_of_day, extra_categories, board, wo_no
FROM tasks WHERE board = 'property'
WITH LOCAL CHECK OPTION;
ALTER VIEW maint_work_orders ALTER COLUMN board SET DEFAULT 'property';
ALTER VIEW maint_work_orders ALTER COLUMN wo_no SET DEFAULT nextval('tasks_pwo_no_seq');
ALTER VIEW maint_work_orders ALTER COLUMN status SET DEFAULT 'new';
ALTER VIEW maint_work_orders ALTER COLUMN requested_on SET DEFAULT current_date;
ALTER VIEW maint_work_orders ALTER COLUMN category SET DEFAULT 'other';
ALTER VIEW maint_work_orders ALTER COLUMN ref SET DEFAULT '';

-- 6. A property job's title is its description, it counts as completed when
-- its completed day is set, and its place keeps one spelling (0244).
CREATE FUNCTION tasks_property_set() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.board = 'property' THEN
    NEW.title := left(NEW.description, 200);
    NEW.completed_at := CASE WHEN NEW.status = 'completed' THEN coalesce(NEW.completed_on, current_date)::timestamptz END;
    NEW.cancelled_at := CASE WHEN NEW.status = 'cancelled' THEN coalesce(NEW.cancelled_at, now()) END;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tasks_property_set BEFORE INSERT OR UPDATE ON tasks
  FOR EACH ROW WHEN (NEW.board = 'property') EXECUTE FUNCTION tasks_property_set();
CREATE TRIGGER maint_place_spelling BEFORE INSERT OR UPDATE OF location ON tasks
  FOR EACH ROW WHEN (NEW.board = 'property') EXECUTE FUNCTION maint_place_spelling_set();

-- The one a property job is given to is its team.
CREATE FUNCTION tasks_property_team() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.assigned_to_id IS NOT DISTINCT FROM OLD.assigned_to_id THEN RETURN NULL; END IF;
  DELETE FROM task_assignees WHERE task_id = NEW.id AND employee_id IS DISTINCT FROM NEW.assigned_to_id;
  IF NEW.assigned_to_id IS NOT NULL THEN
    INSERT INTO task_assignees (task_id, employee_id) VALUES (NEW.id, NEW.assigned_to_id) ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER tasks_property_team AFTER INSERT OR UPDATE OF assigned_to_id ON tasks
  FOR EACH ROW WHEN (NEW.board = 'property') EXECUTE FUNCTION tasks_property_team();
