-- A maintenance job may be more than one kind of work (electrical and
-- plumbing, say): category stays its first kind, extra_categories the others
-- (maintenanceWorkOrders.service.js kindsOf).
ALTER TABLE maint_work_orders ADD COLUMN extra_categories text[] NOT NULL DEFAULT '{}';
