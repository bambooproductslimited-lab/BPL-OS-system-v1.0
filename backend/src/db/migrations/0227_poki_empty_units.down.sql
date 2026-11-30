DROP TABLE IF EXISTS poki_empty_unit_charges;
ALTER TABLE invoices DROP COLUMN IF EXISTS poki_master_bill_id;
ALTER TABLE invoices DROP COLUMN IF EXISTS poki_unit_id;
ALTER TABLE companies DROP COLUMN IF EXISTS own_customer_id;
