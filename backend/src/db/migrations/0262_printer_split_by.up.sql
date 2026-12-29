-- A kitchen printer serving more than one kitchen: one slip per kitchen
-- (station, the default), one per menu category, or all on one slip (none).
ALTER TABLE restaurant_printers ADD COLUMN IF NOT EXISTS split_by text NOT NULL DEFAULT 'station';
ALTER TABLE restaurant_printers DROP CONSTRAINT IF EXISTS restaurant_printers_split_by_check;
ALTER TABLE restaurant_printers ADD CONSTRAINT restaurant_printers_split_by_check CHECK (split_by IN ('station', 'category', 'none'));
