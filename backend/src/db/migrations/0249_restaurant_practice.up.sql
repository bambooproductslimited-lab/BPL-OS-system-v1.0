-- Practice mode on the till (staff training on the real till, kept apart
-- from the real business). See src/db/mode.js and src/db/pool.js: a practice
-- request's connection carries app.practice = 'on', a kitchen screen's or a
-- kitchen printer's app.kitchen = 'on'.
--
-- The rows the till makes as it works (sales, tabs, drawers, refunds,
-- customers, stock moves, the activity log, ...) are marked practice or real
-- as they are written, and Postgres shows a request only the rows of its own
-- kind (row-level security, forced so it holds for the app's own database
-- user). Every report and figure in the OS therefore stays real without
-- having to know about practice. Kitchen tickets and kitchen print jobs are
-- the same, except that the kitchen sees both, practice ones marked.
-- The restaurant's own setup (menu, stock levels, settings, tables, ...) can
-- be read in practice but not changed.

CREATE OR REPLACE FUNCTION app_practice() RETURNS boolean LANGUAGE sql STABLE AS
$$ SELECT coalesce(current_setting('app.practice', true), '') = 'on' $$;
CREATE OR REPLACE FUNCTION app_kitchen() RETURNS boolean LANGUAGE sql STABLE AS
$$ SELECT coalesce(current_setting('app.kitchen', true), '') = 'on' $$;

ALTER TABLE restaurant_activity ADD COLUMN practice boolean NOT NULL DEFAULT app_practice();
ALTER TABLE restaurant_activity ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_activity FORCE ROW LEVEL SECURITY;
CREATE POLICY practice_apart ON restaurant_activity USING (practice = app_practice()) WITH CHECK (practice = app_practice());

ALTER TABLE restaurant_open_tabs ADD COLUMN practice boolean NOT NULL DEFAULT app_practice();
ALTER TABLE restaurant_open_tabs ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_open_tabs FORCE ROW LEVEL SECURITY;
CREATE POLICY practice_apart ON restaurant_open_tabs USING (practice = app_practice()) WITH CHECK (practice = app_practice());

ALTER TABLE restaurant_orders ADD COLUMN practice boolean NOT NULL DEFAULT app_practice();
ALTER TABLE restaurant_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_orders FORCE ROW LEVEL SECURITY;
CREATE POLICY practice_apart ON restaurant_orders USING (practice = app_practice()) WITH CHECK (practice = app_practice());

ALTER TABLE restaurant_order_items ADD COLUMN practice boolean NOT NULL DEFAULT app_practice();
ALTER TABLE restaurant_order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_order_items FORCE ROW LEVEL SECURITY;
CREATE POLICY practice_apart ON restaurant_order_items USING (practice = app_practice()) WITH CHECK (practice = app_practice());

ALTER TABLE restaurant_order_payments ADD COLUMN practice boolean NOT NULL DEFAULT app_practice();
ALTER TABLE restaurant_order_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_order_payments FORCE ROW LEVEL SECURITY;
CREATE POLICY practice_apart ON restaurant_order_payments USING (practice = app_practice()) WITH CHECK (practice = app_practice());

ALTER TABLE restaurant_refunds ADD COLUMN practice boolean NOT NULL DEFAULT app_practice();
ALTER TABLE restaurant_refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_refunds FORCE ROW LEVEL SECURITY;
CREATE POLICY practice_apart ON restaurant_refunds USING (practice = app_practice()) WITH CHECK (practice = app_practice());

ALTER TABLE restaurant_refund_items ADD COLUMN practice boolean NOT NULL DEFAULT app_practice();
ALTER TABLE restaurant_refund_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_refund_items FORCE ROW LEVEL SECURITY;
CREATE POLICY practice_apart ON restaurant_refund_items USING (practice = app_practice()) WITH CHECK (practice = app_practice());

