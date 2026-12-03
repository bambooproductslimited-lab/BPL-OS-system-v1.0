// A share of a restaurant's sales as pay (salesShares.service.js, migration
// 0235): e.g. 10% of the Japanese food sold, on the payslip for the run's
// dates — the dishes after their discounts and their part of a discount on
// the bill, less refunds; voided sales, other days and other dishes not
// counted; taxed with the basic, no SSNIT on it. And the connector's tools.
// Own company (ZQPS), 27 March - 26 April 2034.
var test = require('node:test');
var assert = require('node:assert/strict');
var { pool } = require('../src/db/pool');
var payroll = require('../src/services/payroll.service');
var shares = require('../src/services/salesShares.service');
var tools = require('../src/ai/tools');
var { buildContext } = require('../src/services/context.service');

var boss, co, chef, cook, dish = {}, n = 0;
async function cleanup() {
  var cos = (await pool.query("SELECT id FROM companies WHERE code = 'ZQPS'")).rows.map(function (r) { return r.id; });
  await pool.query("DELETE FROM payslips WHERE employee_id IN (SELECT id FROM employees WHERE code LIKE 'ZQPS-%')");
  if (cos.length) {
    await pool.query('DELETE FROM pay_runs WHERE company_id = ANY($1)', [cos]);
    await pool.query('DELETE FROM restaurant_refund_items WHERE refund_id IN (SELECT id FROM restaurant_refunds WHERE company_id = ANY($1))', [cos]);
    await pool.query('DELETE FROM restaurant_refunds WHERE company_id = ANY($1)', [cos]);
    await pool.query('DELETE FROM restaurant_order_items WHERE order_id IN (SELECT id FROM restaurant_orders WHERE company_id = ANY($1))', [cos]);
    await pool.query('DELETE FROM restaurant_orders WHERE company_id = ANY($1)', [cos]);
    await pool.query('DELETE FROM restaurant_menu_items WHERE company_id = ANY($1)', [cos]);
  }
  await pool.query("DELETE FROM attendance WHERE employee_id IN (SELECT id FROM employees WHERE code LIKE 'ZQPS-%')");
  await pool.query("DELETE FROM audit_logs WHERE action = 'payroll.salesShare' AND entity_id IN (SELECT id::text FROM employees WHERE code LIKE 'ZQPS-%')");
  await pool.query("DELETE FROM employees WHERE code LIKE 'ZQPS-%'");
  await pool.query("DELETE FROM departments WHERE code = 'ZQPSK'");
  if (cos.length) await pool.query('DELETE FROM companies WHERE id = ANY($1)', [cos]);
}
async function order(day, lines, o) {
  o = o || {};
  var items = lines.reduce(function (s, l) { return s + l.total; }, 0);
  var sub = o.subtotal == null ? items : o.subtotal;
  var id = (await pool.query(
    "INSERT INTO restaurant_orders (company_id, order_no, cashier_id, subtotal, total, payment_method, status, created_at) VALUES ($1, $2, $3, $4, $4, 'cash', $5, $6::date + time '12:00') RETURNING id",
    [co, 'ZQPS-' + (++n), cook, sub, o.status || 'completed', day])).rows[0].id;
  var ids = [];
  for (var l of lines) {
    ids.push((await pool.query('INSERT INTO restaurant_order_items (order_id, menu_item_id, name, qty, unit_price, line_total, gross, discount) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id',
      [id, l.dish ? dish[l.dish] : null, l.dish || l.name, l.qty, l.price, l.total, l.qty * l.price, l.qty * l.price - l.total])).rows[0].id);
  }
  return { id: id, items: ids };
}

