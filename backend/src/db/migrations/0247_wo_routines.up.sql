-- Routines for BPL's and Marketing's work orders (Work → BPL WO and
-- Marketing WO), as Property Mgmt. WO has (maint_routines, migration 0214):
-- work that comes round every so many days. As its day comes close it
-- becomes a work order by itself (woRoutines.service.js runDue); completing
-- that work order, or marking the routine done by hand, moves its next day on.
CREATE TABLE wo_routines (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  board               text NOT NULL DEFAULT 'bpl' CHECK (board IN ('bpl', 'marketing')),
  ref                 text NOT NULL DEFAULT '',                -- RT-001, each board its own
  name                text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  description         text NOT NULL DEFAULT '',
  for_company_id      uuid NULL REFERENCES companies(id) ON DELETE SET NULL,
  customer_id         uuid NULL REFERENCES customers(id) ON DELETE SET NULL,
  project_manager_id  uuid NULL REFERENCES employees(id) ON DELETE SET NULL,
  assignee_ids        uuid[] NOT NULL DEFAULT '{}',
  priority            text NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high')),
  schedule_note       text NOT NULL DEFAULT '',                -- "Monday morning"
  every_days          integer NULL CHECK (every_days IS NULL OR every_days BETWEEN 1 AND 3660),
  last_done_on        date NULL,
  next_on             date NULL,
  notes               text NOT NULL DEFAULT '',
  archived_at         timestamptz NULL,
  created_by          uuid NULL REFERENCES employees(id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_wo_routines_board ON wo_routines(board, next_on) WHERE archived_at IS NULL;

ALTER TABLE tasks ADD COLUMN routine_id uuid NULL REFERENCES wo_routines(id) ON DELETE SET NULL;
ALTER TABLE tasks ADD COLUMN auto_made boolean NOT NULL DEFAULT false;
CREATE INDEX idx_tasks_routine ON tasks(routine_id) WHERE routine_id IS NOT NULL;

-- Each time a routine was done, by whom, and the work order it was, if any.
CREATE TABLE wo_routine_log (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  routine_id   uuid NOT NULL REFERENCES wo_routines(id) ON DELETE CASCADE,
  done_on      date NOT NULL,
  done_by_id   uuid NULL REFERENCES employees(id) ON DELETE SET NULL,
  task_id      uuid NULL REFERENCES tasks(id) ON DELETE SET NULL,
  note         text NOT NULL DEFAULT '',
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_wo_routine_log ON wo_routine_log(routine_id, done_on DESC);