ALTER TABLE restaurant_drawer_sessions ADD COLUMN practice boolean NOT NULL DEFAULT app_practice();
ALTER TABLE restaurant_drawer_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_drawer_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY practice_apart ON restaurant_drawer_sessions USING (practice = app_practice()) WITH CHECK (practice = app_practice());

ALTER TABLE restaurant_drawer_movements ADD COLUMN practice boolean NOT NULL DEFAULT app_practice();
ALTER TABLE restaurant_drawer_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_drawer_movements FORCE ROW LEVEL SECURITY;
CREATE POLICY practice_apart ON restaurant_drawer_movements USING (practice = app_practice()) WITH CHECK (practice = app_practice());

ALTER TABLE restaurant_safe_moves ADD COLUMN practice boolean NOT NULL DEFAULT app_practice();
ALTER TABLE restaurant_safe_moves ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_safe_moves FORCE ROW LEVEL SECURITY;
CREATE POLICY practice_apart ON restaurant_safe_moves USING (practice = app_practice()) WITH CHECK (practice = app_practice());

ALTER TABLE restaurant_day_closes ADD COLUMN practice boolean NOT NULL DEFAULT app_practice();
ALTER TABLE restaurant_day_closes ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_day_closes FORCE ROW LEVEL SECURITY;
CREATE POLICY practice_apart ON restaurant_day_closes USING (practice = app_practice()) WITH CHECK (practice = app_practice());

ALTER TABLE restaurant_disputes ADD COLUMN practice boolean NOT NULL DEFAULT app_practice();
ALTER TABLE restaurant_disputes ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_disputes FORCE ROW LEVEL SECURITY;
CREATE POLICY practice_apart ON restaurant_disputes USING (practice = app_practice()) WITH CHECK (practice = app_practice());

ALTER TABLE restaurant_gift_cards ADD COLUMN practice boolean NOT NULL DEFAULT app_practice();
ALTER TABLE restaurant_gift_cards ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_gift_cards FORCE ROW LEVEL SECURITY;
CREATE POLICY practice_apart ON restaurant_gift_cards USING (practice = app_practice()) WITH CHECK (practice = app_practice());

ALTER TABLE restaurant_gift_card_entries ADD COLUMN practice boolean NOT NULL DEFAULT app_practice();
ALTER TABLE restaurant_gift_card_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_gift_card_entries FORCE ROW LEVEL SECURITY;
CREATE POLICY practice_apart ON restaurant_gift_card_entries USING (practice = app_practice()) WITH CHECK (practice = app_practice());

ALTER TABLE restaurant_loyalty_entries ADD COLUMN practice boolean NOT NULL DEFAULT app_practice();
ALTER TABLE restaurant_loyalty_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_loyalty_entries FORCE ROW LEVEL SECURITY;
CREATE POLICY practice_apart ON restaurant_loyalty_entries USING (practice = app_practice()) WITH CHECK (practice = app_practice());

ALTER TABLE restaurant_vip_entries ADD COLUMN practice boolean NOT NULL DEFAULT app_practice();
ALTER TABLE restaurant_vip_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_vip_entries FORCE ROW LEVEL SECURITY;
CREATE POLICY practice_apart ON restaurant_vip_entries USING (practice = app_practice()) WITH CHECK (practice = app_practice());

ALTER TABLE restaurant_iou_advances ADD COLUMN practice boolean NOT NULL DEFAULT app_practice();
ALTER TABLE restaurant_iou_advances ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_iou_advances FORCE ROW LEVEL SECURITY;
CREATE POLICY practice_apart ON restaurant_iou_advances USING (practice = app_practice()) WITH CHECK (practice = app_practice());

ALTER TABLE restaurant_guests ADD COLUMN practice boolean NOT NULL DEFAULT app_practice();
ALTER TABLE restaurant_guests ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_guests FORCE ROW LEVEL SECURITY;
CREATE POLICY practice_apart ON restaurant_guests USING (practice = app_practice()) WITH CHECK (practice = app_practice());