test.before(async function () {
  boss = await buildContext((await pool.query("SELECT id FROM users WHERE email = 'kelvin.duho@bplghana.com'")).rows[0].id);
  await cleanup();
  co = (await pool.query("INSERT INTO companies (code, name, pays_staff_paye) VALUES ('ZQPS', 'Zqps Garden', false) RETURNING id")).rows[0].id;
  var dept = (await pool.query("INSERT INTO departments (code, name, company_id) VALUES ('ZQPSK', 'Zqps Kitchen', $1) RETURNING id", [co])).rows[0].id;
  var emp = async function (code, first) {
    return (await pool.query(
      "INSERT INTO employees (code, first_name, last_name, email, department_id, hire_date, status, employment_type, pay_cycle, daily_rate, comm_allowance) " +
      "VALUES ($1, $2, 'Zqps', lower($1) || '@example.com', $3, '2030-01-01', 'inactive', 'permanent', 'monthly', 100, 0) RETURNING id", [code, first, dept])).rows[0].id;
  };
  chef = await emp('ZQPS-1', 'Kwesi');
  cook = await emp('ZQPS-2', 'Yaa');
  for (var d of [['Zq salmon roll', 'Zq Sushi', 100], ['Zq tuna roll', 'Zq Sushi', 80], ['Zq shoyu ramen', 'Zq Ramen', 60], ['Zq grilled chicken', 'Zq Grill', 50], ['Zq miso soup', 'Zq Soups', 20], ['Zq pepper soup', 'Zq Soups', 25]]) {
    dish[d[0]] = (await pool.query('INSERT INTO restaurant_menu_items (company_id, name, category, price) VALUES ($1, $2, $3, $4) RETURNING id', [co, d[0], d[1], d[2]])).rows[0].id;
  }
  // 2 salmon rolls and a chicken.
  var o1 = await order('2034-04-02', [{ dish: 'Zq salmon roll', qty: 2, price: 100, total: 200 }, { dish: 'Zq grilled chicken', qty: 1, price: 50, total: 50 }]);
  // A tuna roll and a ramen, 10% off the bill: 72 and 54.
  await order('2034-04-05', [{ dish: 'Zq tuna roll', qty: 1, price: 80, total: 80 }, { dish: 'Zq shoyu ramen', qty: 1, price: 60, total: 60 }], { subtotal: 126 });
  // Voided, and after the period: not counted.
  await order('2034-04-06', [{ dish: 'Zq salmon roll', qty: 1, price: 100, total: 100 }], { status: 'voided' });
  await order('2034-04-28', [{ dish: 'Zq salmon roll', qty: 1, price: 100, total: 100 }]);
  // A miso soup (picked on its own), a pepper soup (not), and a sushi typed in (not on the menu).
  await order('2034-04-10', [{ dish: 'Zq miso soup', qty: 1, price: 20, total: 20 }, { dish: 'Zq pepper soup', qty: 1, price: 25, total: 25 }, { name: 'Zq special sushi', qty: 1, price: 50, total: 50 }]);
  // A salmon roll with 20 off the dish.
  await order('2034-04-12', [{ dish: 'Zq salmon roll', qty: 1, price: 100, total: 80 }]);
  // One of the first sale's salmon rolls refunded on the 15th.
  var r = (await pool.query("INSERT INTO restaurant_refunds (company_id, order_id, amount, method, reason, cashier_id, approved_by, created_at) VALUES ($1, $2, 100, 'cash', 'Zqps cold', $3, $3, '2034-04-15 13:00') RETURNING id", [co, o1.id, cook])).rows[0].id;
  await pool.query("INSERT INTO restaurant_refund_items (refund_id, order_item_id, name, qty, amount) VALUES ($1, $2, 'Zq salmon roll', 1, 100)", [r, o1.items[0]]);
  for (var day = 1; day <= 10; day++) await pool.query("INSERT INTO attendance (employee_id, date, status) VALUES ($1, $2, 'present')", [chef, '2034-04-' + String(day).padStart(2, '0')]);
});
test.after(async function () { await cleanup(); await pool.end(); });

var RULE = function () { return { companyId: co, percent: 10, categories: ['zq sushi', 'Zq Ramen', 'Zq Ramen '], menuItemIds: [dish['Zq miso soup']], label: 'Zqps Japanese food' }; };

