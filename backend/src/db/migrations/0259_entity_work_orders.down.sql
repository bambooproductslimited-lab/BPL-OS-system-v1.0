-- Back to three boards. Refused while Bamboo Garden or Star Bar has a WO or
-- a routine, so nothing is lost: move or delete those first.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM tasks WHERE board IN ('garden', 'starbar'))
     OR EXISTS (SELECT 1 FROM wo_routines WHERE board IN ('garden', 'starbar')) THEN
    RAISE EXCEPTION 'Bamboo Garden or Star Bar still has work orders or routines; move or delete them before rolling back 0259.';
  END IF;
END $$;
ALTER TABLE tasks DROP COLUMN cancel_reason;
DROP INDEX tasks_client_key_idx;
ALTER TABLE tasks DROP COLUMN client_key;
DROP SEQUENCE tasks_sb_wo_no_seq;
DROP SEQUENCE tasks_bg_wo_no_seq;
ALTER TABLE wo_routines DROP CONSTRAINT wo_routines_board_check;
ALTER TABLE wo_routines ADD CONSTRAINT wo_routines_board_check CHECK (board IN ('bpl', 'marketing', 'property'));
ALTER TABLE tasks DROP CONSTRAINT tasks_board_check;
ALTER TABLE tasks ADD CONSTRAINT tasks_board_check CHECK (board IN ('bpl', 'marketing', 'property'));