ALTER TABLE restaurant_deliveries ADD COLUMN practice boolean NOT NULL DEFAULT app_practice();
ALTER TABLE restaurant_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_deliveries FORCE ROW LEVEL SECURITY;
CREATE POLICY practice_apart ON restaurant_deliveries USING (practice = app_practice()) WITH CHECK (practice = app_practice());

ALTER TABLE restaurant_paystack_payments ADD COLUMN practice boolean NOT NULL DEFAULT app_practice();
ALTER TABLE restaurant_paystack_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_paystack_payments FORCE ROW LEVEL SECURITY;
CREATE POLICY practice_apart ON restaurant_paystack_payments USING (practice = app_practice()) WITH CHECK (practice = app_practice());

ALTER TABLE restaurant_tip_payouts ADD COLUMN practice boolean NOT NULL DEFAULT app_practice();
ALTER TABLE restaurant_tip_payouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_tip_payouts FORCE ROW LEVEL SECURITY;
CREATE POLICY practice_apart ON restaurant_tip_payouts USING (practice = app_practice()) WITH CHECK (practice = app_practice());

ALTER TABLE restaurant_table_calls ADD COLUMN practice boolean NOT NULL DEFAULT app_practice();
ALTER TABLE restaurant_table_calls ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_table_calls FORCE ROW LEVEL SECURITY;
CREATE POLICY practice_apart ON restaurant_table_calls USING (practice = app_practice()) WITH CHECK (practice = app_practice());

ALTER TABLE restaurant_feedback ADD COLUMN practice boolean NOT NULL DEFAULT app_practice();
ALTER TABLE restaurant_feedback ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_feedback FORCE ROW LEVEL SECURITY;
CREATE POLICY practice_apart ON restaurant_feedback USING (practice = app_practice()) WITH CHECK (practice = app_practice());

ALTER TABLE restaurant_wa_messages ADD COLUMN practice boolean NOT NULL DEFAULT app_practice();
ALTER TABLE restaurant_wa_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_wa_messages FORCE ROW LEVEL SECURITY;
CREATE POLICY practice_apart ON restaurant_wa_messages USING (practice = app_practice()) WITH CHECK (practice = app_practice());

ALTER TABLE restaurant_stock_moves ADD COLUMN practice boolean NOT NULL DEFAULT app_practice();
ALTER TABLE restaurant_stock_moves ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_stock_moves FORCE ROW LEVEL SECURITY;
CREATE POLICY practice_apart ON restaurant_stock_moves USING (practice = app_practice()) WITH CHECK (practice = app_practice());

ALTER TABLE restaurant_waste ADD COLUMN practice boolean NOT NULL DEFAULT app_practice();
ALTER TABLE restaurant_waste ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_waste FORCE ROW LEVEL SECURITY;
CREATE POLICY practice_apart ON restaurant_waste USING (practice = app_practice()) WITH CHECK (practice = app_practice());

ALTER TABLE restaurant_prep_ticks ADD COLUMN practice boolean NOT NULL DEFAULT app_practice();
ALTER TABLE restaurant_prep_ticks ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_prep_ticks FORCE ROW LEVEL SECURITY;
CREATE POLICY practice_apart ON restaurant_prep_ticks USING (practice = app_practice()) WITH CHECK (practice = app_practice());

ALTER TABLE restaurant_checklist_runs ADD COLUMN practice boolean NOT NULL DEFAULT app_practice();
ALTER TABLE restaurant_checklist_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_checklist_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY practice_apart ON restaurant_checklist_runs USING (practice = app_practice()) WITH CHECK (practice = app_practice());

ALTER TABLE restaurant_bookings ADD COLUMN practice boolean NOT NULL DEFAULT app_practice();
ALTER TABLE restaurant_bookings ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_bookings FORCE ROW LEVEL SECURITY;
CREATE POLICY practice_apart ON restaurant_bookings USING (practice = app_practice()) WITH CHECK (practice = app_practice());

