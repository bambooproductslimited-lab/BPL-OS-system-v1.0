/*
 * Poki: one unit's file (GET /api/poki/units/:id/file) — the unit and who
 * is in it, its bookings, every bill raised for it and what the tenants owe
 * (Poki's own bills for it while empty are not owed), the charges that
 * repeat, its meters with their last readings, and its repairs. Made-up
 * data marked UFTEST, in 2037.
 */
var test = require('node:test');
var assert = require('node:assert/strict');
var app = require('../src/app');
var { pool } = require('../src/db/pool');
var billing = require('../src/services/pokiBilling.service');
var uf = require('../src/services/pokiUnitFile.service');
var { buildContext } = require('../src/services/context.service');

var MARK = 'UFTEST';
var server, base, token, kelvin, prop, let1, empty1, booking;

async function call(method, path, body) {
  var opts = { method: method, headers: { Authorization: 'Bearer ' + token } };
  if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  var res = await fetch(base + path, opts);
  return { status: res.status, body: await res.json().catch(function () { return null; }) };
}
var UNIT_INVOICES = "SELECT id FROM invoices WHERE poki_unit_id IN (SELECT id FROM poki_units WHERE code LIKE '" + MARK + "%') " +
  "OR poki_booking_id IN (SELECT id FROM poki_bookings WHERE notes LIKE '%" + MARK + "%')";

test.before(async function () {
  server = app.listen(0);
  await new Promise(function (r) { server.on('listening', r); });
  base = 'http://127.0.0.1:' + server.address().port;
  token = (await (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'kelvin.duho@bplghana.com', password: 'bamboo123' }) })).json()).token;
  kelvin = await buildContext((await pool.query("SELECT id FROM users WHERE email = 'kelvin.duho@bplghana.com'")).rows[0].id);
  prop = (await call('POST', '/api/poki/properties', { name: MARK + ' Court', code: MARK + 'C', address: '3 Test Road' })).body;
  let1 = (await call('POST', '/api/poki/units', { propertyId: prop.id, code: MARK + '-L1', name: 'Shop L1', unitType: 'shop', baseRent: 1200, currency: 'GHS', utilityMode: 'metered' })).body;
  empty1 = (await call('POST', '/api/poki/units', { propertyId: prop.id, code: MARK + '-E1', name: 'Shop E1', unitType: 'shop', baseRent: 900, currency: 'GHS', utilityMode: 'metered' })).body;
  var tenant = (await call('POST', '/api/poki/tenants', { name: MARK + ' Tenant', email: 'uftest@example.com', phone: '0200000003' })).body;
  var b = await call('POST', '/api/poki/bookings', { unitId: let1.id, tenantId: tenant.id, startDate: '2037-01-01', durationMonths: 12, durationDays: 0, depositAmount: 0, status: 'active', notes: MARK });
  assert.equal(b.status, 201, JSON.stringify(b.body));
  booking = b.body;
});
test.after(async function () {
  if (server) server.close();
  await pool.query("DELETE FROM poki_maintenance_requests WHERE unit_id IN (SELECT id FROM poki_units WHERE code LIKE '" + MARK + "%')");
  await pool.query("DELETE FROM document_line_items WHERE document_type = 'invoice' AND document_id IN (" + UNIT_INVOICES + ')');
  await pool.query('DELETE FROM payments WHERE invoice_id IN (' + UNIT_INVOICES + ')');
  await pool.query('DELETE FROM poki_meter_readings WHERE meter_id IN (SELECT id FROM poki_meters WHERE unit_id IN (SELECT id FROM poki_units WHERE code LIKE \'' + MARK + '%\'))');
  await pool.query('DELETE FROM invoices WHERE id IN (' + UNIT_INVOICES + ')');
  await pool.query("DELETE FROM poki_meters WHERE unit_id IN (SELECT id FROM poki_units WHERE code LIKE '" + MARK + "%')");
  await pool.query("DELETE FROM poki_bookings WHERE notes LIKE '%" + MARK + "%'");
  await pool.query("DELETE FROM poki_units WHERE code LIKE '" + MARK + "%'");
  await pool.query("DELETE FROM poki_tenants WHERE customer_id IN (SELECT id FROM customers WHERE name LIKE '%" + MARK + "%')");
  await pool.query("DELETE FROM customers WHERE name LIKE '%" + MARK + "%'");
  await pool.query("DELETE FROM poki_properties WHERE name LIKE '%" + MARK + "%'");
  await pool.end();
});

