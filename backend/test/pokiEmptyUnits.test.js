/*
 * Poki: empty units billed to Poki itself — a meter reading, a share of a
 * shared building bill, the service charge (CAM) — and a bill raised by
 * mistake deleted, with what it billed going back to not billed. Test data
 * is marked ETEST, in 2036.
 */
var test = require('node:test');
var assert = require('node:assert/strict');
var app = require('../src/app');
var { pool } = require('../src/db/pool');
var billing = require('../src/services/pokiBilling.service');
var invoices = require('../src/services/pokiInvoices.service');
var recurring = require('../src/services/pokiRecurring.service');
var { buildContext } = require('../src/services/context.service');

var MARK = 'ETEST';
var server, base, token, kelvin, booking, unitA, unitB, prop, hadOwn, pokiName;

async function call(method, path, body) {
  var opts = { method: method, headers: { Authorization: 'Bearer ' + token } };
  if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  var res = await fetch(base + path, opts);
  return { status: res.status, body: await res.json().catch(function () { return null; }) };
}
async function invoice(id) { return (await pool.query('SELECT * FROM invoices WHERE id = $1', [id])).rows[0]; }
async function ownId() { return (await pool.query("SELECT own_customer_id FROM companies WHERE code = 'PKI'")).rows[0].own_customer_id; }
var UNIT_INVOICES = "SELECT id FROM invoices WHERE poki_unit_id IN (SELECT id FROM poki_units WHERE code LIKE '" + MARK + "%') " +
  "OR poki_booking_id IN (SELECT id FROM poki_bookings WHERE notes LIKE '%" + MARK + "%')";

test.before(async function () {
  server = app.listen(0);
  await new Promise(function (r) { server.on('listening', r); });
  base = 'http://127.0.0.1:' + server.address().port;
  token = (await (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'kelvin.duho@bplghana.com', password: 'bamboo123' }) })).json()).token;
  kelvin = await buildContext((await pool.query("SELECT id FROM users WHERE email = 'kelvin.duho@bplghana.com'")).rows[0].id);
  hadOwn = await ownId();
  pokiName = (await pool.query("SELECT name FROM companies WHERE code = 'PKI'")).rows[0].name;
  prop = (await call('POST', '/api/poki/properties', { name: MARK + ' Plaza', code: MARK + 'P', address: '2 Test Road' })).body;
  unitA = (await call('POST', '/api/poki/units', { propertyId: prop.id, code: MARK + '-A1', name: 'Shop A1', unitType: 'shop', baseRent: 1500, currency: 'GHS', utilityMode: 'apportioned' })).body;
  unitB = (await call('POST', '/api/poki/units', { propertyId: prop.id, code: MARK + '-B2', name: 'Shop B2', unitType: 'shop', baseRent: 1500, currency: 'GHS', utilityMode: 'apportioned' })).body;
  var tenant = (await call('POST', '/api/poki/tenants', { name: MARK + ' Tenant', email: 'etest@example.com', phone: '0200000002' })).body;
  var b = await call('POST', '/api/poki/bookings', { unitId: unitA.id, tenantId: tenant.id, startDate: '2036-01-01', durationMonths: 6, durationDays: 0, depositAmount: 0, status: 'active', notes: MARK });
  assert.equal(b.status, 201, JSON.stringify(b.body));
  booking = b.body;
});
test.after(async function () {
  if (server) server.close();
  await pool.query("DELETE FROM document_line_items WHERE document_type = 'invoice' AND document_id IN (" + UNIT_INVOICES + ')');
  await pool.query('DELETE FROM payments WHERE invoice_id IN (' + UNIT_INVOICES + ')');
  await pool.query('DELETE FROM invoices WHERE id IN (' + UNIT_INVOICES + ')');
  await pool.query("DELETE FROM poki_master_bills WHERE property_id IN (SELECT id FROM poki_properties WHERE name LIKE '%" + MARK + "%')");
  await pool.query("DELETE FROM poki_bookings WHERE notes LIKE '%" + MARK + "%'");
  await pool.query("DELETE FROM poki_units WHERE code LIKE '" + MARK + "%'");
  await pool.query("DELETE FROM poki_tenants WHERE customer_id IN (SELECT id FROM customers WHERE name LIKE '%" + MARK + "%')");
  await pool.query("DELETE FROM customers WHERE name LIKE '%" + MARK + "%'");
  await pool.query("DELETE FROM poki_properties WHERE name LIKE '%" + MARK + "%'");
  if (!hadOwn) {
    var made = await ownId();
    await pool.query("UPDATE companies SET own_customer_id = NULL WHERE code = 'PKI'");
    if (made) await pool.query('DELETE FROM customers WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM invoices WHERE customer_id = $1)', [made]);
  }
  await pool.end();
});

