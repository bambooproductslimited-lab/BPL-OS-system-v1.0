-- A waiter typed on the till (nobody to pick, or not on the system): the name as typed.
ALTER TABLE restaurant_orders ADD COLUMN IF NOT EXISTS waiter_text text NOT NULL DEFAULT '';
ALTER TABLE restaurant_open_tabs ADD COLUMN IF NOT EXISTS waiter_text text NOT NULL DEFAULT '';
