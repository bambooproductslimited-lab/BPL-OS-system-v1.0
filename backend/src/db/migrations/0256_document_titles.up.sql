-- A title typed in when making an estimate or an invoice, as quotations
-- already have one: it heads the printed page and the customer's copy.
ALTER TABLE estimates ADD COLUMN IF NOT EXISTS title text CHECK (title IS NULL OR length(title) <= 120);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS title text CHECK (title IS NULL OR length(title) <= 120);