ALTER TABLE restaurant_app_payouts ADD COLUMN practice boolean NOT NULL DEFAULT app_practice();
ALTER TABLE restaurant_app_payouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_app_payouts FORCE ROW LEVEL SECURITY;
CREATE POLICY practice_apart ON restaurant_app_payouts USING (practice = app_practice()) WITH CHECK (practice = app_practice());

ALTER TABLE restaurant_kitchen_tickets ADD COLUMN practice boolean NOT NULL DEFAULT app_practice();
ALTER TABLE restaurant_kitchen_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_kitchen_tickets FORCE ROW LEVEL SECURITY;
CREATE POLICY practice_apart ON restaurant_kitchen_tickets USING (practice = app_practice() OR app_kitchen()) WITH CHECK (practice = app_practice() OR app_kitchen());

ALTER TABLE restaurant_kitchen_items ADD COLUMN practice boolean NOT NULL DEFAULT app_practice();
ALTER TABLE restaurant_kitchen_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_kitchen_items FORCE ROW LEVEL SECURITY;
CREATE POLICY practice_apart ON restaurant_kitchen_items USING (practice = app_practice() OR app_kitchen()) WITH CHECK (practice = app_practice() OR app_kitchen());

ALTER TABLE restaurant_print_jobs ADD COLUMN practice boolean NOT NULL DEFAULT app_practice();
ALTER TABLE restaurant_print_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_print_jobs FORCE ROW LEVEL SECURITY;
CREATE POLICY practice_apart ON restaurant_print_jobs USING (practice = app_practice() OR app_kitchen()) WITH CHECK (practice = app_practice() OR app_kitchen());

-- Kitchen reports and the kitchen's own lists of the day.
CREATE INDEX idx_restaurant_kitchen_tickets_practice ON restaurant_kitchen_tickets(company_id) WHERE practice;

-- What has to be unique stays unique within practice and within real.
DROP INDEX idx_restaurant_drawer_sessions_one_open_per_cashier;
CREATE UNIQUE INDEX idx_restaurant_drawer_sessions_one_open_per_cashier ON restaurant_drawer_sessions(cashier_id, practice) WHERE status = 'open';
ALTER TABLE restaurant_iou_advances DROP CONSTRAINT restaurant_iou_advances_company_id_number_key;
ALTER TABLE restaurant_iou_advances ADD CONSTRAINT restaurant_iou_advances_company_id_number_key UNIQUE (company_id, practice, number);
ALTER TABLE restaurant_prep_ticks DROP CONSTRAINT restaurant_prep_ticks_pkey;
ALTER TABLE restaurant_prep_ticks ADD CONSTRAINT restaurant_prep_ticks_pkey PRIMARY KEY (company_id, practice, day, item_key);
ALTER TABLE restaurant_day_closes DROP CONSTRAINT restaurant_day_closes_company_id_day_key;
ALTER TABLE restaurant_day_closes ADD CONSTRAINT restaurant_day_closes_company_id_day_key UNIQUE (company_id, practice, day);
ALTER TABLE restaurant_checklist_runs DROP CONSTRAINT restaurant_checklist_runs_checklist_id_day_key;
ALTER TABLE restaurant_checklist_runs ADD CONSTRAINT restaurant_checklist_runs_checklist_id_day_key UNIQUE (checklist_id, practice, day);

-- The restaurant's setup: read in practice, never changed by it.
DO $$
DECLARE t text;
BEGIN
  FOR t IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname LIKE 'restaurant\_%'
             AND NOT EXISTS (SELECT 1 FROM information_schema.columns k WHERE k.table_name = c.relname AND k.column_name = 'practice')
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY practice_reads ON %I FOR SELECT USING (true)', t);
    EXECUTE format('CREATE POLICY practice_no_insert ON %I FOR INSERT WITH CHECK (NOT app_practice())', t);
    EXECUTE format('CREATE POLICY practice_no_update ON %I FOR UPDATE USING (NOT app_practice())', t);
    EXECUTE format('CREATE POLICY practice_no_delete ON %I FOR DELETE USING (NOT app_practice())', t);
  END LOOP;
END $$;
