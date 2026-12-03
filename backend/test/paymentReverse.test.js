// Reversing a payment recorded by mistake (payments.service reverse,
// POST /poki/payments/:id/reverse): rent marked paid that never came in.
// The payment stays on record marked reversed, a reversal line cancels it on
// the same day, its receipt is cancelled, the booking owes its rent again and
// its deposit is no longer held; and a Poki manager may do it without
// Bamboo Products' invoice permission (migration 0233). And refunds, money
// that did come in going back (bookingRefunds; made as credit notes): the
// booking's bills with what can go back, each refund with what it took off
// and paid back; refunds kept out of the payments list. Own records (ZQPR).
var test = require('node:test');
var assert = require('node:assert/strict');
var { pool } = require('../src/db/pool');
var poki = require('../src/services/poki.service');
var pokiInvoices = require('../src/services/pokiInvoices.service');
var payments = require('../src/services/payments.service');
var { buildContext } = require('../src/services/context.service');

var MARK = 'ZQPR';
var boss, pokiOnly, nobody, booking, inv, payId;
function day(n) { var d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }

test.before(async function () {
  boss = await buildContext((await pool.query("SELECT id FROM users WHERE email = 'kelvin.duho@bplghana.com'")).rows[0].id);
  // Poki's manager: Poki, not Bamboo Products' invoices.
  pokiOnly = Object.assign({}, boss, { can: function (p) { return p === 'poki.manage' || p === 'poki.read'; } });
  nobody = Object.assign({}, boss, { can: function (p) { return p === 'poki.read'; } });
});
test.after(async function () {
  await pool.query("DELETE FROM payments WHERE invoice_id IN (SELECT i.id FROM invoices i JOIN poki_bookings b ON b.id = i.poki_booking_id WHERE b.notes = $1)", [MARK]);
  await pool.query("DELETE FROM document_line_items WHERE document_id IN (SELECT i.id FROM invoices i JOIN poki_bookings b ON b.id = i.poki_booking_id WHERE b.notes = $1)", [MARK]).catch(function () {});
  await pool.query("DELETE FROM invoices WHERE poki_booking_id IN (SELECT id FROM poki_bookings WHERE notes = $1)", [MARK]);
  await pool.query('DELETE FROM poki_bookings WHERE notes = $1', [MARK]);
  await pool.query("DELETE FROM poki_units WHERE code LIKE $1", [MARK + '%']);
  await pool.query("DELETE FROM poki_tenants WHERE customer_id IN (SELECT id FROM customers WHERE name LIKE $1)", [MARK + '%']);
  await pool.query("DELETE FROM customers WHERE name LIKE $1", [MARK + '%']);
  await pool.query("DELETE FROM poki_properties WHERE code LIKE $1", [MARK + '%']);
  await pool.end();
});

test('rent paid in full, recorded by mistake', async function () {
  var prop = await poki.createProperty(boss, { name: MARK + ' Court', code: MARK + '1' });
  var unit = await poki.createUnit(boss, { propertyId: prop.id, code: MARK + '-A', baseRent: 1000 });
  var tenant = await poki.createTenant(boss, { name: MARK + ' Tenant', phone: '0240000097' });
  booking = await poki.createBooking(boss, { unitId: unit.id, tenantId: tenant.id, startDate: day(-5), durationMonths: 3, depositAmount: 500, status: 'active', notes: MARK });
  inv = (await pool.query('SELECT id, invoice_no, grand_total FROM invoices WHERE poki_booking_id = $1', [booking.id])).rows[0];
  assert.equal(Number(inv.grand_total), 3500, '3 months at 1000 and a 500 deposit');
  await pokiInvoices.recordPayment(boss, inv.id, { amount: 3500, method: 'cash', date: day(-1) });
  var b = await poki.getBooking(boss, booking.id);
  assert.deepEqual([b.balanceTotal, b.paidTotal, b.depositHeld], [0, 3500, 500], 'shows as paid in full, the deposit held');

  var list = await pokiInvoices.bookingPayments(boss, booking.id);
  assert.equal(list.length, 1);
  payId = list[0].id;
  assert.deepEqual([list[0].amount, list[0].date, list[0].invoiceNo, list[0].canReverse, !!list[0].receiptNo, list[0].reversed], [3500, day(-1), inv.invoice_no, true, true, null]);
});

