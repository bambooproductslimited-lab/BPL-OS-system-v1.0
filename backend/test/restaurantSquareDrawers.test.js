// Square's drawer reports (cash drawer shifts) come in with the Square
// import: Square's own figures, the names of who opened and counted each,
// the paid in/out lines; a later import does not fetch a counted shift
// again; and they show in the till's drawer list and the restaurant's
// drawer view, beside the till's own. A fake Square client stands in for
// the real API. Test data uses the ZQD company code.
process.env.SQUARE_ACCESS_TOKEN_ZQD = 'fake-token-for-tests';
var test = require('node:test');
var assert = require('node:assert/strict');
var { pool } = require('../src/db/pool');
var imp = require('../src/services/restaurantSquareImport.service');
var pos = require('../src/services/restaurantPos.service');
var { buildContext } = require('../src/services/context.service');

var kelvin, company, detailCalls = 0;
function m(n) { return { amount: Math.round(n * 100), currency: 'GHS' }; }
var SHIFTS = [
  { id: 'ZQD-SHIFT-1', state: 'CLOSED', opened_at: '2021-04-01T08:00:00Z', ended_at: '2021-04-01T17:00:00Z', closed_at: '2021-04-01T17:05:00Z', description: 'Zqd day shift',
    opened_cash_money: m(200), cash_payment_money: m(850.5), cash_refunds_money: m(20), cash_paid_in_money: m(50), cash_paid_out_money: m(30),
    expected_cash_money: m(1050.5), closed_cash_money: m(1040.5), device: { name: 'Zqd iPad' },
    opening_team_member_id: 'ZQD-TM-1', closing_team_member_id: 'ZQD-TM-2' },
  { id: 'ZQD-SHIFT-2', state: 'ENDED', opened_at: '2021-04-02T08:00:00Z', ended_at: '2021-04-02T17:00:00Z',
    opened_cash_money: m(100), cash_payment_money: m(300), expected_cash_money: m(400), opening_team_member_id: 'ZQD-TM-1' }
];
var EVENTS = {
  'ZQD-SHIFT-1': [
    { id: 'E1', event_type: 'PAID_IN', event_money: m(50), created_at: '2021-04-01T09:00:00Z', description: 'Zqd float top-up', team_member_id: 'ZQD-TM-2' },
    { id: 'E2', event_type: 'PAID_OUT', event_money: m(30), created_at: '2021-04-01T12:00:00Z', description: 'Zqd ice', team_member_id: 'ZQD-TM-1' },
    { id: 'E3', event_type: 'NO_SALE', created_at: '2021-04-01T13:00:00Z' },
    { id: 'E4', event_type: 'CASH_TENDER_PAYMENT', event_money: m(10), created_at: '2021-04-01T14:00:00Z' }
  ]
};
function fakeClient() {
  return {
    listLocations: async function () { return [{ id: 'ZQD-LOC' }]; },
    listAllCatalogItems: async function () { return []; },
    searchOrdersPage: async function () { return { orders: [], cursor: null }; },
    listTeamMembers: async function () { return [{ id: 'ZQD-TM-1', given_name: 'Zqd', family_name: 'Ama' }, { id: 'ZQD-TM-2', given_name: 'Zqd', family_name: 'Kofi' }]; },
    listCashDrawerShifts: async function (loc, begin) {
      assert.equal(loc, 'ZQD-LOC');
      return SHIFTS.filter(function (s) { return new Date(s.opened_at) >= new Date(begin); }).map(function (s) { return { id: s.id, state: s.state, opened_at: s.opened_at }; });
    },
    getCashDrawerShift: async function (loc, id) { detailCalls++; return Object.assign({}, SHIFTS.find(function (s) { return s.id === id; })); },
    listCashDrawerShiftEvents: async function (loc, id) { return EVENTS[id] || []; }
  };
}
async function cleanup() {
  if (!company) return;
  await pool.query('DELETE FROM restaurant_square_drawers WHERE company_id = $1', [company.id]);
  await pool.query('DELETE FROM restaurant_import_jobs WHERE company_id = $1', [company.id]);
  await pool.query("DELETE FROM employees WHERE code = 'ZQD-SQIMPORT'");
  await pool.query('DELETE FROM departments WHERE company_id = $1', [company.id]);
  await pool.query('DELETE FROM companies WHERE id = $1', [company.id]);
}
test.before(async function () {
  await pool.query("DELETE FROM companies WHERE code = 'ZQD'");
  kelvin = await buildContext((await pool.query("SELECT id FROM users WHERE email = 'kelvin.duho@bplghana.com'")).rows[0].id);
  company = (await pool.query("INSERT INTO companies (code, name) VALUES ('ZQD', 'Zqd Grill') RETURNING *")).rows[0];
  await pool.query("INSERT INTO departments (code, name, company_id) VALUES ('ZQDK', 'Zqd Kitchen', $1)", [company.id]);
});
test.after(async function () { imp.setClientFactoryForTests(null); await cleanup(); await pool.end(); });

