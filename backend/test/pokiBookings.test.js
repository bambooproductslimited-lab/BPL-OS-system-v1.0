/*
 * Integration test for the Poki booking model: pricing, availability, the
 * up-front invoice, and the deposit ledger.
 *
 * Rent is taken as a block of time paid for in advance — so many months plus
 * so many days — rather than as a recurring tenancy. That means three things
 * have to hold together, and none of them was covered by a test until now:
 *
 *   - the price the booking screen quotes is the price the invoice charges
 *   - a unit cannot be let to two tenants for overlapping dates
 *   - the deposit is collected once and carried across renewals
 *
 * Requires `npm run migrate && npm run seed` first — the pretest hook does
 * both against the test database.
 */
var test = require('node:test');
var assert = require('node:assert/strict');
var app = require('../src/app');
var { pool } = require('../src/db/pool');

var server, base, admin;

// Everything this test creates is stamped so teardown can find it again,
// and so a failure part-way through does not leave a unit permanently
// booked for the next run.
var MARK = 'BKTEST';

test.before(async function () {
  server = app.listen(0);
  await new Promise(function (r) { server.on('listening', r); });
  base = 'http://127.0.0.1:' + server.address().port;
  admin = await login('kelvin.duho@bplghana.com');
});

test.after(async function () {
  if (server) server.close();
  await pool.query("DELETE FROM document_line_items WHERE description LIKE '%" + MARK + "%'");
  await pool.query("DELETE FROM payments WHERE invoice_id IN (SELECT id FROM invoices WHERE notes LIKE '%" + MARK + "%')");
  await pool.query("DELETE FROM invoices WHERE poki_booking_id IN (SELECT id FROM poki_bookings WHERE notes LIKE '%" + MARK + "%')");
  await pool.query("DELETE FROM poki_bookings WHERE notes LIKE '%" + MARK + "%'");
  await pool.query("DELETE FROM poki_units WHERE code LIKE '" + MARK + "%'");
  await pool.query("DELETE FROM poki_tenants WHERE customer_id IN (SELECT id FROM customers WHERE name LIKE '%" + MARK + "%')");
  await pool.query("DELETE FROM customers WHERE name LIKE '%" + MARK + "%'");
  await pool.query("DELETE FROM poki_properties WHERE name LIKE '%" + MARK + "%'");
  await pool.end();
});

async function login(email) {
  var res = await fetch(base + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: email, password: 'bamboo123' })
  });
  return (await res.json()).token;
}

async function call(method, path, body) {
  var opts = { method: method, headers: { Authorization: 'Bearer ' + admin } };
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  var res = await fetch(base + path, opts);
  var text = await res.text();
  var parsed = null;
  try { parsed = JSON.parse(text); } catch (e) { parsed = text; }
  return { status: res.status, body: parsed };
}

// A property, a unit and a tenant of this test's own, so it depends on
// nothing the seed happens to contain and leaves nothing behind.
async function fixtures(unitSuffix, monthlyRate, dailyRate) {
  // A property per case, with its own code: property codes are unique, and
  // sharing one across cases would make each test depend on the order the
  // others ran in.
  var prop = await call('POST', '/api/poki/properties', {
    name: MARK + ' Property ' + unitSuffix, code: MARK + unitSuffix, address: '1 Test Road'
  });
  assert.equal(prop.status, 201, 'could not create the test property: ' + JSON.stringify(prop.body));

  var unit = await call('POST', '/api/poki/units', {
    propertyId: prop.body.id, code: MARK + '-' + unitSuffix, name: 'Test unit',
    unitType: 'apartment', baseRent: monthlyRate, dailyRate: dailyRate || 0, currency: 'GHS'
  });
  assert.equal(unit.status, 201, 'could not create the test unit: ' + JSON.stringify(unit.body));

  var tenant = await call('POST', '/api/poki/tenants', { name: MARK + ' Tenant', email: 'bktest@example.com', phone: '0200000000' });
  assert.equal(tenant.status, 201, 'could not create the test tenant: ' + JSON.stringify(tenant.body));

  return { propertyId: prop.body.id, unitId: unit.body.id, tenantId: tenant.body.id };
}

function bookingBody(f, over) {
  return Object.assign({
    unitId: f.unitId, tenantId: f.tenantId,
    startDate: '2035-01-01', durationMonths: 6, durationDays: 0,
    depositAmount: 0, status: 'active', notes: MARK
  }, over || {});
}

// ---------------------------------------------------------------------------

