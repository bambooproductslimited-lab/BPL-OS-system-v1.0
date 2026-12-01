-- Payroll as the monthly payroll sheet works it out (payroll.service.js):
-- base pay = daily rate x (days in + bonus days + days added - late days);
-- transport, communication and skill allowances on top (transport only for
-- someone in for at least transportMinDays days); IOU (salary advances) and
-- SSNIT off; the month from the 27th to the 26th.

-- Each person's allowances (null: none; communication: the company's
-- amount for everyone on the monthly cycle, settings.payroll.commAllowance).
ALTER TABLE employees
  ADD COLUMN transport_allowance numeric(14,2) NULL,
  ADD COLUMN comm_allowance numeric(14,2) NULL,
  ADD COLUMN skill_allowance numeric(14,2) NULL;

-- A daily rate is often a monthly rate over 30 days (2,200 / 30 =
-- 73.3333): kept to 4 places, so 24 days of it is 1,760.00, not 1,759.92.
ALTER TABLE employees ALTER COLUMN daily_rate TYPE numeric(12,4);
ALTER TABLE payslips ALTER COLUMN daily_rate TYPE numeric(12,4);

-- On each payslip: the days typed in on top of those counted, and the
-- allowances paid.
ALTER TABLE payslips
  ADD COLUMN bonus_days numeric(5,2) NOT NULL DEFAULT 0,
  ADD COLUMN days_added numeric(5,2) NOT NULL DEFAULT 0,
  ADD COLUMN late_days numeric(5,2) NOT NULL DEFAULT 0,
  ADD COLUMN transport_pay numeric(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN comm_pay numeric(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN skill_pay numeric(14,2) NOT NULL DEFAULT 0;

-- The sheet's rules, where not already set: the month runs from the 27th,
-- transport for 10 days in or more, communication 10 a month.
UPDATE settings SET payroll = jsonb_build_object('periodStartDay', 27, 'transportMinDays', 10, 'commAllowance', 10) || payroll WHERE id = 1;
