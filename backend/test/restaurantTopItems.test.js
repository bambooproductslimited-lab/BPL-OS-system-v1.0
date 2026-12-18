// Top items from the till (restaurantTopItems.service.js, the reports
// website topitem2): a manager signs in with their PIN; a cashier cannot;
// the sign-in reads the report and opens nothing on the till. The report
// covers completed Thursday-to-Wednesday weeks, by menu category, with each
// category's best sellers by gross sales; sales brought in from Square
// count too. Test data uses the ZQT company code.
var test = require('node:test');
var assert = require('node:assert/strict');
var app = require('../src/app');
var { pool } = require('../src/db/pool');
var topItems = require('../src/services/restaurantTopItems.service');
var pinAuth = require('../src/lib/pinAuth');

var BOSS = '7482', TILL = '7483';
var server, base, company, boss, cashier, fish, beer, odd;

async function cleanup() {
  var cos = (await pool.query("SELECT id FROM companies WHERE code = 'ZQT'")).rows.map(function (r) { return r.id; });
  if (!cos.length) return;
  for (var t of ['restaurant_activity', 'restaurant_order_payments', 'restaurant_orders', 'restaurant_drawer_movements', 'restaurant_drawer_sessions', 'restaurant_kitchen_tickets', 'restaurant_print_jobs']) {
    await pool.query('DELETE FROM ' + t + ' WHERE company_id = ANY($1)', [cos]).catch(function () {});
  }
  await pool.query('DELETE FROM restaurant_till_staff WHERE company_id = ANY($1)', [cos]);
  await pool.query('DELETE FROM restaurant_menu_items WHERE company_id = ANY($1)', [cos]);
  await pool.query("DELETE FROM employees WHERE code LIKE 'ZQT-%'");
  await pool.query('DELETE FROM departments WHERE company_id = ANY($1)', [cos]);
  await pool.query('DELETE FROM companies WHERE id = ANY($1)', [cos]);
}

test.before(async function () {
  await cleanup();
  await pool.query('UPDATE employees SET kiosk_pin_hash = NULL WHERE kiosk_pin_hash = ANY($1)', [[pinAuth.hashPin(BOSS), pinAuth.hashPin(TILL)]]);
  company = (await pool.query("INSERT INTO companies (code, name) VALUES ('ZQT', 'Zqt Grill') RETURNING *")).rows[0];
  var dept = (await pool.query("INSERT INTO departments (code, name, company_id) VALUES ('ZQTF', 'Zqt Floor', $1) RETURNING id", [company.id])).rows[0].id;
  function person(code, first, pin) {
    return pool.query(
      "INSERT INTO employees (code, first_name, last_name, email, department_id, hire_date, status, employment_type, kiosk_pin_hash) VALUES ($1, $2, 'Zqt', $3, $4, current_date, 'active', 'permanent', $5) RETURNING id",
      [code, first, code.toLowerCase() + '@example.com', dept, pinAuth.hashPin(pin)]).then(function (r) { return r.rows[0].id; });
  }
  boss = await person('ZQT-1', 'Akua', BOSS);
  cashier = await person('ZQT-2', 'Kofi', TILL);
  await pool.query("INSERT INTO restaurant_till_staff (company_id, employee_id, role) VALUES ($1, $2, 'manager'), ($1, $3, 'cashier')", [company.id, boss, cashier]);
  fish = (await pool.query("INSERT INTO restaurant_menu_items (company_id, name, category, price, active) VALUES ($1, 'Zqt grilled fish', 'Zqt Kitchen', 100, true) RETURNING id", [company.id])).rows[0].id;
  beer = (await pool.query("INSERT INTO restaurant_menu_items (company_id, name, category, price, active) VALUES ($1, 'Zqt beer', 'Zqt Bar', 20, true) RETURNING id", [company.id])).rows[0].id;
  odd = (await pool.query("INSERT INTO restaurant_menu_items (company_id, name, category, price, active) VALUES ($1, 'Zqt odd thing', '', 5, true) RETURNING id", [company.id])).rows[0].id;
  await new Promise(function (r) { server = app.listen(0, function () { base = 'http://127.0.0.1:' + server.address().port; r(); }); });
});
test.after(async function () { server.close(); await cleanup(); await pool.end(); });