test('an empty unit\'s meter reading is billed to Poki itself, and kept out of what tenants owe', async function () {
  var meter = await billing.createMeter(kelvin, { unitId: unitB.id, utilityType: 'electricity', measureUnit: 'kWh', rate: 2 });
  var reading = await billing.recordReading(kelvin, { meterId: meter.id, periodStart: '2036-02-01', periodEnd: '2036-02-28', previousReading: 0, currentReading: 100 });
  var pre = await billing.previewReadingsBill(kelvin, { readingIds: [reading.id] });
  assert.equal(pre.groups.length, 1);
  assert.deepEqual([pre.groups[0].emptyUnit, pre.groups[0].tenantName, pre.groups[0].unitCode], [true, pokiName, MARK + '-B2']);
  assert.deepEqual(pre.skippedUnits, [], 'nothing left out any more');

  var billed = await billing.billReadings(kelvin, { readingIds: [reading.id] });
  assert.equal(billed.created, 1);
  assert.equal(billed.invoices[0].emptyUnit, true);
  var inv = await invoice(billed.invoices[0].invoiceId);
  assert.equal(inv.customer_id, await ownId(), 'to Poki\'s own account');
  assert.equal(inv.poki_unit_id, unitB.id);
  assert.equal(inv.poki_booking_id, null);
  assert.equal(Number(inv.grand_total), 200);
  var listed = (await billing.listInvoices(kelvin)).find(function (i) { return i.id === inv.id; });
  assert.deepEqual([listed.unitCode, listed.propertyName, listed.emptyUnit, listed.ownAccount], [MARK + '-B2', MARK + ' Plaza', true, true]);
  var owed = await billing.arrears(kelvin);
  assert.equal(owed.rows.some(function (r) { return r.invoiceId === inv.id; }), false, 'not in arrears');

  // Raised by mistake: deleted, and the reading is back to not billed.
  var gone = await invoices.remove(kelvin, inv.id);
  assert.deepEqual([gone.deleted, gone.released.readings], [true, 1]);
  assert.equal(await invoice(inv.id), undefined);
  assert.equal((await pool.query('SELECT invoice_id FROM poki_meter_readings WHERE id = $1', [reading.id])).rows[0].invoice_id, null);

  // Something paid on it: kept for the record.
  var again = (await billing.billReadings(kelvin, { readingIds: [reading.id] })).invoices[0];
  await invoices.recordPayment(kelvin, again.invoiceId, { amount: 50, method: 'cash', date: '2036-03-01' });
  await assert.rejects(invoices.remove(kelvin, again.invoiceId), /payment is recorded .*Void it instead/);
  var http = await call('DELETE', '/api/poki/invoices/' + again.invoiceId);
  assert.equal(http.status, 409);
});