test('reversed: kept on record, receipt cancelled, the tenant owes the rent again', async function () {
  await assert.rejects(pokiInvoices.reversePayment(nobody, payId, { reason: 'x' }), function (e) { return e.code === 'forbidden'; }, 'only who manages Poki');
  await assert.rejects(pokiInvoices.reversePayment(pokiOnly, payId, { reason: '  ' }), function (e) { return e.code === 'invalid'; }, 'a reason is needed');

  var r = await pokiInvoices.reversePayment(pokiOnly, payId, { reason: 'Marked paid by mistake: the tenant has not paid' });
  assert.deepEqual([r.amount, r.balanceDue, r.status, r.invoiceNo, r.date], [3500, 3500, 'unpaid', inv.invoice_no, day(-1)]);
  assert.ok(r.receiptNo, 'its receipt is named');

  var b = await poki.getBooking(boss, booking.id);
  assert.deepEqual([b.balanceTotal, b.paidTotal, b.depositHeld], [3500, 0, 0], 'owes the rent again; the deposit is not held');

  var rows = (await pool.query('SELECT amount::float, date::text, source, reversed_at IS NOT NULL AS reversed, reversal_reason, reverses_payment_id FROM payments WHERE invoice_id = $1 ORDER BY amount DESC', [inv.id])).rows;
  assert.equal(rows.length, 2, 'the payment stays, with a reversal line');
  assert.deepEqual([rows[0].amount, rows[0].reversed, rows[0].reversal_reason], [3500, true, 'Marked paid by mistake: the tenant has not paid']);
  assert.deepEqual([rows[1].amount, rows[1].date, rows[1].source, rows[1].reverses_payment_id], [-3500, day(-1), 'reversal', payId], 'cancelled out on the day it was recorded');
  var receipt = (await pool.query('SELECT cancelled_at IS NOT NULL AS cancelled, cancel_reason FROM receipts WHERE payment_id = $1', [payId])).rows[0];
  assert.deepEqual([receipt.cancelled, receipt.cancel_reason], [true, 'Payment reversed: Marked paid by mistake: the tenant has not paid']);

  var list = await pokiInvoices.bookingPayments(boss, booking.id);
  assert.equal(list.length, 1, 'the reversal line is shown with the payment, not on its own');
  assert.deepEqual([list[0].canReverse, list[0].receiptCancelled, list[0].reversed.reason], [false, true, 'Marked paid by mistake: the tenant has not paid']);

  var doc = await pokiInvoices.get(boss, inv.id);
  assert.deepEqual([doc.payments.length, doc.paymentHistory.length, doc.status], [0, 2, 'unpaid'], 'the invoice shows no payment; the history keeps both');

  await assert.rejects(pokiInvoices.reversePayment(pokiOnly, payId, { reason: 'again' }), function (e) { return e.code === 'conflict'; }, 'not twice');
  var reversal = (await pool.query("SELECT id FROM payments WHERE reverses_payment_id = $1", [payId])).rows[0].id;
  await assert.rejects(pokiInvoices.reversePayment(pokiOnly, reversal, { reason: 'x' }), function (e) { return e.code === 'conflict'; }, 'a reversal line is not reversed');
  await assert.rejects(payments.remove(boss, payId), function (e) { return e.code === 'conflict'; }, 'nor deleted');
});

test('the tenant then pays: it counts as usual', async function () {
  await pokiInvoices.recordPayment(boss, inv.id, { amount: 1000, method: 'mobile_money', date: day(0) });
  var b = await poki.getBooking(boss, booking.id);
  assert.deepEqual([b.balanceTotal, b.paidTotal], [2500, 1000]);
  var list = await pokiInvoices.bookingPayments(boss, booking.id);
  assert.deepEqual(list.map(function (p) { return [p.amount, !!p.reversed, p.canReverse]; }), [[3500, true, false], [1000, false, true]]);
});

test('refunds: charging them less pays back what was paid over; listed apart from payments', async function () {
  // Now 1000 paid of 3500. Leaving early: 3000 off the bill — 2500 of it clears what they owed, 500 goes back.
  var before = await pokiInvoices.bookingRefunds(boss, booking.id);
  var bill = before.bills.find(function (b) { return b.id === inv.id; });
  assert.deepEqual([bill.creditable, bill.amountPaid, bill.balanceDue, bill.overpaid], [3500, 1000, 2500, 0]);
  assert.deepEqual(before.refunds, []);
  await assert.rejects(pokiInvoices.createCreditNote(nobody, inv.id, { amount: 100, reason: 'x' }), function (e) { return e.code === 'forbidden'; });

  var made = await pokiInvoices.createCreditNote(pokiOnly, inv.id, { amount: 3000, refundAmount: 500, refundMethod: 'mobile_money', refundReference: 'ZQ-MOMO-1', reason: 'Leaving early: 2 months not used' });
  assert.deepEqual([made.invoice.balanceDue, made.creditNote.refundAmount], [0, 500]);
  var after = await pokiInvoices.bookingRefunds(boss, booking.id);
  assert.equal(after.refunds.length, 1);
  var r = after.refunds[0];
  assert.deepEqual([r.taken, r.refunded, r.method, r.reference, r.reason, r.invoiceNo, r.date], [3000, 500, 'mobile_money', 'ZQ-MOMO-1', 'Leaving early: 2 months not used', inv.invoice_no, day(0)]);
  var b = await poki.getBooking(boss, booking.id);
  assert.deepEqual([b.balanceTotal, b.paidTotal], [0, 500], 'nothing owed; 1000 paid less 500 given back');

  var pays = await pokiInvoices.bookingPayments(boss, booking.id);
  assert.ok(pays.every(function (p) { return !p.refund && p.amount > 0; }), 'the refund is not in the payments list');
  var p1000 = pays.find(function (p) { return p.amount === 1000; });
  assert.equal(p1000.canReverse, false, 'money went back from its bill: not offered for reversing');
  await assert.rejects(pokiInvoices.reversePayment(pokiOnly, p1000.id, { reason: 'x' }), function (e) { return e.code === 'conflict'; }, 'a payment partly refunded is not reversed');
});

