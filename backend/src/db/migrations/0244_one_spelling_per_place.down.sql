DROP TRIGGER IF EXISTS maint_place_spelling ON maint_routines;
DROP TRIGGER IF EXISTS maint_place_spelling ON maint_work_orders;
DROP FUNCTION IF EXISTS maint_place_spelling_set();
DROP FUNCTION IF EXISTS maint_place_spelling(text);
-- The places given one spelling keep it.
