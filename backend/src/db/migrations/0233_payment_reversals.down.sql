ALTER TABLE receipts DROP COLUMN IF EXISTS cancel_reason;
ALTER TABLE receipts DROP COLUMN IF EXISTS cancelled_at;
-- The reversed payments count again, as before the reversals.
UPDATE invoices i SET amount_paid = i.amount_paid + r.n FROM (SELECT invoice_id, -sum(amount) AS n FROM payments WHERE source = 'reversal' GROUP BY invoice_id) r WHERE r.invoice_id = i.id;
DELETE FROM payments WHERE source = 'reversal';
ALTER TABLE payments DROP CONSTRAINT payments_source_check;
ALTER TABLE payments ADD CONSTRAINT payments_source_check CHECK (source IN ('manual', 'square', 'refund', 'online'));
DROP INDEX IF EXISTS idx_payments_reverses;
ALTER TABLE payments DROP COLUMN IF EXISTS reverses_payment_id;
ALTER TABLE payments DROP COLUMN IF EXISTS reversal_reason;
ALTER TABLE payments DROP COLUMN IF EXISTS reversed_by;
ALTER TABLE payments DROP COLUMN IF EXISTS reversed_at;