async function call(token, method, path, body) {
  var res = await fetch(base + path, { method: method, headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}), body: body ? JSON.stringify(body) : undefined });
  var json = await res.json().catch(function () { return null; });
  if (!res.ok) { var e = new Error((json && json.error && json.error.message) || res.status); e.status = res.status; throw e; }
  return json;
}

test('weeks run Thursday to Wednesday and end with the last completed one', function () {
  // Thursday 17 Dec 2026, just after midnight in New York (the Square
  // account's clock): the week that just ended is 10–16 Dec.
  var s = topItems.weeksOf(4, 0, new Date('2026-12-17T05:00:00Z'));
  assert.deepEqual(s.weeks[0], { from: '2026-11-19', to: '2026-11-25' });
  assert.deepEqual(s.weeks[3], { from: '2026-12-10', to: '2026-12-16' });
  assert.equal(s.until, '2026-12-17');
  // Wednesday 16 Dec: that week is not over yet.
  assert.equal(topItems.weeksOf(1, 0, new Date('2026-12-16T23:00:00Z')).weeks[0].to, '2026-12-09');
  // 4am on Thursday in Ghana is still Wednesday evening in New York.
  assert.equal(topItems.weeksOf(1, 0, new Date('2026-12-17T04:00:00Z')).weeks[0].to, '2026-12-09');
  assert.equal(topItems.weeksOf(1, 1, new Date('2026-12-17T06:00:00Z')).weeks[0].to, '2026-12-09');
  assert.equal(topItems.weeksOf(1, 0, new Date('2026-12-17T04:00:00Z'), 'UTC').weeks[0].to, '2026-12-16');
});

test('a manager signs in for the report; a cashier cannot, and the sign-in opens nothing on the till', async function () {
  await assert.rejects(call(null, 'POST', '/api/pos/login', { pin: TILL, app: 'reports' }), /Only a manager/);
  var s = await call(null, 'POST', '/api/pos/login', { pin: BOSS, app: 'reports' });
  await assert.rejects(call(s.token, 'GET', '/api/pos/access'), /reports only/);
  await assert.rejects(call(s.token, 'POST', '/api/pos/drawer/open', { startingCash: 10 }), /reports only/);
  await assert.rejects(call(null, 'POST', '/api/pos/login', { pin: BOSS, app: 'reports', practice: true }), /till only/);
  var r = await call(s.token, 'GET', '/api/pos/top-items');
  assert.equal(r.weeks.length, 4);
  assert.equal(r.company.name, 'Zqt Grill');
  // A cashier's till session cannot read it either.
  var till = await call(null, 'POST', '/api/pos/login', { pin: TILL });
  await assert.rejects(call(till.token, 'GET', '/api/pos/top-items'), /Only a manager/);
  await call(s.token, 'POST', '/api/pos/logout', {});
});