test('a let unit\'s file: who is in it, its bills and what is owed, its meters and repairs', async function () {
  var meter = await billing.createMeter(kelvin, { unitId: let1.id, utilityType: 'electricity', measureUnit: 'kWh', rate: 2, meterNumber: 'UF-001' });
  var rd = await billing.recordReading(kelvin, { meterId: meter.id, periodStart: '2037-01-01', periodEnd: '2037-01-31', previousReading: 100, currentReading: 160 });
  await billing.billReadings(kelvin, { readingIds: [rd.id] });
  await billing.createRequest(kelvin, { unitId: let1.id, title: MARK + ' Leaking tap', category: 'plumbing', priority: 'high' });

  var r = await call('GET', '/api/poki/units/' + let1.id + '/file');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  var f = r.body;
  assert.deepEqual([f.unit.code, f.unit.status, f.unit.tenantName], [MARK + '-L1', 'occupied', MARK + ' Tenant']);
  assert.deepEqual(f.bookings.map(function (b) { return b.id; }), [booking.id]);
  assert.ok(f.invoices.length >= 2, 'the rent and the electricity bill');
  assert.ok(f.invoices.every(function (i) { return i.unitCode === MARK + '-L1'; }), 'only this unit\'s bills');
  var owed = f.invoices.filter(function (i) { return i.status !== 'paid' && i.status !== 'void'; }).reduce(function (t, i) { return t + i.balanceDue; }, 0);
  assert.equal(f.money.owed.GHS, owed);
  assert.deepEqual([f.meters.length, f.meters[0].meterNumber, f.meters[0].readings.length, f.meters[0].readings[0].currentReading], [1, 'UF-001', 1, 160]);
  assert.deepEqual([f.repairs.length, f.openRepairs], [1, 1]);

  // The bills list filtered by unit, as the file reads it.
  var byUnit = await call('GET', '/api/poki/invoices?unitId=' + let1.id);
  assert.deepEqual(byUnit.body.map(function (i) { return i.id; }).sort(), f.invoices.map(function (i) { return i.id; }).sort());
});

test('an empty unit\'s file: its bills to Poki itself are a cost, not money owed', async function () {
  var meter = await billing.createMeter(kelvin, { unitId: empty1.id, utilityType: 'water', measureUnit: 'm3', rate: 10 });
  var rd = await billing.recordReading(kelvin, { meterId: meter.id, periodStart: '2037-01-01', periodEnd: '2037-01-31', previousReading: 0, currentReading: 5 });
  await billing.billReadings(kelvin, { readingIds: [rd.id] });
  var f = await uf.unitFile(kelvin, empty1.id);
  assert.equal(f.unit.status, 'vacant');
  assert.equal(f.invoices.length, 1);
  assert.equal(f.invoices[0].ownAccount, true);
  assert.deepEqual([f.money.owed, f.money.overdueCount], [{}, 0], 'Poki owes itself nothing');
  assert.deepEqual([f.bookings.length, f.repairs.length, f.openRepairs], [0, 0, 0]);
});

test('no such unit, or no right to see Poki: refused', async function () {
  assert.equal((await call('GET', '/api/poki/units/00000000-0000-0000-0000-000000000000/file')).status, 404);
  await assert.rejects(uf.unitFile({ can: function () { return false; }, employee: kelvin.employee }, let1.id), function (e) { return e.code === 'forbidden'; });
});
