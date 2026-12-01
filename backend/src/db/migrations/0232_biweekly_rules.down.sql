UPDATE settings SET payroll = payroll - 'commMinDaysBiweekly' - 'fullAttendanceBonus' WHERE id = 1;
ALTER TABLE payslips DROP COLUMN attendance_bonus;