test('a booking is priced as months at the monthly rate plus days at the daily rate', async function () {
  var f = await fixtures('P1', 2000, 100);

  var q = await call('POST', '/api/poki/bookings/quote', {
    unitId: f.unitId, startDate: '2035-03-01', durationMonths: 6, durationDays: 10, depositAmount: 4000
  });
  assert.equal(q.status, 200);
  assert.equal(q.body.monthsAmount, 12000, '6 months at 2000');
  assert.equal(q.body.daysAmount, 1000, '10 days at the unit\'s own daily rate of 100');
  assert.equal(q.body.rentTotal, 13000);
  assert.equal(q.body.total, 17000, 'rent plus deposit is what the tenant pays before occupation');
  assert.equal(q.body.durationLabel, '6 months and 10 days');

  // The end date is derived, never typed: 6 months from 1 March is 1
  // September, and the booking runs to the day before.
  assert.equal(q.body.endDate, '2035-09-10');
});

test('a unit with no daily rate charges a thirtieth of the monthly rate for days', async function () {
  var f = await fixtures('P2', 3000, 0);
  var q = await call('POST', '/api/poki/bookings/quote', {
    unitId: f.unitId, startDate: '2035-03-01', durationMonths: 0, durationDays: 5
  });
  assert.equal(q.body.dailyRate, 100, '3000 / 30');
  assert.equal(q.body.rentTotal, 500);
  assert.equal(q.body.durationLabel, '5 days');
});

test('a booking of days alone is allowed; a booking of no time at all is not', async function () {
  var f = await fixtures('P3', 3000, 250);

  var days = await call('POST', '/api/poki/bookings', bookingBody(f, { durationMonths: 0, durationDays: 4, startDate: '2035-05-01' }));
  assert.equal(days.status, 201, 'four days is a booking');
  assert.equal(days.body.rentTotal, 1000);
  assert.equal(days.body.endDate.slice(0, 10), '2035-05-04');

  var nothing = await call('POST', '/api/poki/bookings', bookingBody(f, { durationMonths: 0, durationDays: 0, startDate: '2036-01-01' }));
  assert.equal(nothing.status, 400);
  assert.match(nothing.body.error.message, /how long/i);
});

test('a unit cannot be booked twice over the same dates', async function () {
  var f = await fixtures('P4', 1000, 50);

  var first = await call('POST', '/api/poki/bookings', bookingBody(f, { startDate: '2035-01-01', durationMonths: 6 }));
  assert.equal(first.status, 201);

  // Overlapping at the front, in the middle, and enclosing it entirely.
  var overlaps = [
    { startDate: '2034-12-01', durationMonths: 2, label: 'starting before and running into it' },
    { startDate: '2035-03-01', durationMonths: 1, label: 'wholly inside it' },
    { startDate: '2034-11-01', durationMonths: 12, label: 'swallowing it' },
    { startDate: '2035-06-30', durationMonths: 1, label: 'starting on its last day' }
  ];
  for (var o of overlaps) {
    var clash = await call('POST', '/api/poki/bookings', bookingBody(f, { startDate: o.startDate, durationMonths: o.durationMonths }));
    assert.equal(clash.status, 409, 'a booking ' + o.label + ' should be refused');
    assert.match(clash.body.error.message, /already booked/i);
  }

  // The day after it ends is free — consecutive bookings must tile.
  var next = await call('POST', '/api/poki/bookings', bookingBody(f, { startDate: '2035-07-01', durationMonths: 3 }));
  assert.equal(next.status, 201, 'the day after the previous booking ends is available');

  // And the quote says so before anything is saved.
  var q = await call('POST', '/api/poki/bookings/quote', { unitId: f.unitId, startDate: '2035-02-01', durationMonths: 1 });
  assert.equal(q.body.available, false);
  assert.ok(q.body.clashesWith.bookingNo, 'the quote names the booking in the way');
});

test('the database refuses an overlap even when the service check is bypassed', async function () {
  // The service checks availability first so it can name the clash, but two
  // people booking at the same instant would both pass that check. What
  // actually prevents the double-let is the exclusion constraint, so assert
  // it directly rather than trusting the layer above it.
  var f = await fixtures('P5', 1000, 0);
  var b = await call('POST', '/api/poki/bookings', bookingBody(f, { startDate: '2035-01-01', durationMonths: 3 }));
  assert.equal(b.status, 201);

  await assert.rejects(
    pool.query(
      'INSERT INTO poki_bookings (booking_no, unit_id, tenant_id, start_date, end_date, ' +
      'duration_months, duration_days, monthly_rate, rent_total, status, notes) ' +
      "VALUES ($1,$2,$3,'2035-02-01','2035-04-30',3,0,1000,3000,'active',$4)",
      [MARK + '-RAW', f.unitId, f.tenantId, MARK]),
    function (err) { return err.code === '23P01'; },
    'a direct insert overlapping an existing booking must violate the exclusion constraint'
  );
});

