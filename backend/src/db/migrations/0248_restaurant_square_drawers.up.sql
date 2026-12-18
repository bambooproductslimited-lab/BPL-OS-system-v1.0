-- Square's own cash drawer reports (its "cash drawer shifts"), pulled in by
-- the Square import (restaurantSquareImport.service.js) and listed with the
-- till's drawers. Kept apart from restaurant_drawer_sessions: the till works
-- a drawer's figures out from its own sales, while these are Square's
-- figures as Square counted them, kept as they were.
CREATE TABLE restaurant_square_drawers (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  external_id   text NOT NULL,
  location_id   text NOT NULL DEFAULT '',
  state         text NOT NULL DEFAULT 'CLOSED',
  opened_at     timestamptz NOT NULL,
  ended_at      timestamptz NULL,
  closed_at     timestamptz NULL,
  opened_by     text NOT NULL DEFAULT '',
  ended_by      text NOT NULL DEFAULT '',
  closed_by     text NOT NULL DEFAULT '',
  device_name   text NOT NULL DEFAULT '',
  description   text NOT NULL DEFAULT '',
  starting_cash numeric NOT NULL DEFAULT 0,
  cash_sales    numeric NOT NULL DEFAULT 0,
  cash_refunds  numeric NOT NULL DEFAULT 0,
  paid_in       numeric NOT NULL DEFAULT 0,
  paid_out      numeric NOT NULL DEFAULT 0,
  expected      numeric NOT NULL DEFAULT 0,
  actual        numeric NULL,
  events        jsonb NOT NULL DEFAULT '[]',
  imported_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, external_id)
);
CREATE INDEX idx_restaurant_square_drawers_company ON restaurant_square_drawers (company_id, opened_at DESC);

ALTER TABLE restaurant_import_jobs ADD COLUMN drawers_imported integer NOT NULL DEFAULT 0;
ALTER TABLE restaurant_import_jobs ADD COLUMN drawers_skipped integer NOT NULL DEFAULT 0;
