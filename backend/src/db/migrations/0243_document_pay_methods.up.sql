-- Which ways of paying a document shows (Billing settings → How clients
-- pay): { "bank": true|false, "momo": true|false }, chosen on each
-- invoice, quotation and estimate. NULL: as before — an invoice shows every
-- way set up, a quotation or an estimate none.
ALTER TABLE invoices ADD COLUMN pay_methods jsonb NULL;
ALTER TABLE quotations ADD COLUMN pay_methods jsonb NULL;
ALTER TABLE estimates ADD COLUMN pay_methods jsonb NULL;