test('making a booking raises one invoice for the whole block, matching the quote', async function () {
  var f = await fixtures('P6', 2200, 0);
  var body = bookingBody(f, { startDate: '2035-02-01', durationMonths: 6, durationDays: 10, depositAmount: 4400 });

  var quoted = await call('POST', '/api/poki/bookings/quote', body);
  var made = await call('POST', '/api/poki/bookings', body);
  assert.equal(made.status, 201);

  var invoices = await call('GET', '/api/poki/invoices');
  var inv = invoices.body.find(function (i) { return i.bookingNo === made.body.bookingNo; });
  assert.ok(inv, 'creating a booking must raise its invoice — there is no rent run to raise it later');

  // The number on the invoice is the number the screen quoted. If these
  // ever diverge the tenant is billed something they were never shown.
  assert.equal(inv.grandTotal, quoted.body.total,
    'the invoice total must equal what the booking screen quoted');

  var full = await call('GET', '/api/poki/invoices/' + inv.id);
  var descriptions = full.body.items.map(function (i) { return i.description; }).join(' | ');
  assert.match(descriptions, /^Rent —/, 'a months line');
  assert.match(descriptions, /Rent \(days\)/, 'a days line');
  assert.match(descriptions, /Security deposit/, 'a deposit line');
  assert.equal(full.body.items.length, 3);

  // Payable before occupation, so due on the start date.
  assert.equal(String(inv.dueDate).slice(0, 10), '2035-02-01');
});

test('an invoice is never dated overdue on the day it is raised', async function () {
  // A booking entered after the tenant moved in would otherwise be due on a
  // date already past, and show as overdue the moment it is created.
  var f = await fixtures('P7', 1000, 0);
  var made = await call('POST', '/api/poki/bookings', bookingBody(f, { startDate: '2020-01-01', durationMonths: 3 }));
  assert.equal(made.status, 201);

  var invoices = await call('GET', '/api/poki/invoices');
  var inv = invoices.body.find(function (i) { return i.bookingNo === made.body.bookingNo; });
  var today = new Date().toISOString().slice(0, 10);
  assert.ok(String(inv.dueDate).slice(0, 10) >= today, 'due date must not be in the past');
});

test('the deposit is held only once the invoice is settled in full', async function () {
  var f = await fixtures('P8', 2000, 0);
  var made = await call('POST', '/api/poki/bookings',
    bookingBody(f, { startDate: '2035-02-01', durationMonths: 3, depositAmount: 4000 }));
  assert.equal(made.status, 201);
  assert.equal(made.body.depositHeld, 0, 'nothing is held until it is paid');

  var invoices = await call('GET', '/api/poki/invoices');
  var inv = invoices.body.find(function (i) { return i.bookingNo === made.body.bookingNo; });
  assert.equal(inv.grandTotal, 10000, '3 x 2000 rent, plus 4000 deposit');

  // A part payment cannot be assumed to have covered the deposit rather
  // than the rent, so the ledger must not move.
  var part = await call('POST', '/api/poki/invoices/' + inv.id + '/payments',
    { amount: 5000, method: 'bank_transfer', reference: MARK + '-1' });
  assert.equal(part.status, 201);
  var midway = await call('GET', '/api/poki/bookings/' + made.body.id);
  assert.equal(midway.body.depositHeld, 0, 'a part payment must not credit the deposit');

  var rest = await call('POST', '/api/poki/invoices/' + inv.id + '/payments',
    { amount: 5000, method: 'cash', reference: MARK + '-2' });
  assert.equal(rest.status, 201);
  var settled = await call('GET', '/api/poki/bookings/' + made.body.id);
  assert.equal(settled.body.depositHeld, 4000, 'settling the invoice hands over the deposit');
  assert.equal(settled.body.balanceTotal, 0);
});

