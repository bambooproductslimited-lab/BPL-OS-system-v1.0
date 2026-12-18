ALTER TABLE restaurant_import_jobs DROP COLUMN IF EXISTS drawers_skipped;
ALTER TABLE restaurant_import_jobs DROP COLUMN IF EXISTS drawers_imported;
DROP TABLE IF EXISTS restaurant_square_drawers;
