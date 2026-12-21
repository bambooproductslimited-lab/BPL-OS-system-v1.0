-- Marketing's work orders have their own steps (pages/WorkOrdersPage.jsx,
-- lib/workOrders.js): the same stored codes as the factory's, named for
-- marketing work, and one more, 'scheduled' — approved and waiting for its
-- day to go out. Only Marketing's WOs may be scheduled.
ALTER TABLE tasks DROP CONSTRAINT tasks_status_check;
ALTER TABLE tasks ADD CONSTRAINT tasks_status_check CHECK (CASE
  WHEN board = 'property' THEN status IN ('new', 'scheduled', 'in_progress', 'on_hold', 'completed', 'cancelled')
  WHEN board = 'marketing' THEN status IN ('discussing', 'not_started', 'in_progress', 'awaiting_material', 'waiting', 'under_review', 'scheduled', 'completed', 'cancelled')
  ELSE status IN ('discussing', 'not_started', 'in_progress', 'awaiting_material', 'waiting', 'under_review', 'completed', 'cancelled') END);