test('renewing carries the deposit over instead of charging it again', async function () {
  var f = await fixtures('P9', 2000, 0);
  var made = await call('POST', '/api/poki/bookings',
    bookingBody(f, { startDate: '2035-01-01', durationMonths: 6, depositAmount: 4000 }));
  assert.equal(made.status, 201);

  var invoices = await call('GET', '/api/poki/invoices');
  var first = invoices.body.find(function (i) { return i.bookingNo === made.body.bookingNo; });
  await call('POST', '/api/poki/invoices/' + first.id + '/payments',
    { amount: first.grandTotal, method: 'bank_transfer', reference: MARK + '-R1' });

  var renewed = await call('POST', '/api/poki/bookings/' + made.body.id + '/renew', { escalationPercent: 10, notes: MARK });
  assert.equal(renewed.status, 201);

  // The new block opens the day after the old one closes. Starting on the
  // same day would be a one-day overlap, which the constraint now refuses.
  assert.equal(String(renewed.body.startDate).slice(0, 10), '2035-07-01');
  assert.equal(renewed.body.monthlyRate, 2200, 'escalated by 10%');
  assert.equal(renewed.body.durationMonths, 6, 'same length as the block being renewed');
  assert.equal(renewed.body.depositHeld, 4000, 'the deposit follows the tenant');

  var after = await call('GET', '/api/poki/invoices');
  var second = after.body.find(function (i) { return i.bookingNo === renewed.body.bookingNo; });
  assert.ok(second, 'a renewal must be invoiced too — it is another block of time');

  var lines = await call('GET', '/api/poki/invoices/' + second.id);
  var descriptions = lines.body.items.map(function (i) { return i.description; }).join(' | ');
  assert.doesNotMatch(descriptions, /deposit/i,
    'the deposit carried over, so charging it again would bill the tenant twice');
  assert.equal(second.grandTotal, 13200, '6 x 2200 rent alone');
});

test('reading and managing bookings are separately permissioned', async function () {
  var f = await fixtures('PA', 1000, 0);
  var alice = await login('alice.kamau@bplghana.com'); // ordinary employee

  var read = await fetch(base + '/api/poki/bookings', { headers: { Authorization: 'Bearer ' + alice } });
  assert.equal(read.status, 403, 'poki.read is required even to list bookings');

  var write = await fetch(base + '/api/poki/bookings', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + alice, 'Content-Type': 'application/json' },
    body: JSON.stringify(bookingBody(f))
  });
  assert.equal(write.status, 403);

  var quote = await fetch(base + '/api/poki/bookings/quote', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + alice, 'Content-Type': 'application/json' },
    body: JSON.stringify({ unitId: f.unitId, startDate: '2035-01-01', durationMonths: 1 })
  });
  assert.equal(quote.status, 403, 'pricing a unit is not public either');
});

// ---------------------------------------------------------------------------
// Leftover days are never free, and an edited booking's invoice follows it.

async function invoiceOf(bookingNo) {
  var list = await call('GET', '/api/poki/invoices');
  var inv = list.body.find(function (i) { return i.bookingNo === bookingNo; });
  return inv ? (await call('GET', '/api/poki/invoices/' + inv.id)).body : null;
}

test('a daily rate of 0 does not make the leftover days free', async function () {
  var f = await fixtures('P11', 600, 0);
  var q = await call('POST', '/api/poki/bookings/quote', {
    unitId: f.unitId, startDate: '2035-03-01', durationMonths: 1, durationDays: 26, dailyRate: 0
  });
  assert.equal(q.body.dailyRate, 20, '600 / 30, not 0');
  assert.equal(q.body.rentTotal, 600 + 26 * 20);
  var made = await call('POST', '/api/poki/bookings', bookingBody(f, { startDate: '2035-03-01', durationMonths: 1, durationDays: 26, dailyRate: 0 }));
  assert.equal(made.status, 201);
  assert.equal(made.body.rentTotal, 1120);
  assert.equal(made.body.freeDays, false);
});

test('editing an unpaid booking rewrites its invoice to the new terms', async function () {
  var f = await fixtures('P12', 355, 0);
  var made = await call('POST', '/api/poki/bookings', bookingBody(f, { startDate: '2035-07-01', durationMonths: 1, status: 'draft' }));
  assert.equal(made.status, 201);
  var before = await invoiceOf(made.body.bookingNo);
  assert.equal(before.grandTotal, 355);

  var edit = { unitId: f.unitId, startDate: '2035-07-01', durationMonths: 1, durationDays: 26, monthlyRate: 645.30, dailyRate: 0, depositAmount: 500, exceptId: made.body.id };
  var q = await call('POST', '/api/poki/bookings/quote', edit);
  assert.equal(q.body.invoice.action, 'update');
  assert.equal(q.body.invoice.from, 355);
  assert.equal(q.body.invoice.to, q.body.total, 'the edit screen shows the invoice becoming the new total');

  var saved = await call('PATCH', '/api/poki/bookings/' + made.body.id, edit);
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.invoiceChange.action, 'update');
  var after = await invoiceOf(made.body.bookingNo);
  assert.equal(after.id, before.id, 'the same invoice, not a second one');
  assert.equal(after.invoiceNo, before.invoiceNo);
  assert.equal(after.grandTotal, q.body.total);
  assert.equal(after.grandTotal, Math.round((645.30 + 26 * 21.51 + 500) * 100) / 100);
  assert.equal(after.balanceDue, after.grandTotal);
  assert.equal(after.status, 'unpaid');
  assert.equal(after.items.length, 3, 'month, days, deposit');
  assert.equal(saved.body.rentInvoiced, after.grandTotal);
  assert.equal(String(after.periodEnd).slice(0, 10), '2035-08-26');

  // Saving again without a change leaves it alone.
  var again = await call('PATCH', '/api/poki/bookings/' + made.body.id, edit);
  assert.equal(again.body.invoiceChange.action, 'none');
});