test('the report: categories by gross sales, week by week, best sellers first, Square sales counted too', async function () {
  var till = (await call(null, 'POST', '/api/pos/login', { pin: BOSS })).token;
  await call(till, 'POST', '/api/pos/drawer/open', { startingCash: 0 });
  // at: the hour (UTC, Ghana's) it was rung up, noon by default; voided: called off.
  async function sale(items, day, source, at, voided) {
    var o = await call(till, 'POST', '/api/pos/orders', { items: items, paymentMethod: 'cash', cashTendered: 10000 });
    await pool.query("UPDATE restaurant_orders SET created_at = $2::date + make_interval(hours => $4), source = $3, status = $5 WHERE id = $1",
      [o.id, day, source || 'manual', at === undefined ? 12 : at, voided ? 'voided' : 'completed']);
    return o.id;
  }
  var span = topItems.weeksOf(4, 0, new Date());
  var w1 = span.weeks[0].from, w4 = span.weeks[3].to;
  await sale([{ menuItemId: fish, qty: 2 }, { menuItemId: beer, qty: 5 }], w1);
  await sale([{ menuItemId: fish, qty: 1 }, { menuItemId: odd, qty: 1 }], w4);
  await sale([{ menuItemId: beer, qty: 50 }], w4, 'square');           // brought in from Square
  // Days by New York time, as the Square page: 2am in Ghana on the first
  // day is still the evening before there — not in the weeks; 2am on the
  // day after the last is still its last day — week 4.
  await sale([{ menuItemId: beer, qty: 3 }], w1, 'square', 2);
  await sale([{ menuItemId: beer, qty: 2 }], span.until, 'square', 2);
  await sale([{ menuItemId: beer, qty: 30 }], w4, 'square', 12, true);  // called off in Square
  var open = await sale([{ menuItemId: beer, qty: 40 }], w4, 'square');  // a ticket still open (not paid)
  await pool.query("UPDATE restaurant_orders SET square_state = 'OPEN' WHERE id = $1", [open]);
  await sale([{ menuItemId: beer, qty: 7 }], span.until);              // this week: not over yet

  var token = (await call(null, 'POST', '/api/pos/login', { pin: BOSS, app: 'reports' })).token;
  var r = await call(token, 'GET', '/api/pos/top-items');
  assert.deepEqual(r.categories.map(function (c) { return c.name; }), ['Zqt Bar', 'Zqt Kitchen', 'Uncategorized']);
  var kitchen = r.categories[1], bar = r.categories[0];
  assert.deepEqual(kitchen.weeks.map(function (w) { return w.gross; }), [200, 0, 0, 100]);
  assert.equal(kitchen.gross, 300);
  assert.deepEqual(kitchen.top, [{ rank: 1, name: 'Zqt grilled fish', qty: 3, gross: 300 }]);
  assert.deepEqual(bar.weeks.map(function (w) { return w.gross; }), [100, 0, 0, 1040], 'the Square sales count by New York days; this week\'s, not over, does not');
  assert.deepEqual(bar.top, [{ rank: 1, name: 'Zqt beer', qty: 57, gross: 1140 }]);
  assert.equal(kitchen.weeks[0].discountPct, 0);
  assert.equal(kitchen.weeks[3].change, null, 'no change on a week with no sales');
  assert.deepEqual(r.totals.map(function (w) { return w.gross; }), [300, 0, 0, 1145]);
  assert.equal(r.gross, 1445);

  // Further back: only the sale rung up on the evening before week 1 (New York time).
  var before = await call(token, 'GET', '/api/pos/top-items?back=4');
  assert.deepEqual(before.categories.map(function (c) { return [c.name, c.gross]; }), [['Zqt Bar', 60]]);
  assert.equal(before.weeks[3].to < r.weeks[0].from, true);
});

