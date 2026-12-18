DROP INDEX IF EXISTS restaurant_orders_company_paid_idx;
ALTER TABLE restaurant_orders DROP COLUMN IF EXISTS square_state, DROP COLUMN IF EXISTS paid_at, DROP COLUMN IF EXISTS square_updated_at;