test('a part-paid invoice keeps its payment and asks for the new remainder; cutting below what was paid is refused', async function () {
  var f = await fixtures('P13', 1000, 0);
  var made = await call('POST', '/api/poki/bookings', bookingBody(f, { startDate: '2035-09-01', durationMonths: 3 }));
  var inv = await invoiceOf(made.body.bookingNo);
  await call('POST', '/api/poki/invoices/' + inv.id + '/payments', { amount: 1500, method: 'cash', reference: MARK + '-P13' });

  var longer = await call('PATCH', '/api/poki/bookings/' + made.body.id, { durationMonths: 4 });
  assert.equal(longer.status, 200, JSON.stringify(longer.body));
  var after = await invoiceOf(made.body.bookingNo);
  assert.equal(after.grandTotal, 4000);
  assert.equal(after.amountPaid, 1500);
  assert.equal(after.balanceDue, 2500);
  assert.equal(after.status, 'partially_paid');

  var q = await call('POST', '/api/poki/bookings/quote', { unitId: f.unitId, startDate: '2035-09-01', durationMonths: 0, durationDays: 10, exceptId: made.body.id });
  assert.equal(q.body.invoice.action, 'overpaid');
  assert.equal(q.body.invoice.overpaid, 1500 - 333.3);
  var shorter = await call('PATCH', '/api/poki/bookings/' + made.body.id, { durationMonths: 0, durationDays: 10 });
  assert.equal(shorter.status, 409);
  assert.match(shorter.body.error.message, /more than the booking would now cost/);
  var unchanged = await call('GET', '/api/poki/bookings/' + made.body.id);
  assert.equal(unchanged.body.durationMonths, 4, 'nothing changed');
  assert.equal((await invoiceOf(made.body.bookingNo)).grandTotal, 4000);

  // Saying how the difference goes back: the booking is cut, the invoice
  // follows, and the refund is a credit note.
  var cut = await call('PATCH', '/api/poki/bookings/' + made.body.id, { durationMonths: 0, durationDays: 10, refund: { method: 'mobile_money', reference: MARK + '-REF' } });
  assert.equal(cut.status, 200, JSON.stringify(cut.body));
  assert.equal(cut.body.invoiceChange.refunded, 1166.7);
  assert.match(cut.body.invoiceChange.creditNo, /^CN-/);
  var after = await invoiceOf(made.body.bookingNo);
  assert.equal(after.grandTotal, 333.3);
  assert.equal(after.amountPaid, 333.3);
  assert.equal(after.status, 'paid');
  var notes = await call('GET', '/api/poki/invoices/' + after.id + '/credit-notes');
  assert.equal(notes.body.length, 1);
  assert.equal(notes.body[0].refundAmount, 1166.7);
  await pool.query('DELETE FROM credit_notes WHERE invoice_id = $1', [after.id]);
});

