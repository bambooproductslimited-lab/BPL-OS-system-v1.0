-- A draft pay run counted again from Attendance (payroll.service.js
-- recount). Each payslip keeps when its days were last worked out, so the
-- Payroll screen can say whose attendance changed since; the working days
-- it did not pay (salaried staff), so nobody has to work out which; and
-- whether its days were typed in by hand.
ALTER TABLE payslips
  ADD COLUMN counted_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN unpaid_days jsonb NULL,
  ADD COLUMN days_edited boolean NOT NULL DEFAULT false;

-- The payslips already made were worked out when their run was made.
UPDATE payslips p SET counted_at = pr.created_at FROM pay_runs pr WHERE pr.id = p.pay_run_id;