test('a share is of a restaurant\'s menu: checked, and refused without payroll.manage', async function () {
  var reader = Object.assign({}, boss, { can: function (p) { return p === 'payroll.read'; } });
  await assert.rejects(shares.save(reader, chef, RULE()), function (e) { return e.code === 'forbidden'; });
  await assert.rejects(shares.save(boss, chef, Object.assign(RULE(), { percent: 0 })), /percent above 0/);
  await assert.rejects(shares.save(boss, chef, Object.assign(RULE(), { percent: 101 })), /percent above 0/);
  await assert.rejects(shares.save(boss, chef, Object.assign(RULE(), { categories: [], menuItemIds: [] })), /Pick the menu categories or dishes/);
  var other = (await pool.query("SELECT id FROM restaurant_menu_items WHERE company_id <> $1 LIMIT 1", [co])).rows[0];
  if (other) await assert.rejects(shares.save(boss, chef, Object.assign(RULE(), { menuItemIds: [other.id] })), /not on Zqps Garden's menu/);
  var m = await shares.restaurants(boss, co);
  assert.ok(m.restaurants.some(function (x) { return x.id === co && x.dishes === 6; }));
  assert.deepEqual(m.menu.categories.map(function (c) { return [c.name, c.dishes]; }), [['Zq Grill', 1], ['Zq Ramen', 1], ['Zq Soups', 2], ['Zq Sushi', 2]]);
});

test('the sales counted: after discounts, less refunds; not voided, other days, other dishes or dishes typed in', async function () {
  var s = await shares.checked(RULE());
  assert.deepEqual(s.categories, ['zq sushi', 'Zq Ramen'], 'each category once');
  var f = await shares.figure(pool, s, '2034-03-27', '2034-04-26');
  // 200 + 72 + 54 + 20 + 80 = 426 sold; 100 refunded.
  assert.deepEqual([f.sales, f.refunds, f.base, f.amount], [426, 100, 326, 32.6]);
  // Counted from the 6th: 20 + 80 sold, 100 refunded: nothing.
  var late = await shares.figure(pool, Object.assign({}, s, { starts_on: '2034-04-06' }), '2034-03-27', '2034-04-26');
  assert.deepEqual([late.from, late.sales, late.base, late.amount], ['2034-04-06', 100, 0, 0]);
  var byCat = await shares.salesByCategory(co, '2034-03-27', '2034-04-26');
  assert.deepEqual([byCat['zq sushi'].sales, byCat['zq ramen'].sales, byCat['zq grill'].sales, byCat['zq soups'].sales], [352, 54, 50, 45]);
});

test('on the payslip: paid on top, taxed with the basic, no SSNIT; kept when days change, gone when paused', async function () {
  var r = await shares.save(boss, chef, RULE());
  assert.equal(r.shares.length, 1);
  assert.equal(r.shares[0].name, 'Zqps Japanese food');
  var log = (await pool.query("SELECT summary FROM audit_logs WHERE action = 'payroll.salesShare' AND entity_id = $1", [chef])).rows;
  assert.match(log[0].summary, /Gave Kwesi Zqps 10% of Zqps Garden's sales of zq sushi, Zq Ramen, 1 dish \(Zqps Japanese food\)/);

  await pool.query("UPDATE employees SET status = 'active' WHERE id = ANY($1::uuid[])", [[chef, cook]]);
  var run;
  try { run = await payroll.create(boss, { cycle: 'monthly', periodStart: '2034-03-27', periodEnd: '2034-04-26', payDate: '2034-04-30', companyId: co }); }
  finally { await pool.query("UPDATE employees SET status = 'inactive' WHERE id = ANY($1::uuid[])", [[chef, cook]]); }
  var s = run.payslips.find(function (x) { return x.employeeId === chef; });
  assert.deepEqual([s.basicPay, s.salesSharePay, s.grossPay, s.ssnitEmployee, s.taxableIncome], [1000, 32.6, 1032.6, 55, 977.6]);
  assert.equal(s.salesShares.length, 1);
  assert.deepEqual([s.salesShares[0].name, s.salesShares[0].percent, s.salesShares[0].sales, s.salesShares[0].refunds, s.salesShares[0].base, s.salesShares[0].amount], ['Zqps Japanese food', 10, 426, 100, 326, 32.6]);
  assert.equal(run.payslips.find(function (x) { return x.employeeId === cook; }).salesSharePay, 0, 'only the person with the share');

  // Days changed by hand: the share stays.
  var edited = await payroll.editSlip(boss, run.id, chef, 8, {});
  var e = edited.payslips.find(function (x) { return x.employeeId === chef; });
  assert.deepEqual([e.basicPay, e.salesSharePay, e.grossPay], [800, 32.6, 832.6]);

  // Paused, then counted again: no share.
  await shares.save(boss, chef, Object.assign(RULE(), { id: r.shares[0].id, active: false }));
  var again = await payroll.recount(boss, run.id, chef);
  var g = again.payslips.find(function (x) { return x.employeeId === chef; });
  assert.deepEqual([g.salesSharePay, g.salesShares.length, g.grossPay], [0, 0, 1000]);
  await shares.save(boss, chef, Object.assign(RULE(), { id: r.shares[0].id, active: true }));
  g = (await payroll.recount(boss, run.id, chef)).payslips.find(function (x) { return x.employeeId === chef; });
  assert.equal(g.salesSharePay, 32.6);

  // Their own payslip (My Space) says so too.
  var history = await payroll.payslipHistory(boss, chef);
  assert.equal(history.payslips ? history.payslips[0].salesSharePay : history[0].salesSharePay, 32.6);

  // Taken away: payslips already made keep it.
  var left = await shares.remove(boss, chef, r.shares[0].id);
  assert.equal(left.shares.length, 0);
  assert.equal((await payroll.get(boss, run.id)).payslips.find(function (x) { return x.employeeId === chef; }).salesSharePay, 32.6);
  await pool.query('DELETE FROM payslips WHERE pay_run_id = $1', [run.id]);
  await pool.query('DELETE FROM pay_runs WHERE id = $1', [run.id]);
});

test('the connector: the menu with each category\'s sales, then a share set (and changed) after a preview', async function () {
  var menu = tools.get('get_restaurant_menu_sales');
  var list = await menu.run(boss, {});
  assert.ok(list.restaurants.some(function (r) { return r.name === 'Zqps Garden'; }));
  var m = await menu.run(boss, { restaurant: 'zqps garden', from: '2034-03-27', to: '2034-04-26' });
  var sushi = m.categories.find(function (c) { return c.category === 'Zq Sushi'; });
  assert.deepEqual([sushi.dishes, sushi.sales, sushi.someDishes.length], [2, 352, 2]);

  var set = tools.get('set_sales_share');
  await assert.rejects(set.prepare(boss, { employee: 'ZQPS-1', restaurant: 'Zqps Garden', percent: 10, categories: ['Zq Sushi', 'Zq Sashimi'] }), /no category "Zq Sashimi"/);
  var p = await set.prepare(boss, { employee: 'ZQPS-1', restaurant: 'Zqps Garden', percent: 10, categories: ['Zq Sushi', 'zq ramen'], name: 'Zqps Japanese food' });
  assert.match(p.summary, /^Pay Kwesi Zqps \(ZQPS-1\) 10% of Zqps Garden's sales of Zq Sushi, Zq Ramen \("Zqps Japanese food" on the payslip\)/);
  var done = await set.execute(boss, p.payload);
  assert.match(done.message, /10% of Zqps Garden's sales of Zqps Japanese food/);
  var p2 = await set.prepare(boss, { employee: 'Kwesi Zqps', restaurant: 'Zqps', percent: 12.5, categories: ['Zq Sushi'], dishes: ['Zq miso soup'] });
  assert.match(p2.summary, /^Change Kwesi Zqps's share of Zqps Garden's sales \(now 10% of Zqps Japanese food\) to 12.5%/);
  await set.execute(boss, p2.payload);
  var now = await shares.ofEmployee(boss, chef);
  assert.deepEqual([now.shares.length, now.shares[0].percent, now.shares[0].categories, now.shares[0].dishes.map(function (d) { return d.name; })], [1, 12.5, ['Zq Sushi'], ['Zq miso soup']]);
  await shares.remove(boss, chef, now.shares[0].id);
});

test('between two days: counted from and until; a run outside them pays none of it (migration 0236)', async function () {
  await assert.rejects(shares.save(boss, chef, Object.assign(RULE(), { startsOn: '2034-04-10', endsOn: '2034-04-09' })), /last day counted is before the first/);
  var s = await shares.checked(Object.assign(RULE(), { startsOn: '2034-04-01', endsOn: '2034-04-05' }));
  // Only the 2nd and the 5th: 200 + 72 + 54; the refund on the 15th is after.
  var f = await shares.figure(pool, s, '2034-03-27', '2034-04-26');
  assert.deepEqual([f.from, f.to, f.sales, f.refunds, f.base, f.amount], ['2034-04-01', '2034-04-05', 326, 0, 326, 32.6]);
  // Its whole range, as the employee's record shows it: up to today, so
  // days still to come count nothing yet (these test sales are in 2034).
  var pv = await shares.preview(boss, Object.assign(RULE(), { startsOn: '2034-04-01', endsOn: '2034-04-05' }));
  assert.deepEqual([pv.range.from, pv.range.notYet, pv.range.amount], ['2034-04-01', true, 0]);
  var saved = await shares.save(boss, chef, Object.assign(RULE(), { startsOn: '2034-04-01', endsOn: '2034-04-05' }));
  var sh = saved.shares[0];
  assert.deepEqual([sh.startsOn, sh.endsOn, sh.ended, sh.range.notYet], ['2034-04-01', '2034-04-05', false, true]);
  // On a payslip for those days, and none on one after it ended.
  var on = await shares.forSlip(pool, chef, '2034-03-27', '2034-04-26');
  assert.deepEqual([on.amount, on.lines.length, on.lines[0].from, on.lines[0].to], [32.6, 1, '2034-04-01', '2034-04-05']);
  var after = await shares.forSlip(pool, chef, '2034-04-27', '2034-05-26');
  assert.deepEqual([after.amount, after.lines.length], [0, 0]);
  var before = await shares.forSlip(pool, chef, '2034-02-27', '2034-03-26');
  assert.deepEqual([before.amount, before.lines.length], [0, 0]);
  // Ended (until a day gone by): shown as ended.
  var past = await shares.save(boss, chef, { id: sh.id, companyId: co, percent: 10, categories: ['Zq Sushi'], startsOn: '2020-01-01', endsOn: '2020-01-31' });
  assert.equal(past.shares[0].ended, true);
  var log = (await pool.query("SELECT summary FROM audit_logs WHERE action = 'payroll.salesShare' AND entity_id = $1 AND summary LIKE '%2020-01-01%' LIMIT 1", [chef])).rows[0];
  assert.match(log.summary, /counted from 2020-01-01, until 2020-01-31/);
  await shares.remove(boss, chef, sh.id);
});

test('the pay periods around a day: from the 27th, or the 1st', function () {
  assert.deepEqual(shares.periodsAround(27, '2026-12-03'), { current: { from: '2026-11-27', to: '2026-12-03', end: '2026-12-26' }, last: { from: '2026-10-27', to: '2026-11-26' } });
  assert.deepEqual(shares.periodsAround(27, '2026-12-27'), { current: { from: '2026-12-27', to: '2026-12-27', end: '2027-01-26' }, last: { from: '2026-11-27', to: '2026-12-26' } });
  assert.deepEqual(shares.periodsAround(1, '2026-03-15'), { current: { from: '2026-03-01', to: '2026-03-15', end: '2026-03-31' }, last: { from: '2026-02-01', to: '2026-02-28' } });
});