test("Square's drawer reports are imported with their figures, names and paid in/out", async function () {
  imp.setClientFactoryForTests(fakeClient);
  await imp.startImport(kelvin, company.id, { wait: true });
  var job = await imp.jobStatus(kelvin, company.id);
  assert.equal(job.status, 'done', job.message || JSON.stringify(job.errors));
  assert.deepEqual(job.drawers, { imported: 2, skipped: 0 });

  var h = await pos.drawerHistory(company.id, { from: '2021-04-01', to: '2021-04-02' });
  assert.equal(h.drawers.length, 2);
  var open = h.drawers[0], day = h.drawers[1];
  assert.equal(open.source, 'square');
  assert.equal(open.session.status, 'open'); // ended on Square, cash not counted
  assert.equal(open.actual, null);
  assert.equal(day.cashierName, 'Zqd Ama');
  assert.equal(day.closedBy, 'Zqd Kofi');
  assert.equal(day.deviceName, 'Zqd iPad');
  assert.equal(day.startingCash, 200);
  assert.equal(day.cashSales, 850.5);
  assert.equal(day.cashRefunds, 20);
  assert.equal(day.netPaidInOut, 20);
  assert.equal(day.expected, 1050.5);
  assert.equal(day.actual, 1040.5);
  assert.equal(day.difference, -10);
  assert.equal(day.noSales, 1);
  assert.deepEqual(day.movements.map(function (x) { return [x.direction, x.amount, x.note]; }), [['in', 50, 'Zqd float top-up · Zqd Kofi'], ['out', 30, 'Zqd ice · Zqd Ama']]);
  assert.equal(h.totals.short, -10);
  assert.equal(h.totals.cashSales, 1150.5);

  // The restaurant's drawer view lists them too, and opens one.
  var list = await pos.listDrawerSessions(kelvin, company.id, { limit: 10 });
  assert.equal(list.total, 2);
  assert.equal(list.sessions[1].session.id, day.session.id);
  var one = await pos.getDrawerSession(kelvin, day.session.id);
  assert.equal(one.expected, 1050.5);
});

test('a later import does not fetch a counted shift again, and updates one counted since', async function () {
  detailCalls = 0;
  SHIFTS[1].state = 'CLOSED'; SHIFTS[1].closed_cash_money = m(400); SHIFTS[1].closing_team_member_id = 'ZQD-TM-2';
  await imp.startImport(kelvin, company.id, { wait: true });
  assert.equal(detailCalls, 1); // only the shift that was still open
  var h = await pos.drawerHistory(company.id, { from: '2021-04-02', to: '2021-04-02' });
  assert.equal(h.drawers[0].session.status, 'closed');
  assert.equal(h.drawers[0].difference, 0);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM restaurant_square_drawers WHERE company_id = $1', [company.id])).rows[0].n, 2);
});

test("removing the till's own drawers keeps Square's drawer reports", async function () {
  var dept = (await pool.query("SELECT id FROM departments WHERE code = 'ZQDK'")).rows[0].id;
  var emp = (await pool.query("INSERT INTO employees (code, first_name, last_name, email, department_id, hire_date, status, employment_type) VALUES ('ZQD-TILL', 'Zqd', 'Till', 'zqd-till@example.com', $1, current_date, 'active', 'permanent') RETURNING id", [dept])).rows[0].id;
  try {
    var s = (await pool.query("INSERT INTO restaurant_drawer_sessions (company_id, cashier_id, opened_at, closed_at, starting_cash, closing_actual_cash, status) VALUES ($1, $2, '2021-04-03T08:00:00Z', '2021-04-03T17:00:00Z', 100, 100, 'closed') RETURNING id", [company.id, emp])).rows[0];
    await pool.query("INSERT INTO restaurant_drawer_movements (session_id, direction, amount, note) VALUES ($1, 'in', 5, 'Zqd test')", [s.id]);
    var before = await pos.listDrawerSessions(kelvin, company.id, { limit: 10 });
    assert.equal(before.total, 3);
    assert.equal(before.tillCount, 1);

    assert.deepEqual(await pos.removeTillDrawers(kelvin, company.id), { removed: 1 });
    var list = await pos.listDrawerSessions(kelvin, company.id, { limit: 10 });
    assert.equal(list.total, 2);
    assert.equal(list.tillCount, 0);
    assert.ok(list.sessions.every(function (x) { return x.source === 'square'; }));
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM restaurant_drawer_movements WHERE session_id = $1', [s.id])).rows[0].n, 0);
    // Only managers may do it.
    var noRole = { can: function () { return false; } };
    await assert.rejects(pos.removeTillDrawers(noRole, company.id), /restaurant.manage/);
  } finally {
    await pool.query('DELETE FROM restaurant_drawer_sessions WHERE cashier_id = $1', [emp]);
    await pool.query('DELETE FROM employees WHERE id = $1', [emp]);
  }
});

test('a counted drawer saved without names is read again, and staff missing from the team list are looked up', async function () {
  await pool.query("UPDATE restaurant_square_drawers SET opened_by = '', closed_by = '' WHERE company_id = $1 AND external_id = 'ZQD-SHIFT-1'", [company.id]);
  var looked = [];
  imp.setClientFactoryForTests(function () {
    var c = fakeClient();
    c.listTeamMembers = async function () { return [{ id: 'ZQD-TM-1', given_name: 'Zqd', family_name: 'Ama' }]; };
    c.getTeamMember = async function (id) { looked.push(id); return id === 'ZQD-TM-2' ? { id: id, given_name: 'Zqd', family_name: 'Kofi' } : null; };
    return c;
  });
  detailCalls = 0;
  await imp.startImport(kelvin, company.id, { wait: true });
  assert.equal(detailCalls, 1); // only the unnamed one; the other is counted and named
  assert.deepEqual(looked, ['ZQD-TM-2']); // once, though it appears twice
  var h = await pos.drawerHistory(company.id, { from: '2021-04-01', to: '2021-04-01' });
  assert.equal(h.drawers[0].cashierName, 'Zqd Ama');
  assert.equal(h.drawers[0].closedBy, 'Zqd Kofi');
});
