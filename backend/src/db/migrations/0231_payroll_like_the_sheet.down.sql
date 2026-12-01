UPDATE settings SET payroll = payroll - 'periodStartDay' - 'transportMinDays' - 'commAllowance' WHERE id = 1;
ALTER TABLE payslips DROP COLUMN skill_pay, DROP COLUMN comm_pay, DROP COLUMN transport_pay, DROP COLUMN late_days, DROP COLUMN days_added, DROP COLUMN bonus_days;
ALTER TABLE payslips ALTER COLUMN daily_rate TYPE numeric(10,2);
ALTER TABLE employees ALTER COLUMN daily_rate TYPE numeric(10,2);
ALTER TABLE employees DROP COLUMN skill_allowance, DROP COLUMN comm_allowance, DROP COLUMN transport_allowance;
