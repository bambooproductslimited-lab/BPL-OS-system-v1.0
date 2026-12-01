-- The places changed to BPL stay BPL.
ALTER TABLE maint_routines DROP COLUMN IF EXISTS time_of_day;
ALTER TABLE maint_work_orders DROP COLUMN IF EXISTS time_of_day;