test('a shared building bill reaches the empty unit too; a deleted share is charged again, and only that one', async function () {
  var mb = await billing.createMasterBill(kelvin, { propertyId: prop.id, utilityType: 'water', periodStart: '2036-02-01', periodEnd: '2036-02-28', totalAmount: 300, splitMethod: 'equal' });
  var split = await billing.masterBillSplit(kelvin, mb.id);
  assert.deepEqual(split.lines.map(function (l) { return [l.unitCode, l.billable, l.emptyUnit, l.amount]; }),
    [[MARK + '-A1', true, false, 150], [MARK + '-B2', true, true, 150]]);
  var r = await billing.billMasterBill(kelvin, mb.id);
  assert.equal(r.created, 2);
  var a = r.invoices.find(function (x) { return x.unitCode === MARK + '-A1'; }), b = r.invoices.find(function (x) { return x.unitCode === MARK + '-B2'; });
  assert.notEqual((await invoice(a.invoiceId)).customer_id, await ownId());
  assert.equal((await invoice(b.invoiceId)).customer_id, await ownId());
  await assert.rejects(billing.billMasterBill(kelvin, mb.id), /already charged/);

  await invoices.remove(kelvin, a.invoiceId);
  var after = await billing.masterBillSplit(kelvin, mb.id);
  assert.equal(after.billedAt, null, 'not fully charged any more');
  assert.deepEqual(after.lines.map(function (l) { return [l.unitCode, !!l.invoice]; }), [[MARK + '-A1', false], [MARK + '-B2', true]]);
  var redo = await billing.billMasterBill(kelvin, mb.id);
  assert.deepEqual(redo.invoices.map(function (x) { return x.unitCode; }), [MARK + '-A1'], 'only the one taken back');
});

test('an empty unit\'s service charge (CAM): billed to Poki once a period; voiding or deleting frees it', async function () {
  var list = await recurring.emptyUnits(kelvin, '2036-03');
  assert.deepEqual([list.periodStart, list.periodEnd], ['2036-02-25', '2036-03-25']);
  var codes = list.units.map(function (u) { return u.unitCode; });
  assert.ok(codes.indexOf(MARK + '-B2') >= 0, 'the empty unit');
  assert.equal(codes.indexOf(MARK + '-A1'), -1, 'not the booked one');

  await assert.rejects(recurring.billEmptyUnits(kelvin, { month: '2036-03', units: [{ unitId: unitA.id, amount: 200 }] }), /booked/);
  await assert.rejects(recurring.billEmptyUnits(kelvin, { month: '2036-03', units: [{ unitId: unitB.id, amount: 0 }] }), /more than 0/);
  var made = await recurring.billEmptyUnits(kelvin, { month: '2036-03', units: [{ unitId: unitB.id, amount: 250 }] });
  var inv = await invoice(made.invoices[0].invoiceId);
  assert.deepEqual([inv.doc_kind, Number(inv.grand_total), String(inv.period_start).slice(0, 10) === '2036-02-25', inv.customer_id === await ownId()], ['cam', 250, true, true]);
  var shown = (await recurring.emptyUnits(kelvin, '2036-03')).units.find(function (u) { return u.unitId === unitB.id; });
  assert.equal(shown.billed.invoiceNo, inv.invoice_no);
  await assert.rejects(recurring.billEmptyUnits(kelvin, { month: '2036-03', units: [{ unitId: unitB.id, amount: 250 }] }), /already on/);

  await invoices.voidInvoice(kelvin, inv.id, 'ETEST wrong amount');
  assert.equal((await recurring.emptyUnits(kelvin, '2036-03')).units.find(function (u) { return u.unitId === unitB.id; }).billed, null, 'voided: free again');
  var again = await recurring.billEmptyUnits(kelvin, { month: '2036-03', units: [{ unitId: unitB.id, amount: 260 }] });
  var del = await invoices.remove(kelvin, again.invoices[0].invoiceId);
  assert.equal(del.released.emptyUnit, 1);
  var free = (await recurring.emptyUnits(kelvin, '2036-03')).units.find(function (u) { return u.unitId === unitB.id; });
  assert.deepEqual([free.billed, free.amount], [null, null]);
});

test('rent and deposit invoices are not deleted: they follow their booking', async function () {
  var rent = (await pool.query("SELECT id FROM invoices WHERE poki_booking_id = $1 AND doc_kind = 'rent' LIMIT 1", [booking.id])).rows[0];
  assert.ok(rent, 'the booking raised its rent invoice');
  await assert.rejects(invoices.remove(kelvin, rent.id), /follows its booking/);
});
