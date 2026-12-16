-- Marketing work orders (Work → Marketing WO): the same form as BPL's
-- (Work → BPL WO), kept apart by board, with their own numbers (MWO-0001)
-- so the workshop's WO numbers, and the import of its sheet, are unchanged.
ALTER TABLE tasks ADD COLUMN board text NOT NULL DEFAULT 'bpl';
ALTER TABLE tasks ADD CONSTRAINT tasks_board_check CHECK (board IN ('bpl', 'marketing'));
ALTER TABLE tasks DROP CONSTRAINT tasks_wo_no_key;
ALTER TABLE tasks ADD CONSTRAINT tasks_wo_no_key UNIQUE (board, wo_no) DEFERRABLE INITIALLY IMMEDIATE;
CREATE SEQUENCE tasks_mk_wo_no_seq;
CREATE INDEX tasks_board_idx ON tasks (board);
