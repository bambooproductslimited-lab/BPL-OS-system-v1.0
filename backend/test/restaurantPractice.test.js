// Practice on the till (db/mode.js, migration 0249): a till signed in for
// practice works as usual — drawer, open table to the kitchen, sale, refund,
// counting the drawer — but none of it is seen by the real business: not in
// the orders, the drawers or the stock, and the real till carries on beside
// it. The kitchen sees practice tickets, marked; the restaurant's setup
// cannot be changed in practice; nothing is sent out; and clearing practice
// leaves the real business as it was. Test data uses the ZQP company code.
var test = require('node:test');
var assert = require('node:assert/strict');
var app = require('../src/app');
var { pool } = require('../src/db/pool');
var mode = require('../src/db/mode');
var pos = require('../src/services/restaurantPos.service');
var kitchen = require('../src/services/restaurantKitchen.service');
var practice = require('../src/services/restaurantPractice.service');
var pinAuth = require('../src/lib/pinAuth');
var { buildContext } = require('../src/services/context.service');

var PIN = '7481';
var server, base, company, cashier, fish, admin, realToken, practiceToken;

function inPractice(fn) { return mode.run(mode.PRACTICE, fn); }
async function cleanup() {
  var cos = (await pool.query("SELECT id FROM companies WHERE code = 'ZQP'")).rows.map(function (r) { return r.id; });
  if (!cos.length) return;
  for (var m of [mode.REAL, mode.PRACTICE]) {
    await mode.run(m, async function () {
      for (var t of practice.TABLES) await pool.query('DELETE FROM ' + t + ' WHERE company_id = ANY($1)', [cos]);
    });
  }
  await pool.query('DELETE FROM restaurant_kds_screens WHERE company_id = ANY($1)', [cos]);
  await pool.query('DELETE FROM restaurant_till_staff WHERE company_id = ANY($1)', [cos]);
  await pool.query('DELETE FROM restaurant_kds_stations WHERE company_id = ANY($1)', [cos]);
  await pool.query('DELETE FROM restaurant_menu_items WHERE company_id = ANY($1)', [cos]);
  await pool.query("DELETE FROM audit_logs WHERE summary LIKE '%Zqp%'");
  await pool.query("DELETE FROM employees WHERE code LIKE 'ZQP-%'");
  await pool.query('DELETE FROM departments WHERE company_id = ANY($1)', [cos]);
  await pool.query('DELETE FROM companies WHERE id = ANY($1)', [cos]);
}
async function count(table) {
  return (await pool.query('SELECT count(*)::int AS n FROM ' + table + ' WHERE company_id = $1', [company.id])).rows[0].n;
}
async function stockOf(id) { return Number((await pool.query('SELECT stock_qty FROM restaurant_menu_items WHERE id = $1', [id])).rows[0].stock_qty); }

test.before(async function () {
  await cleanup();
  await pool.query('UPDATE employees SET kiosk_pin_hash = NULL WHERE kiosk_pin_hash = $1', [pinAuth.hashPin(PIN)]);
  company = (await pool.query("INSERT INTO companies (code, name) VALUES ('ZQP', 'Zqp Grill') RETURNING *")).rows[0];
  var dept = (await pool.query("INSERT INTO departments (code, name, company_id) VALUES ('ZQPF', 'Zqp Floor', $1) RETURNING id", [company.id])).rows[0].id;
  cashier = (await pool.query(
    "INSERT INTO employees (code, first_name, last_name, email, department_id, hire_date, status, employment_type, kiosk_pin_hash) VALUES ('ZQP-1', 'Ama', 'Zqp', 'zqp-1@example.com', $1, current_date, 'active', 'permanent', $2) RETURNING id",
    [dept, pinAuth.hashPin(PIN)])).rows[0].id;
  await pool.query("INSERT INTO restaurant_till_staff (company_id, employee_id, role) VALUES ($1, $2, 'manager')", [company.id, cashier]);
  fish = (await pool.query("INSERT INTO restaurant_menu_items (company_id, name, category, price, active, track_stock, stock_qty) VALUES ($1, 'Zqp grilled fish', 'Zqp Grill', 100, true, true, 10) RETURNING id", [company.id])).rows[0].id;
  admin = await buildContext((await pool.query("SELECT id FROM users WHERE email = 'kelvin.duho@bplghana.com'")).rows[0].id);
  await kitchen.createStation(admin, { companyId: company.id, name: 'Zqp Kitchen', categories: ['Zqp Grill'], everythingElse: true });
  await new Promise(function (r) { server = app.listen(0, function () { base = 'http://127.0.0.1:' + server.address().port; r(); }); });
});
test.after(async function () { server.close(); await cleanup(); await pool.end(); });

