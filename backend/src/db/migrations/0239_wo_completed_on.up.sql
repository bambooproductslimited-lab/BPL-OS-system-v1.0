-- A work order's completed date, given by hand: the day the work was
-- really finished, so it counts in that week and not the week it was
-- marked done. A date other than the day it is marked needs a reason,
-- kept here (and as a comment on the WO) with who gave it and when.
ALTER TABLE tasks
  ADD COLUMN completed_on_reason text,
  ADD COLUMN completed_on_set_by uuid REFERENCES employees(id) ON DELETE SET NULL,
  ADD COLUMN completed_on_set_at timestamptz;
