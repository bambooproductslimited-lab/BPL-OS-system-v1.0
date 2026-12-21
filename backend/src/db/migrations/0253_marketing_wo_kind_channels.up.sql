-- Marketing's work orders ask their own questions (pages/WorkOrdersPage.jsx
-- MkWoForm): what kind of work it is and where it goes out, in place of the
-- factory's item, materials and process. Empty on the factory's WOs.
ALTER TABLE tasks ADD COLUMN work_kind text NOT NULL DEFAULT '';
ALTER TABLE tasks ADD COLUMN channels text[] NOT NULL DEFAULT '{}';
