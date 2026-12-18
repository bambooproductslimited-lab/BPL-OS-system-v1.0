-- A Square sale as Square has it now (restaurantSquareImport.service.js):
-- its state (OPEN: not paid yet; COMPLETED: paid; CANCELED: called off,
-- saved as voided), when it was paid (Square's closed_at, what Square's
-- reports date a sale by) and when Square last changed it, so an import
-- picks up every sale changed since the last one — paid, added to or
-- called off — not only new ones. Empty on sales saved before; the next
-- import fetches all of them again to fill it in.
ALTER TABLE restaurant_orders
  ADD COLUMN square_state text NULL,
  ADD COLUMN paid_at timestamptz NULL,
  ADD COLUMN square_updated_at timestamptz NULL;
CREATE INDEX restaurant_orders_company_paid_idx ON restaurant_orders (company_id, paid_at) WHERE paid_at IS NOT NULL;
