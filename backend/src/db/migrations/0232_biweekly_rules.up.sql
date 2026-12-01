-- The payroll sheet's rules for staff paid every two weeks (payroll.service
-- sheetRules): a bonus day for coming every day of the two weeks, kept on
-- the payslip apart from the bonus days typed in; and the communication
-- allowance only from 8 days in.
ALTER TABLE payslips ADD COLUMN attendance_bonus numeric(5,2) NOT NULL DEFAULT 0;

UPDATE settings SET payroll = jsonb_build_object('commMinDaysBiweekly', 8, 'fullAttendanceBonus', 1) || payroll WHERE id = 1;
