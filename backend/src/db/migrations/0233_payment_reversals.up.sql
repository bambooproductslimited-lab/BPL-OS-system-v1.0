-- Reversing a payment recorded by mistake (payments.service reverse): rent
-- marked paid that never came in, an amount typed twice, a payment put on
-- the wrong tenant's invoice. The payment is not deleted — it stays on
-- record, marked reversed with who did it, when and why — and a reversal
-- line (a negative payment, as a refund is) cancels it out on the day it
-- was recorded, so every total that adds up payments comes out right
-- without knowing about reversals. Its receipt is kept and marked
-- cancelled. The invoice owes the amount again (invoices_follow_money,
-- migration 0119).
ALTER TABLE payments ADD COLUMN reversed_at timestamptz NULL;
ALTER TABLE payments ADD COLUMN reversed_by uuid NULL REFERENCES employees(id) ON DELETE SET NULL;
ALTER TABLE payments ADD COLUMN reversal_reason text NULL;
ALTER TABLE payments ADD COLUMN reverses_payment_id uuid NULL REFERENCES payments(id) ON DELETE CASCADE;
CREATE UNIQUE INDEX idx_payments_reverses ON payments(reverses_payment_id) WHERE reverses_payment_id IS NOT NULL;
ALTER TABLE payments DROP CONSTRAINT payments_source_check;
ALTER TABLE payments ADD CONSTRAINT payments_source_check CHECK (source IN ('manual', 'square', 'refund', 'online', 'reversal'));

ALTER TABLE receipts ADD COLUMN cancelled_at timestamptz NULL;
ALTER TABLE receipts ADD COLUMN cancel_reason text NULL;
