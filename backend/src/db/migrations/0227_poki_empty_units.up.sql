-- Poki: billing empty units, and bills deleted when raised by mistake
-- (pokiBilling.service.js, pokiInvoices.service.js).
--
-- A unit with nobody in it is billed to Poki itself — its meter readings,
-- its share of a shared building bill, its service charge (CAM) — so the
-- cost is recorded as one Poki carries. companies.own_customer_id is the
-- customer record those bills go to (made the first time, named after the
-- company); invoices.poki_unit_id names the unit such a bill is for, as
-- poki_booking_id does for a tenant's.
ALTER TABLE companies ADD COLUMN own_customer_id uuid NULL REFERENCES customers(id) ON DELETE SET NULL;
ALTER TABLE invoices ADD COLUMN poki_unit_id uuid NULL REFERENCES poki_units(id) ON DELETE SET NULL;
CREATE INDEX idx_invoices_poki_unit ON invoices (poki_unit_id) WHERE poki_unit_id IS NOT NULL;

-- The shared (master) bill a utility invoice was split from, so taking one
-- unit's invoice back (void or delete) lets that unit be charged again
-- without charging the others twice.
ALTER TABLE invoices ADD COLUMN poki_master_bill_id uuid NULL REFERENCES poki_master_bills(id) ON DELETE SET NULL;
CREATE INDEX idx_invoices_poki_master_bill ON invoices (poki_master_bill_id) WHERE poki_master_bill_id IS NOT NULL;

-- An empty unit's service charge (CAM) for a period, billed once: the
-- period is freed again when its invoice is voided or deleted.
CREATE TABLE poki_empty_unit_charges (
  unit_id       uuid NOT NULL REFERENCES poki_units(id) ON DELETE CASCADE,
  kind          text NOT NULL DEFAULT 'cam' CHECK (kind IN ('cam')),
  period_start  date NOT NULL,
  period_end    date NOT NULL,
  amount        numeric(14,2) NOT NULL,
  invoice_id    uuid NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (unit_id, kind, period_end)
);
CREATE INDEX idx_poki_empty_unit_charges_invoice ON poki_empty_unit_charges (invoice_id);
