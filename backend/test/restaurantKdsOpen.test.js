// The kitchen screen with no code or PIN (restaurantPos.openKds): open by
// the restaurant's code, for the restaurants listed in KDS_OPEN_COMPANIES;
// it reaches the kitchen screen's calls only. Fake Zko data, cleaned up.
process.env.KDS_OPEN_COMPANIES = 'ZKO';
var test = require('node:test');
var assert = require('node:assert/strict');
var { pool } = require('../src/db/pool');
var pos = require('../src/services/restaurantPos.service');
var kitchen = require('../src/services/restaurantKitchen.service');
var screens = require('../src/services/restaurantKdsScreens.service');

var IP = '10.9.7.95';
var company, other, st = {}, ticketId, itemId;

async function cleanup() {
  var cos = (await pool.query("SELECT id FROM companies WHERE code IN ('ZKO', 'ZKX')")).rows.map(function (r) { return r.id; });
  if (cos.length) {
    for (var q of ['DELETE FROM restaurant_kitchen_tickets WHERE company_id = ANY($1)', 'DELETE FROM restaurant_kds_screens WHERE company_id = ANY($1)',
      'DELETE FROM restaurant_kds_stations WHERE company_id = ANY($1)', 'DELETE FROM restaurant_till_settings WHERE company_id = ANY($1)',
      'DELETE FROM restaurant_activity WHERE company_id = ANY($1)']) {
      try { await pool.query(q, [cos]); } catch (e) { if (e.code !== '42P01') throw e; }
    }
    await pool.query('DELETE FROM companies WHERE id = ANY($1)', [cos]);
  }
  await pool.query("DELETE FROM restaurant_kds_screens WHERE status = 'waiting' AND device LIKE 'Zko%'");
}

test.before(async function () {
  await cleanup();
  company = (await pool.query("INSERT INTO companies (code, name) VALUES ('ZKO', 'Zko Open Kitchen') RETURNING *")).rows[0];
  other = (await pool.query("INSERT INTO companies (code, name) VALUES ('ZKX', 'Zkx Closed Kitchen') RETURNING *")).rows[0];
  st.kitchen = (await pool.query("INSERT INTO restaurant_kds_stations (company_id, name, categories, everything_else, sort_order) VALUES ($1, 'Zko Kitchen', '{}', true, 0) RETURNING id", [company.id])).rows[0].id;
  st.grill = (await pool.query("INSERT INTO restaurant_kds_stations (company_id, name, categories, everything_else, sort_order) VALUES ($1, 'Zko Grill', '{\"Zko Grill\"}', false, 1) RETURNING id", [company.id])).rows[0].id;
  ticketId = (await pool.query(
    "INSERT INTO restaurant_kitchen_tickets (company_id, number, label, table_name, status, fulfillment) VALUES ($1, 1, '', 'Zko T1', 'cooking', 'dine_in') RETURNING id", [company.id])).rows[0].id;
  itemId = (await pool.query("INSERT INTO restaurant_kitchen_items (ticket_id, station_id, name, category, qty, status) VALUES ($1, $2, 'Zko stew', 'Zko Mains', 1, 'cooking') RETURNING id", [ticketId, st.kitchen])).rows[0].id;
  await pool.query("INSERT INTO restaurant_kitchen_items (ticket_id, station_id, name, category, qty, status) VALUES ($1, $2, 'Zko kebab', 'Zko Grill', 1, 'cooking')", [ticketId, st.grill]);
});
test.after(async function () { await cleanup(); await pool.end(); });

test('opens by the restaurant\'s code with no PIN; every station, or one picked', async function () {
  var s = await pos.openKds('zko');
  assert.ok(s.token);
  assert.equal(s.companyCode, 'ZKO');
  assert.equal(s.screen, undefined);
  var board = await kitchen.board(s.token, {});
  assert.equal(board.station, 'all');
  assert.equal(board.cooking.length, 1);
  assert.equal(board.stations.length, 2);
  var grill = await kitchen.board(s.token, { station: st.grill });
  assert.deepEqual(grill.cooking[0].items.map(function (i) { return i.name; }), ['Zko kebab']);
  // A dish done from the open screen: in the activity log as the kitchen screen's, nobody's.
  await kitchen.setItemDone(s.token, itemId, true);
  var log = (await pool.query("SELECT employee_id FROM restaurant_activity WHERE company_id = $1 AND action = 'kds.dish_done'", [company.id])).rows;
  assert.equal(log.length, 1);
  assert.equal(log[0].employee_id, null);
});

test('only the restaurants listed; an unknown code is refused', async function () {
  await assert.rejects(pos.openKds('ZKX'), function (e) { return e.code === 'notfound'; });
  await assert.rejects(pos.openKds('NOPE'), function (e) { return e.code === 'notfound'; });
  await assert.rejects(pos.openKds(''), function (e) { return e.code === 'notfound'; });
});

test('a tablet a manager set up keeps its station; another restaurant\'s screen does not count', async function () {
  var hello = await screens.hello(null, IP, 'Zko tablet');
  await screens.claim(company.id, { id: null, first_name: 'Zko', last_name: 'Manager' }, { code: hello.code, name: 'Zko grill screen', stationId: st.grill });
  var s = await pos.openKds('ZKO', hello.screenToken);
  assert.equal(s.screen.stationId, st.grill);
  assert.equal((await kitchen.board(s.token, {})).station, st.grill);
  var stranger = await screens.hello(null, IP, 'Zko stranger');
  assert.equal((await pos.openKds('ZKO', stranger.screenToken)).screen, undefined, 'a screen nobody set up opens every station');
});

test('through the API: the kitchen screen\'s calls only', async function () {
  var app = require('../src/app');
  var server = await new Promise(function (r) { var s = app.listen(0, function () { r(s); }); });
  try {
    var base = 'http://127.0.0.1:' + server.address().port + '/api/pos';
    var res = await fetch(base + '/kds/open', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: 'ZKO' }) });
    assert.equal(res.status, 200);
    var auth = { Authorization: 'Bearer ' + (await res.json()).token };
    assert.equal((await fetch(base + '/kds', { headers: auth })).status, 200);
    assert.equal((await fetch(base + '/access', { headers: auth })).status, 403, 'not the till');
    assert.equal((await fetch(base + '/menu', { headers: auth })).status, 403, 'not the menu');
    assert.equal((await fetch(base + '/kds/open', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: 'ZKX' }) })).status, 404);
  } finally { await new Promise(function (r) { server.close(r); }); }
});