test('a Poki bill takes a credit note too', async function () {
  var f = await fixtures('P15', 1000, 0);
  var made = await call('POST', '/api/poki/bookings', bookingBody(f, { startDate: '2036-05-01', durationMonths: 2 }));
  var inv = await invoiceOf(made.body.bookingNo);
  var r = await call('POST', '/api/poki/invoices/' + inv.id + '/credit-notes', { amount: 250, reason: MARK + ' goodwill' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.invoice.balanceDue, 1750);
  await pool.query('DELETE FROM credit_notes WHERE invoice_id = $1', [inv.id]);
});

test('editing a renewal does not charge the carried-over deposit again', async function () {
  var f = await fixtures('P14', 2000, 0);
  var made = await call('POST', '/api/poki/bookings', bookingBody(f, { startDate: '2036-01-01', durationMonths: 2, depositAmount: 4000 }));
  var first = await invoiceOf(made.body.bookingNo);
  await call('POST', '/api/poki/invoices/' + first.id + '/payments', { amount: first.grandTotal, method: 'cash', reference: MARK + '-P14' });
  var renewed = await call('POST', '/api/poki/bookings/' + made.body.id + '/renew', { notes: MARK });
  assert.equal(renewed.status, 201);

  var edited = await call('PATCH', '/api/poki/bookings/' + renewed.body.id, { durationMonths: 3 });
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
  var inv = await invoiceOf(renewed.body.bookingNo);
  assert.equal(inv.grandTotal, 6000, '3 x 2000, no deposit');
  assert.doesNotMatch(inv.items.map(function (i) { return i.description; }).join(' | '), /deposit/i);

  // Raising the deposit charges only the raise.
  await call('PATCH', '/api/poki/bookings/' + renewed.body.id, { depositAmount: 5000 });
  assert.equal((await invoiceOf(renewed.body.bookingNo)).grandTotal, 7000);
});

test('a booking ended by mistake can be put back, as it was; not when that would be wrong', async function () {
  function daysFromToday(n) { var d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
  var unitStatus = async function (id) { return (await pool.query('SELECT status FROM poki_units WHERE id = $1', [id])).rows[0].status; };
  var f = await fixtures('R1', 1500, 50);
  var b = await call('POST', '/api/poki/bookings', bookingBody(f, { startDate: daysFromToday(-30), durationMonths: 6 }));
  assert.equal(b.status, 201);
  var id = b.body.id;

  var ended = await call('POST', '/api/poki/bookings/' + id + '/end', { reason: 'pressed by mistake' });
  assert.equal(ended.body.status, 'terminated');
  assert.equal(await unitStatus(f.unitId), 'vacant');

  var noReason = await call('POST', '/api/poki/bookings/' + id + '/reopen', {});
  assert.equal(noReason.status, 400);
  var back = await call('POST', '/api/poki/bookings/' + id + '/reopen', { reason: 'Ended the wrong booking' });
  assert.equal(back.status, 200, JSON.stringify(back.body));
  assert.equal(back.body.status, 'active');
  assert.equal(back.body.terminatedOn, null);
  assert.equal(back.body.bookingNo, b.body.bookingNo, 'the same booking, same number');
  assert.equal(await unitStatus(f.unitId), 'occupied');
  var log = (await pool.query("SELECT summary FROM audit_logs WHERE action = 'poki.booking.reopen' AND entity_id = $1", [id])).rows[0];
  assert.match(log.summary, /Ended the wrong booking/);
  assert.equal((await call('POST', '/api/poki/bookings/' + id + '/reopen', { reason: 'again' })).status, 409, 'an active booking has nothing to put back');

  // Ended, and the unit let to someone else for some of the same days: refused.
  await call('POST', '/api/poki/bookings/' + id + '/end', { reason: 'moved out' });
  var other = await call('POST', '/api/poki/bookings', bookingBody(f, { startDate: daysFromToday(10), durationMonths: 1 }));
  assert.equal(other.status, 201);
  var clash = await call('POST', '/api/poki/bookings/' + id + '/reopen', { reason: 'try' });
  assert.equal(clash.status, 409);
  assert.match(clash.body.error.message, new RegExp('since been booked under ' + other.body.bookingNo));

  // The deposit already refunded: refused.
  var f2 = await fixtures('R2', 1000, 0);
  var d = await call('POST', '/api/poki/bookings', bookingBody(f2, { startDate: daysFromToday(-10), durationMonths: 3 }));
  await call('POST', '/api/poki/bookings/' + d.body.id + '/end', { reason: 'x' });
  await pool.query('UPDATE poki_bookings SET deposit_held = 500, deposit_refunded = 500 WHERE id = $1', [d.body.id]);
  var refunded = await call('POST', '/api/poki/bookings/' + d.body.id + '/reopen', { reason: 'try' });
  assert.equal(refunded.status, 409);
  assert.match(refunded.body.error.message, /deposit has already been refunded/);

  // Its term has run out anyway: refused.
  var f3 = await fixtures('R3', 1000, 0);
  var old = await call('POST', '/api/poki/bookings', bookingBody(f3, { startDate: '2020-01-01', durationMonths: 1 }));
  await call('POST', '/api/poki/bookings/' + old.body.id + '/end', { reason: 'x', status: 'expired' });
  var past = await call('POST', '/api/poki/bookings/' + old.body.id + '/reopen', { reason: 'try' });
  assert.equal(past.status, 409);
  assert.match(past.body.error.message, /ran to 2020-01-31 anyway/);

  // Not started yet: back to draft, the unit left as it is until they move in.
  var f4 = await fixtures('R4', 1000, 0);
  var later = await call('POST', '/api/poki/bookings', bookingBody(f4, { startDate: '2035-01-01', durationMonths: 2 }));
  await call('POST', '/api/poki/bookings/' + later.body.id + '/end', { reason: 'x' });
  var draft = await call('POST', '/api/poki/bookings/' + later.body.id + '/reopen', { reason: 'Cancelled the wrong one' });
  assert.equal(draft.body.status, 'draft');
  assert.equal(await unitStatus(f4.unitId), 'vacant');
});

test('a booking\'s rent and deposit are kept apart from its CAM, utility and other bills', async function () {
  var f = await fixtures('P20', 1000, 0);
  var made = await call('POST', '/api/poki/bookings', bookingBody(f, { startDate: '2035-07-01', durationMonths: 2 }));
  assert.equal(made.status, 201);
  var rentInv = (await pool.query("SELECT id, customer_id, company_id FROM invoices WHERE poki_booking_id = $1 AND doc_kind = 'rent'", [made.body.id])).rows[0];
  // A service charge and a meter bill on the same booking, billed apart (as the CAM run and meter billing do).
  var billing = require('../src/services/pokiBilling.service');
  var { buildLineItems } = require('../src/utils/documents');
  async function bill(kind, amount) {
    return billing.insertPokiInvoice(pool, {
      customerId: rentInv.customer_id, companyId: rentInv.company_id, docKind: kind, bookingId: made.body.id,
      items: buildLineItems([{ description: kind.toUpperCase() + ' ' + MARK, qty: 1, unit: 'each', unitPrice: amount }]),
      dueDate: '2035-07-15', currency: 'GHS', notes: MARK
    });
  }
  var cam = await bill('cam', 300);
  var util = await bill('utility', 120);

  // Paying the CAM bill must not make the rent look paid.
  var paidCam = await call('POST', '/api/poki/invoices/' + cam.id + '/payments', { amount: 300, method: 'cash', reference: MARK + '-CAM' });
  assert.equal(paidCam.status, 201);
  var b = (await call('GET', '/api/poki/bookings/' + made.body.id)).body;
  assert.equal(b.invoicedTotal, 2000, 'the booking\'s own bill: two months of rent, nothing else');
  assert.equal(b.paidTotal, 0, 'the CAM payment is not rent paid');
  assert.equal(b.balanceTotal, 2000, 'the rent is still all to pay');
  var byKind = {};
  b.charges.forEach(function (c) { byKind[c.kind] = c; });
  assert.deepEqual([byKind.cam.invoiced, byKind.cam.paid, byKind.cam.balance, byKind.cam.currency], [300, 300, 0, 'GHS']);
  assert.deepEqual([byKind.utility.invoiced, byKind.utility.paid, byKind.utility.balance], [120, 0, 120]);

  // Paying the rent leaves the utility bill owed, on its own.
  await call('POST', '/api/poki/invoices/' + rentInv.id + '/payments', { amount: 2000, method: 'bank_transfer', reference: MARK + '-RENT' });
  b = (await call('GET', '/api/poki/bookings/' + made.body.id)).body;
  assert.equal(b.balanceTotal, 0, 'the rent is paid');
  assert.equal(b.charges.find(function (c) { return c.kind === 'utility'; }).balance, 120, 'the utility bill is still owed, apart');

  // The booking's payments say which side each belongs to.
  var pays = (await call('GET', '/api/poki/bookings/' + made.body.id + '/payments')).body;
  assert.deepEqual(pays.map(function (p) { return [p.docKind, p.group, p.amount]; }).sort(), [['cam', 'charges', 300], ['rent', 'rent', 2000]]);
  // Clean up the bills made here (the teardown finds the booking's own).
  await pool.query("DELETE FROM document_line_items WHERE document_type = 'invoice' AND document_id = ANY($1)", [[cam.id, util.id]]);
});

test('a booking\'s rent can be in another enabled currency from its unit; it stays in it once paid', async function () {
  var f = await fixtures('P21', 5000, 0); // the unit is priced in GHS
  var cur = await call('GET', '/api/poki/currencies');
  assert.equal(cur.status, 200);
  assert.ok(cur.body.currencies.indexOf('USD') >= 0 && cur.body.currencies.indexOf('GHS') >= 0);

  var q = await call('POST', '/api/poki/bookings/quote', { unitId: f.unitId, startDate: '2035-09-01', durationMonths: 2, monthlyRate: 400, currency: 'usd' });
  assert.equal(q.status, 200);
  assert.deepEqual([q.body.currency, q.body.rentTotal, q.body.unitCurrency, q.body.unitRent], ['USD', 800, 'GHS', 5000]);
  var bad = await call('POST', '/api/poki/bookings', bookingBody(f, { startDate: '2035-09-01', durationMonths: 2, monthlyRate: 400, currency: 'XYZ' }));
  assert.equal(bad.status, 400);
  assert.match(JSON.stringify(bad.body), /not an enabled currency/);

  var made = await call('POST', '/api/poki/bookings', bookingBody(f, { startDate: '2035-09-01', durationMonths: 2, monthlyRate: 400, currency: 'USD' }));
  assert.equal(made.status, 201);
  assert.equal(made.body.currency, 'USD');
  var inv = (await pool.query("SELECT id, currency, grand_total FROM invoices WHERE poki_booking_id = $1 AND doc_kind = 'rent'", [made.body.id])).rows[0];
  assert.deepEqual([inv.currency, Number(inv.grand_total)], ['USD', 800]);

  // Changed to cedis before anything is paid: the booking and its invoice follow.
  var ghs = await call('PATCH', '/api/poki/bookings/' + made.body.id, { currency: 'GHS', monthlyRate: 5000 });
  assert.equal(ghs.status, 200, JSON.stringify(ghs.body));
  inv = (await pool.query('SELECT id, currency, grand_total FROM invoices WHERE id = $1', [inv.id])).rows[0];
  assert.deepEqual([inv.currency, Number(inv.grand_total)], ['GHS', 10000]);
  // Only the currency changed (same figures): the invoice still follows.
  var back = await call('PATCH', '/api/poki/bookings/' + made.body.id, { currency: 'USD' });
  assert.equal(back.status, 200);
  assert.equal((await pool.query('SELECT currency FROM invoices WHERE id = $1', [inv.id])).rows[0].currency, 'USD');

  // Once paid, it stays in its currency.
  await call('POST', '/api/poki/invoices/' + inv.id + '/payments', { amount: 100, method: 'cash', reference: MARK + '-FX' });
  var refused = await call('PATCH', '/api/poki/bookings/' + made.body.id, { currency: 'GHS' });
  assert.equal(refused.status, 409);
  assert.match(JSON.stringify(refused.body), /stays in USD/);
});

test('a one-off Poki invoice is in the currency chosen, else its booking\'s', async function () {
  var f = await fixtures('P22', 900, 0);
  var made = await call('POST', '/api/poki/bookings', bookingBody(f, { startDate: '2035-11-01', durationMonths: 1, monthlyRate: 300, currency: 'USD' }));
  assert.equal(made.status, 201);
  var line = [{ description: 'Cleaning ' + MARK, qty: 1, unit: 'each', unitPrice: 50 }];
  var byBooking = await call('POST', '/api/poki/invoices', { tenantId: f.tenantId, bookingId: made.body.id, docKind: 'other', items: line, notes: MARK });
  assert.equal(byBooking.status, 201, JSON.stringify(byBooking.body));
  var chosen = await call('POST', '/api/poki/invoices', { tenantId: f.tenantId, bookingId: made.body.id, docKind: 'other', currency: 'GHS', items: line, notes: MARK });
  assert.equal(chosen.status, 201);
  var bad = await call('POST', '/api/poki/invoices', { tenantId: f.tenantId, bookingId: made.body.id, docKind: 'other', currency: 'ABC', items: line, notes: MARK });
  assert.equal(bad.status, 400);
  var cur = (await pool.query('SELECT invoice_no, currency FROM invoices WHERE invoice_no = ANY($1)', [[byBooking.body.invoiceNo, chosen.body.invoiceNo]])).rows;
  var by = {}; cur.forEach(function (r) { by[r.invoice_no] = r.currency; });
  assert.equal(by[byBooking.body.invoiceNo], 'USD', 'none chosen: the booking\'s currency');
  assert.equal(by[chosen.body.invoiceNo], 'GHS', 'chosen on the form');
});

test('a cancelled rent invoice can be deleted; a live one follows its booking', async function () {
  var f = await fixtures('P23', 800, 0);
  var made = await call('POST', '/api/poki/bookings', bookingBody(f, { startDate: '2036-01-01', durationMonths: 1 }));
  assert.equal(made.status, 201);
  var rent = (await pool.query("SELECT id, invoice_no FROM invoices WHERE poki_booking_id = $1 AND doc_kind = 'rent'", [made.body.id])).rows[0];
  var live = await call('DELETE', '/api/poki/invoices/' + rent.id);
  assert.equal(live.status, 409);
  assert.match(JSON.stringify(live.body), /void it first/);
  var voided = await call('POST', '/api/poki/invoices/' + rent.id + '/void', { reason: MARK + ' wrong tenant' });
  assert.equal(voided.status, 200, JSON.stringify(voided.body));
  var gone = await call('DELETE', '/api/poki/invoices/' + rent.id);
  assert.equal(gone.status, 200, JSON.stringify(gone.body));
  assert.equal(gone.body.invoiceNo, rent.invoice_no);
  assert.equal((await pool.query('SELECT 1 FROM invoices WHERE id = $1', [rent.id])).rows.length, 0);
});
