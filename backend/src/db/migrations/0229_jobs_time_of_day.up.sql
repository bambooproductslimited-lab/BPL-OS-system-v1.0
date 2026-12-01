-- Jobs (maintenance work orders) and routines: when in the day — morning,
-- afternoon or evening; none means any time that day. The jobs to do are
-- shown by day, then by these, then by place.
ALTER TABLE maint_work_orders ADD COLUMN time_of_day text NULL CHECK (time_of_day IN ('morning', 'afternoon', 'evening'));
ALTER TABLE maint_routines ADD COLUMN time_of_day text NULL CHECK (time_of_day IN ('morning', 'afternoon', 'evening'));

-- The factory is BPL: a place written as the factory becomes BPL, with
-- BPL's company, so the two never show as two places.
UPDATE maint_work_orders
   SET location = 'BPL', company_id = COALESCE(company_id, (SELECT id FROM companies WHERE code = 'BPL'))
 WHERE location ~* '^\s*(the\s+)?(bpl\s+)?factory(\s*\(?\s*bpl\s*\)?)?\s*$';
UPDATE maint_routines
   SET location = 'BPL', company_id = COALESCE(company_id, (SELECT id FROM companies WHERE code = 'BPL'))
 WHERE location ~* '^\s*(the\s+)?(bpl\s+)?factory(\s*\(?\s*bpl\s*\)?)?\s*$';
