// Practice on the till (db/mode.js, migration 0249), seen from the OS: how
// much practice a restaurant has, and clearing it before the next group of
// trainees. Practice rows are found and removed in practice mode, so nothing
// real is ever in reach.
var { pool, withTransaction } = require('../db/pool');
var practiceMode = require('../db/mode');
var { fail } = require('../utils/errors');
var { audit } = require('../utils/audit');

// The practice tables that carry the restaurant; the others (a sale's lines,
// a drawer's paid in/out, ...) go with the row they belong to.
var TABLES = ['restaurant_gift_card_entries', 'restaurant_kitchen_tickets', 'restaurant_print_jobs', 'restaurant_refunds', 'restaurant_feedback', 'restaurant_paystack_payments',
  'restaurant_loyalty_entries', 'restaurant_vip_entries', 'restaurant_iou_advances', 'restaurant_gift_cards', 'restaurant_tip_payouts', 'restaurant_deliveries',
  'restaurant_table_calls', 'restaurant_wa_messages', 'restaurant_stock_moves', 'restaurant_waste', 'restaurant_prep_ticks', 'restaurant_checklist_runs',
  'restaurant_bookings', 'restaurant_disputes', 'restaurant_safe_moves', 'restaurant_day_closes', 'restaurant_orders', 'restaurant_app_payouts',
  'restaurant_open_tabs', 'restaurant_drawer_sessions', 'restaurant_guests', 'restaurant_activity'];

async function company(ctx, companyId, perm) {
  if (!ctx.can(perm)) fail('forbidden', 'Your role does not allow this action (' + perm + ').');
  if (!companyId) fail('invalid', 'Pick the restaurant.');
  var c = (await pool.query('SELECT id, name FROM companies WHERE id = $1', [companyId])).rows[0];
  if (!c) fail('notfound', 'Restaurant not found.');
  return c;
}

// GET /api/restaurant/practice?companyId= — what practice there is.
async function summary(ctx, companyId) {
  var c = await company(ctx, companyId, 'restaurant.read');
  return practiceMode.run(practiceMode.PRACTICE, async function () {
    var r = (await pool.query(
      "SELECT (SELECT count(*) FROM restaurant_orders WHERE company_id = $1)::int AS sales, " +
      "(SELECT count(*) FROM restaurant_open_tabs WHERE company_id = $1)::int AS tabs, " +
      "(SELECT count(*) FROM restaurant_drawer_sessions WHERE company_id = $1)::int AS drawers, " +
      "(SELECT max(at) FROM restaurant_activity WHERE company_id = $1) AS last_at", [c.id])).rows[0];
    return { sales: r.sales, tabs: r.tabs, drawers: r.drawers, lastAt: r.last_at };
  });
}

// DELETE /api/restaurant/practice?companyId= — every bit of the restaurant's
// practice, gone; the real business is not touched.
async function clear(ctx, companyId) {
  var c = await company(ctx, companyId, 'restaurant.manage');
  var removed = await practiceMode.run(practiceMode.PRACTICE, function () {
    return withTransaction(async function (client) {
      var sales = (await client.query('SELECT count(*)::int AS n FROM restaurant_orders WHERE company_id = $1', [c.id])).rows[0].n;
      for (var i = 0; i < TABLES.length; i++) {
        await client.query('DELETE FROM ' + TABLES[i] + ' WHERE company_id = $1 AND practice', [c.id]);
      }
      return sales;
    });
  });
  await audit(pool, ctx, 'restaurant.practice.clear', 'company', c.id, 'Cleared the practice on the till for ' + c.name + ' (' + removed + ' practice sales).');
  return { cleared: true, sales: removed };
}

module.exports = { summary: summary, clear: clear, TABLES: TABLES };