test('the refund receipt: Poki\'s letterhead, the tenant, the bill before and after, how it went back', async function () {
  var refunds = (await pokiInvoices.bookingRefunds(boss, booking.id)).refunds;
  var rc = await pokiInvoices.refundReceipt(boss, refunds[0].id);
  assert.equal(rc.creditNo, refunds[0].creditNo);
  assert.deepEqual([rc.tenantName, rc.bookingNo, rc.unitCode, rc.invoiceNo], [MARK + ' Tenant', booking.bookingNo, MARK + '-A', inv.invoice_no]);
  assert.deepEqual([rc.chargedBefore, rc.taken, rc.chargedAfter, rc.refunded, rc.method, rc.reference, rc.balanceNow], [3500, 3000, 500, 500, 'mobile_money', 'ZQ-MOMO-1', 0]);
  assert.ok(rc.company && rc.company.name, 'headed by the company that billed the tenant');
  await assert.rejects(pokiInvoices.refundReceipt(boss, '00000000-0000-0000-0000-000000000000'), function (e) { return e.code === 'notfound'; });
  await assert.rejects(pokiInvoices.refundReceipt(Object.assign({}, boss, { can: function () { return false; } }), refunds[0].id), function (e) { return e.code === 'forbidden'; });
});

test('refund receipts on the Receipts page: each company\'s to whoever may see that company', async function () {
  var receipts = require('../src/services/receipts.service');
  var cn = (await pokiInvoices.bookingRefunds(boss, booking.id)).refunds[0];
  var mine = function (list) { return list.filter(function (x) { return x.id === cn.id; }); };
  var all = await receipts.refunds(boss);
  assert.equal(mine(all).length, 1, 'the boss sees the tenant\'s refund');
  var row = mine(all)[0];
  assert.deepEqual([row.creditNo, row.refunded, row.customerName, row.company.poki, row.bookingNo], [cn.creditNo, 500, MARK + ' Tenant', true, booking.bookingNo]);
  assert.equal(mine(await receipts.refunds(pokiOnly)).length, 1, 'Poki\'s manager sees Poki\'s refunds');
  assert.ok((await receipts.refunds(pokiOnly)).every(function (x) { return x.company.poki; }), 'and only Poki\'s');
  var bplOnly = Object.assign({}, boss, { can: function (p) { return p === 'invoice.read'; } });
  assert.equal(mine(await receipts.refunds(bplOnly)).length, 0, 'Bamboo Products\' staff do not see Poki\'s tenants');
  await assert.rejects(receipts.refunds(Object.assign({}, boss, { can: function () { return false; } })), function (e) { return e.code === 'forbidden'; });

  var rc = await receipts.refundReceipt(pokiOnly, cn.id);
  assert.deepEqual([rc.creditNo, rc.refunded, rc.chargedBefore, rc.chargedAfter], [cn.creditNo, 500, 3500, 500]);
  assert.ok(rc.company.name, 'with the letterhead');
  await assert.rejects(receipts.refundReceipt(bplOnly, cn.id), function (e) { return e.code === 'forbidden'; });
});

test('a tenant\'s file lists their refunds, each with its receipt', async function () {
  var tenantId = (await pool.query('SELECT tenant_id FROM poki_bookings WHERE id = $1', [booking.id])).rows[0].tenant_id;
  var list = await pokiInvoices.tenantRefunds(boss, tenantId);
  assert.equal(list.length, 1);
  assert.deepEqual([list[0].refunded, list[0].bookingNo, list[0].unitCode, list[0].reason], [500, booking.bookingNo, MARK + '-A', 'Leaving early: 2 months not used']);
  await assert.rejects(pokiInvoices.tenantRefunds(Object.assign({}, boss, { can: function () { return false; } }), tenantId), function (e) { return e.code === 'forbidden'; });
  await assert.rejects(pokiInvoices.tenantRefunds(boss, '00000000-0000-0000-0000-000000000000'), function (e) { return e.code === 'notfound'; });
});
