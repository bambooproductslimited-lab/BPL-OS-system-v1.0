ALTER TABLE payslips DROP COLUMN IF EXISTS shift_lines;
ALTER TABLE payslips DROP COLUMN IF EXISTS shift_pay;
DROP TABLE IF EXISTS shift_slots;
DROP TABLE IF EXISTS shift_board_shifts;
DROP TABLE IF EXISTS shift_boards;
