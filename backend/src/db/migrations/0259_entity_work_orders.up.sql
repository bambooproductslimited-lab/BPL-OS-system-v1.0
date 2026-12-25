-- One work order system, an entity for every work order (Work orders page,
-- the switch at the top). The entity is the board a WO is on:
--   bpl       BPL's factory        WO-0001   (tasks_wo_no_seq)
--   marketing Marketing            MWO-0001  (tasks_mk_wo_no_seq, 0245)
--   property  Property Management  PWO-1001  (tasks_pwo_no_seq, 0252)
--   garden    Bamboo Garden        BGWO-0001 (new here)
--   starbar   Star Bar             SBWO-0001 (new here)
-- Bamboo Garden's and Star Bar's WOs use BPL's form and steps. No number of
-- a WO already made changes.
ALTER TABLE tasks DROP CONSTRAINT tasks_board_check;
ALTER TABLE tasks ADD CONSTRAINT tasks_board_check CHECK (board IN ('bpl', 'marketing', 'property', 'garden', 'starbar'));
ALTER TABLE wo_routines DROP CONSTRAINT wo_routines_board_check;
ALTER TABLE wo_routines ADD CONSTRAINT wo_routines_board_check CHECK (board IN ('bpl', 'marketing', 'property', 'garden', 'starbar'));
CREATE SEQUENCE tasks_bg_wo_no_seq;
CREATE SEQUENCE tasks_sb_wo_no_seq;

-- The same request sent twice (the connector retrying, a double tap) makes
-- one WO: a request may carry a key, and a key is used once.
ALTER TABLE tasks ADD COLUMN client_key text NULL;
CREATE UNIQUE INDEX tasks_client_key_idx ON tasks (client_key) WHERE client_key IS NOT NULL;
-- Why a WO was cancelled, when someone said.
ALTER TABLE tasks ADD COLUMN cancel_reason text NULL;
