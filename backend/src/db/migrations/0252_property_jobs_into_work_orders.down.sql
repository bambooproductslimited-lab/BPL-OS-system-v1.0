-- Puts Property Mgmt.'s jobs back in their own table (maint_work_orders),
-- as before 0252, ids and all, with their old WO- numbers.
DROP TRIGGER tasks_property_team ON tasks;
DROP FUNCTION tasks_property_team();
DROP TRIGGER tasks_property_set ON tasks;
DROP FUNCTION tasks_property_set();
DROP TRIGGER maint_place_spelling ON tasks;
DROP VIEW maint_work_orders;

CREATE TABLE maint_work_orders (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ref                text NOT NULL DEFAULT '',
  requested_on       date NOT NULL DEFAULT current_date,
  requested_by_id    uuid NULL REFERENCES employees(id) ON DELETE SET NULL,
  requested_by_name  text NOT NULL DEFAULT '',
  location           text NOT NULL DEFAULT '',
  company_id         uuid NULL REFERENCES companies(id) ON DELETE SET NULL,
  category           text NOT NULL DEFAULT 'other'
                     CHECK (category IN ('electrical', 'plumbing', 'hvac', 'facilities', 'it', 'mason', 'other')),
  description        text NOT NULL CHECK (length(description) BETWEEN 1 AND 2000),
  priority           text NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high', 'urgent')),
  status             text NOT NULL DEFAULT 'new'
                     CHECK (status IN ('new', 'scheduled', 'in_progress', 'on_hold', 'completed', 'cancelled')),
  assigned_to_id     uuid NULL REFERENCES employees(id) ON DELETE SET NULL,
  assigned_to_name   text NOT NULL DEFAULT '',
  scheduled_on       date NULL,
  completed_on       date NULL,
  currency           text NOT NULL DEFAULT 'GHS' CHECK (currency ~ '^[A-Z]{3}$'),
  estimated_cost     numeric(12,2) NULL CHECK (estimated_cost IS NULL OR estimated_cost >= 0),
  actual_cost        numeric(12,2) NULL CHECK (actual_cost IS NULL OR actual_cost >= 0),
  notes              text NOT NULL DEFAULT '',
  audited_at         timestamptz NULL,
  audited_by         uuid NULL REFERENCES employees(id) ON DELETE SET NULL,
  routine_id         uuid NULL REFERENCES maint_routines(id) ON DELETE SET NULL,
  sheet_key          text NULL UNIQUE,
  sheet_synced_at    timestamptz NULL,
  created_by         uuid NULL REFERENCES employees(id) ON DELETE SET NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  done_photos        jsonb NOT NULL DEFAULT '[]'::jsonb,
  auto_made          boolean NOT NULL DEFAULT false,
  photos             jsonb NOT NULL DEFAULT '[]'::jsonb,
  place_lat          double precision NULL CHECK (place_lat BETWEEN -90 AND 90),
  place_lng          double precision NULL CHECK (place_lng BETWEEN -180 AND 180),
  place_link         text NOT NULL DEFAULT '',
  time_of_day        text NULL CHECK (time_of_day IN ('morning', 'afternoon', 'evening')),
  extra_categories   text[] NOT NULL DEFAULT '{}',
  CHECK (status <> 'completed' OR completed_on IS NOT NULL)
);
CREATE INDEX idx_maint_wo_status ON maint_work_orders(status);
CREATE INDEX idx_maint_wo_requested ON maint_work_orders(requested_on DESC);
CREATE INDEX idx_maint_wo_assigned ON maint_work_orders(assigned_to_id);
CREATE INDEX idx_maint_wo_requester ON maint_work_orders(requested_by_id);
CREATE INDEX idx_maint_wo_routine ON maint_work_orders(routine_id);

INSERT INTO maint_work_orders (id, ref, requested_on, requested_by_id, requested_by_name, location, company_id, category, description,
  priority, status, assigned_to_id, assigned_to_name, scheduled_on, completed_on, currency, estimated_cost, actual_cost, notes,
  audited_at, audited_by, routine_id, sheet_key, sheet_synced_at, created_by, created_at, updated_at, done_photos, auto_made, photos,
  place_lat, place_lng, place_link, time_of_day, extra_categories)
SELECT id, regexp_replace(coalesce(ref, ''), '^PWO-', 'WO-'), coalesce(issued_on, created_at::date), requested_by_id, requested_by_name, location, for_company_id, category, description,
  priority, status, assigned_to_id, assigned_to_name, due_date, completed_on, currency, estimated_cost, actual_cost, notes,
  audited_at, audited_by, maint_routine_id, sheet_key, sheet_synced_at, created_by, created_at, updated_at, done_photos, auto_made, photos,
  place_lat, place_lng, place_link, time_of_day, extra_categories
FROM tasks WHERE board = 'property';

CREATE TRIGGER maint_place_spelling BEFORE INSERT OR UPDATE OF location ON maint_work_orders
  FOR EACH ROW EXECUTE FUNCTION maint_place_spelling_set();

ALTER TABLE maint_routine_log DROP CONSTRAINT maint_routine_log_work_order_id_fkey;
UPDATE maint_routine_log SET work_order_id = NULL WHERE work_order_id IS NOT NULL AND work_order_id NOT IN (SELECT id FROM maint_work_orders);
ALTER TABLE maint_routine_log ADD CONSTRAINT maint_routine_log_work_order_id_fkey
  FOREIGN KEY (work_order_id) REFERENCES maint_work_orders(id) ON DELETE SET NULL;

DELETE FROM tasks WHERE board = 'property';
DROP SEQUENCE tasks_pwo_no_seq;
DROP INDEX idx_tasks_assigned_to;
DROP INDEX idx_tasks_requested_by;
DROP INDEX idx_tasks_maint_routine;
ALTER TABLE tasks DROP CONSTRAINT tasks_property_check;
ALTER TABLE tasks DROP CONSTRAINT tasks_created_by_check;
ALTER TABLE tasks ALTER COLUMN created_by SET NOT NULL;
ALTER TABLE tasks DROP CONSTRAINT tasks_priority_check;
ALTER TABLE tasks ADD CONSTRAINT tasks_priority_check CHECK (priority IN ('low', 'medium', 'high'));
ALTER TABLE tasks DROP CONSTRAINT tasks_status_check;
ALTER TABLE tasks ADD CONSTRAINT tasks_status_check CHECK (status IN ('discussing', 'not_started', 'in_progress', 'awaiting_material', 'waiting', 'under_review', 'completed', 'cancelled'));
ALTER TABLE tasks DROP CONSTRAINT tasks_board_check;
ALTER TABLE tasks ADD CONSTRAINT tasks_board_check CHECK (board IN ('bpl', 'marketing'));
ALTER TABLE tasks
  DROP COLUMN ref, DROP COLUMN requested_by_id, DROP COLUMN requested_by_name, DROP COLUMN location, DROP COLUMN category,
  DROP COLUMN assigned_to_id, DROP COLUMN assigned_to_name, DROP COLUMN completed_on, DROP COLUMN currency,
  DROP COLUMN estimated_cost, DROP COLUMN actual_cost, DROP COLUMN notes, DROP COLUMN audited_at, DROP COLUMN audited_by,
  DROP COLUMN maint_routine_id, DROP COLUMN sheet_key, DROP COLUMN sheet_synced_at, DROP COLUMN updated_at, DROP COLUMN photos,
  DROP COLUMN place_lat, DROP COLUMN place_lng, DROP COLUMN place_link, DROP COLUMN time_of_day, DROP COLUMN extra_categories;