test('categories are named as on the Square page', function () {
  var n = topItems.nameOf;
  assert.deepEqual(n('吧台 Bar'), { raw: '吧台 Bar', page: 'bar', en: 'Bar', zh: '吧台' });
  assert.deepEqual(n('中式 Chinese Ktn'), { raw: '中式 Chinese Ktn', page: 'chinese', en: 'Chinese Kitchen', zh: '中式厨房' });
  assert.equal(n('广东 Chinese Ktn').page, 'guangdong-chinese');
  assert.equal(n('Featured Dish').zh, '特色菜');
  assert.deepEqual([n(null).page, n('').page, n('General').page], ['uncategorized', 'uncategorized', 'uncategorized']);
  // Bamboo Garden's page names its kitchens' sections its own way.
  assert.equal(n('中式 Chinese Ktn', 'BGN').page, 'chinese-ktn');
  assert.equal(n('泰式 Thai Ktn', 'BGN').page, 'thai-ktn');
  assert.equal(n('吧台 Bar', 'BGN').page, 'bar');
  assert.equal(n('中式 Chinese Ktn', 'SBR').page, 'chinese');
  assert.deepEqual(n('越南 Vietnam Ktn'), { raw: '越南 Vietnam Ktn', page: 'vietnam-kitchen', en: 'Vietnam Kitchen', zh: '越南' });
  // The live system's codes stand for the same restaurants ('SB' is Star Bar).
  var c = topItems.canonOf;
  assert.deepEqual([c('SB'), c('SBR'), c('BG1'), c('BGN'), c('XX', 'Bamboo Garden'), c('ZQT')], ['SBR', 'SBR', 'BGN', 'BGN', 'BGN', 'ZQT']);
});

test('the website reads it open, like the Square page, for the restaurants listed only', async function () {
  await assert.rejects(call(null, 'GET', '/api/pos/top-items/public/ZQT'), /no such report/);
  require('../src/config').reportPublicCompanies.push('ZQT');
  var r = await call(null, 'GET', '/api/pos/top-items/public/zqt');
  assert.equal(r.company.code, 'ZQT');
  assert.deepEqual(r.categories.map(function (c) { return c.page; }), ['zqt-bar', 'zqt-kitchen', 'uncategorized']);
  assert.deepEqual(r.sections, ['uncategorized', 'zqt-bar', 'zqt-kitchen']);
  assert.equal(r.categories[2].zh, '未分类');
  await assert.rejects(call(null, 'GET', '/api/pos/top-items/public/NOPE'), /no such report/);
});

test("the till's own sales are voided as tests in one go, up to the last one shown; Square's are not touched", async function () {
  var pos = require('../src/services/restaurantPos.service');
  var { buildContext } = require('../src/services/context.service');
  var kelvin = await buildContext((await pool.query("SELECT id FROM users WHERE email = 'kelvin.duho@bplghana.com'")).rows[0].id);
  var alice = await buildContext((await pool.query("SELECT id FROM users WHERE email = 'alice.kamau@bplghana.com'")).rows[0].id);
  await assert.rejects(pos.tillSales(alice, company.id), /restaurant.manage/);
  var seen = await pos.tillSales(kelvin, company.id);
  var tillCount = (await pool.query("SELECT count(*)::int AS n FROM restaurant_orders WHERE company_id = $1 AND source <> 'square' AND status = 'completed'", [company.id])).rows[0].n;
  assert.equal(seen.count, tillCount);
  assert.ok(seen.count > 0 && seen.total > 0);
  var squareBefore = (await pool.query("SELECT count(*)::int AS n FROM restaurant_orders WHERE company_id = $1 AND source = 'square' AND status = 'completed'", [company.id])).rows[0].n;
  // A sale rung up after the list was shown is kept.
  var later = (await pool.query("SELECT id FROM restaurant_orders WHERE company_id = $1 AND source <> 'square' AND status = 'completed' ORDER BY created_at DESC LIMIT 1", [company.id])).rows[0].id;
  await pool.query("UPDATE restaurant_orders SET created_at = $2::timestamptz + interval '1 minute' WHERE id = $1", [later, seen.last]);
  var r = await pos.voidTillSales(kelvin, company.id, seen.last);
  assert.equal(r.voided, seen.count - 1);
  assert.equal((await pos.tillSales(kelvin, company.id)).count, 1);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM restaurant_orders WHERE company_id = $1 AND source = 'square' AND status = 'completed'", [company.id])).rows[0].n, squareBefore);
  assert.ok((await pool.query("SELECT 1 FROM audit_logs WHERE action = 'restaurant.orders.void_till' AND entity_id = $1", [company.id])).rows[0]);
});