async function call(token, method, path, body) {
  var res = await fetch(base + path, { method: method, headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}), body: body ? JSON.stringify(body) : undefined });
  var json = await res.json().catch(function () { return null; });
  if (!res.ok) { var e = new Error((json && json.error && json.error.message) || res.status); e.status = res.status; throw e; }
  return json;
}

test('signing in for practice: the till knows, and so does every request it makes', async function () {
  var real = await call(null, 'POST', '/api/pos/login', { pin: PIN });
  assert.equal(real.practice, false);
  realToken = real.token;
  var p = await call(null, 'POST', '/api/pos/login', { pin: PIN, practice: true });
  assert.equal(p.practice, true);
  practiceToken = p.token;
  assert.equal((await call(practiceToken, 'GET', '/api/pos/access')).practice, true);
  assert.equal((await call(realToken, 'GET', '/api/pos/access')).practice, false);
  await assert.rejects(call(null, 'POST', '/api/pos/login', { pin: PIN, practice: true, app: 'kds' }), /till only/);
});

test('a practice shift is kept apart from the real one, and the kitchen sees it marked', async function () {
  // The same person has a real drawer open and a practice one.
  await call(realToken, 'POST', '/api/pos/drawer/open', { startingCash: 50 });
  await call(practiceToken, 'POST', '/api/pos/drawer/open', { startingCash: 200 });
  var realSale = await call(realToken, 'POST', '/api/pos/orders', { items: [{ menuItemId: fish, qty: 1 }], paymentMethod: 'cash', cashTendered: 100 });
  assert.equal(await stockOf(fish), 9);

  var tab = await call(practiceToken, 'POST', '/api/pos/tabs', { label: 'Zqp trainee table', items: [{ menuItemId: fish, qty: 2 }] });
  var sale = await call(practiceToken, 'POST', '/api/pos/orders', { items: [{ menuItemId: fish, qty: 3 }], paymentMethod: 'cash', cashTendered: 300 });
  assert.match(sale.orderNo, /^PRACTICE-ZQP-/);
  assert.equal(await stockOf(fish), 9, 'practice takes nothing off the real stock');

  // The real business sees only the real sale and the real drawer.
  assert.equal(await count('restaurant_orders'), 1);
  assert.equal(await count('restaurant_open_tabs'), 0);
  var orders = await require('../src/services/restaurantPos.service').listOrders(admin, company.id, {});
  assert.deepEqual((orders.orders || orders).map(function (o) { return o.id; }), [realSale.id]);
  var drawers = await pos.listDrawerSessions(admin, company.id, {});
  assert.equal(drawers.total, 1);
  assert.equal(drawers.sessions[0].startingCash, 50);
  assert.equal(drawers.sessions[0].cashSales, 100);

  // Practice sees only practice.
  await inPractice(async function () {
    assert.equal(await count('restaurant_orders'), 1);
    assert.equal(await count('restaurant_open_tabs'), 1);
    var d = await pos.listDrawerSessions(admin, company.id, {});
    assert.equal(d.sessions[0].startingCash, 200);
    assert.equal(d.sessions[0].cashSales, 300);
  });

  // The kitchen: the real sale's ticket and both practice ones, practice marked.
  var seen = await mode.run(mode.KITCHEN, function () {
    return pool.query('SELECT practice FROM restaurant_kitchen_tickets WHERE company_id = $1 ORDER BY created_at', [company.id]);
  });
  assert.deepEqual(seen.rows.map(function (r) { return r.practice; }), [false, true, true]);
  assert.equal(await count('restaurant_kitchen_tickets'), 1, 'the OS kitchen reports see the real one only');
  var board = await inPractice(function () { return kitchen.board(practiceToken, { station: 'all' }); });
  assert.ok(board.cooking.every(function (t) { return t.practice === true; }));

  // Refund and count the practice drawer: still apart.
  var line = await inPractice(function () { return pool.query('SELECT id FROM restaurant_order_items WHERE order_id = $1', [sale.id]); });
  await call(practiceToken, 'POST', '/api/pos/refunds/sales/' + sale.id, { items: [{ id: line.rows[0].id, qty: 1 }], method: 'cash', reason: 'Zqp practice refund', managerPin: PIN });
  assert.equal(await count('restaurant_refunds'), 0);
  assert.equal(await inPractice(function () { return count('restaurant_refunds'); }), 1);
  await call(practiceToken, 'POST', '/api/pos/drawer/close', { actualCash: 500 });
  var realDrawer = (await pos.listDrawerSessions(admin, company.id, {})).sessions[0];
  assert.equal(realDrawer.session.status, 'open', 'the real drawer is still open');
  void tab;
});

