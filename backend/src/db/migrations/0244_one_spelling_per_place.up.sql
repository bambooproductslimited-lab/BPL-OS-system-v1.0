-- Jobs and routines: one place, one spelling. "Bpl" and "BPL", or "Main
-- house" and "Main House", are the same place, so they show as one group,
-- one bar and one filter choice. A place that is one of our companies'
-- codes is written as the code (BPL, BG); any other place as it is written
-- most often. A job or routine saved later with another spelling of a place
-- already used takes that place's spelling.
CREATE FUNCTION maint_place_spelling(p text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT COALESCE(
    (SELECT code FROM companies WHERE lower(code) = lower(btrim(p)) LIMIT 1),
    (SELECT location FROM (SELECT location FROM maint_work_orders UNION ALL SELECT location FROM maint_routines) x
      WHERE lower(btrim(location)) = lower(btrim(p))
      GROUP BY location ORDER BY count(*) DESC, location COLLATE "C" LIMIT 1),
    p)
$$;

UPDATE maint_work_orders SET location = maint_place_spelling(location)
 WHERE location <> '' AND location <> maint_place_spelling(location);
UPDATE maint_routines SET location = maint_place_spelling(location)
 WHERE location <> '' AND location <> maint_place_spelling(location);

CREATE FUNCTION maint_place_spelling_set() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.location <> '' AND (TG_OP = 'INSERT' OR NEW.location IS DISTINCT FROM OLD.location) THEN
    NEW.location := maint_place_spelling(NEW.location);
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER maint_place_spelling BEFORE INSERT OR UPDATE OF location ON maint_work_orders
  FOR EACH ROW EXECUTE FUNCTION maint_place_spelling_set();
CREATE TRIGGER maint_place_spelling BEFORE INSERT OR UPDATE OF location ON maint_routines
  FOR EACH ROW EXECUTE FUNCTION maint_place_spelling_set();
