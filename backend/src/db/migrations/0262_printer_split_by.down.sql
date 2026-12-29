ALTER TABLE restaurant_printers DROP CONSTRAINT IF EXISTS restaurant_printers_split_by_check;
ALTER TABLE restaurant_printers DROP COLUMN IF EXISTS split_by;