test('the kitchen screen shows practice tickets marked; a cook working one works it in practice', async function () {
  var screen = (await pool.query("INSERT INTO restaurant_kds_screens (company_id, name, code, token_hash, status) VALUES ($1, 'Zqp pass', 'ZQP1', 'zqp-token-hash', 'active') RETURNING id", [company.id])).rows[0].id;
  var cook = require('jsonwebtoken').sign({ posEmployeeId: cashier, posCompanyId: company.id, kdsScreenId: screen }, require('../src/config').jwt.secret, { expiresIn: '1h' });
  var board = await call(cook, 'GET', '/api/pos/kds?station=all');
  var marks = board.cooking.map(function (t) { return t.practice; }).sort();
  assert.deepEqual(marks, [false, true, true]);
  var tk = board.cooking.find(function (t) { return t.practice; });
  var realActivity = await count('restaurant_activity');
  await call(cook, 'POST', '/api/pos/kds/tickets/' + tk.id + '/done');
  await call(cook, 'POST', '/api/pos/kds/tickets/' + tk.id + '/served');
  assert.equal(await count('restaurant_activity'), realActivity, 'nothing in the real activity log');
  var after = await call(cook, 'GET', '/api/pos/kds?station=all');
  assert.ok(after.recent.some(function (t) { return t.id === tk.id && t.practice; }));
});

test("practice cannot change the restaurant's setup, and sends nothing out", async function () {
  await inPractice(async function () {
    var upd = await pool.query('UPDATE restaurant_menu_items SET price = 1 WHERE id = $1', [fish]);
    assert.equal(upd.rowCount, 0);
    await assert.rejects(pool.query("INSERT INTO restaurant_menu_items (company_id, name, price) VALUES ($1, 'Zqp fake', 1)", [company.id]), /row-level security/);
    await assert.rejects(fetch('https://example.com/'), /Nothing is sent or charged in practice/);
  });
  assert.equal(Number((await pool.query('SELECT price FROM restaurant_menu_items WHERE id = $1', [fish])).rows[0].price), 100);
});

test('clearing practice removes it all and leaves the real business as it was', async function () {
  var before = await practice.summary(admin, company.id);
  assert.equal(before.sales, 1);
  assert.equal(before.tabs, 1);
  await assert.rejects(practice.clear({ can: function (p) { return p === 'restaurant.read'; } }, company.id), /restaurant.manage/);
  var r = await practice.clear(admin, company.id);
  assert.equal(r.sales, 1);
  var after = await practice.summary(admin, company.id);
  assert.deepEqual([after.sales, after.tabs, after.drawers], [0, 0, 0]);
  await inPractice(async function () {
    for (var t of practice.TABLES) assert.equal(await count(t), 0, t);
  });
  assert.equal(await count('restaurant_orders'), 1);
  assert.equal(await count('restaurant_drawer_sessions'), 1);
  assert.equal(await stockOf(fish), 9);
});
