// The ways of paying a document shows (migration 0243): each invoice,
// quotation and estimate turns the bank account and mobile money on or off;
// the customer's copy (share link, PDF) shows only those. Left alone, an
// invoice shows both and a quotation or an estimate none, as before. Test
// data uses the Zqp customer.
var test = require('node:test');
var assert = require('node:assert/strict');
var { pool } = require('../src/db/pool');
var customers = require('../src/services/customers.service');
var quotations = require('../src/services/quotations.service');
var estimates = require('../src/services/estimates.service');
var invoices = require('../src/services/invoices.service');
var shares = require('../src/services/shares.service');
var { buildContext } = require('../src/services/context.service');

var boss, cust, before;
test.before(async function () {
  boss = await buildContext((await pool.query("SELECT id FROM users WHERE email = 'kelvin.duho@bplghana.com'")).rows[0].id);
  cust = await customers.create(boss, { name: 'Zqp Pay Ways', phone: '0240000701', category: 'active' });
  before = (await pool.query('SELECT commercial FROM settings WHERE id = 1')).rows[0].commercial;
  var c = JSON.parse(JSON.stringify(before || {}));
  c.paymentDetails = Object.assign({}, c.paymentDetails, { accountName: 'Zqp Account', accountNumber: '0011223344', bankName: 'Zqp Bank', momoProvider: 'MTN', momoName: 'Zqp Momo', momoNumber: '0240000799' });
  await pool.query('UPDATE settings SET commercial = $1 WHERE id = 1', [JSON.stringify(c)]);
});
test.after(async function () {
  await pool.query('UPDATE settings SET commercial = $1 WHERE id = 1', [JSON.stringify(before)]);
  var ids = "(SELECT id FROM invoices WHERE customer_id = $1) OR document_id IN (SELECT id FROM quotations WHERE customer_id = $1) OR document_id IN (SELECT id FROM estimates WHERE customer_id = $1)";
  await pool.query('DELETE FROM document_line_items WHERE document_id IN ' + ids, [cust.id]);
  await pool.query('DELETE FROM invoices WHERE customer_id = $1', [cust.id]);
  await pool.query('DELETE FROM quotations WHERE customer_id = $1', [cust.id]);
  await pool.query('DELETE FROM estimates WHERE customer_id = $1', [cust.id]);
  await pool.query('DELETE FROM customers WHERE id = $1', [cust.id]);
  await pool.end();
});
var item = [{ description: 'Zqp chair', qty: 1, unitPrice: 100 }];
async function shown(type, id) {
  var b = (await shares.documentView(type, id)).bankDetails;
  return b ? [b.accountNumber ? 'bank' : null, b.momoNumber ? 'momo' : null].filter(Boolean) : [];
}

test('left alone: an invoice shows both, a quotation and an estimate none', async function () {
  var inv = await invoices.createManual(boss, { customerId: cust.id, items: item });
  assert.equal(inv.payMethods, null);
  assert.deepEqual(await shown('invoice', inv.id), ['bank', 'momo']);
  var q = await quotations.create(boss, { customerId: cust.id, items: item });
  assert.deepEqual(await shown('quotation', q.id), []);
  var es = await estimates.create(boss, { customerId: cust.id, items: item });
  assert.deepEqual(await shown('estimate', es.id), []);
  var setUp = (await invoices.bankDetails(boss)).payMethods;
  assert.deepEqual([setUp.bank, setUp.momo, setUp.bankName, setUp.momoProvider], [true, true, 'Zqp Bank', 'MTN']);
});

test('each document turns a way of paying on or off, and the invoice from a quotation keeps it', async function () {
  var inv = await invoices.createManual(boss, { customerId: cust.id, items: item, payMethods: { bank: false, momo: true } });
  assert.deepEqual(inv.payMethods, { bank: false, momo: true });
  assert.deepEqual(await shown('invoice', inv.id), ['momo']);
  var changed = await invoices.update(boss, inv.id, { payMethods: { bank: true, momo: false } });
  assert.deepEqual(changed.payMethods, { bank: true, momo: false });
  assert.deepEqual(await shown('invoice', inv.id), ['bank']);
  assert.deepEqual((await invoices.update(boss, inv.id, { notes: 'Zqp note' })).payMethods, { bank: true, momo: false }, 'kept when not sent');

  var q = await quotations.create(boss, { customerId: cust.id, items: item, payMethods: { bank: true, momo: true } });
  assert.deepEqual(await shown('quotation', q.id), ['bank', 'momo']);
  q = await quotations.update(boss, q.id, { customerId: cust.id, items: item, payMethods: { bank: false, momo: true } });
  assert.deepEqual(await shown('quotation', q.id), ['momo']);
  await quotations.setStatus(boss, q.id, 'accepted');
  var fromQ = await invoices.createFromQuotation(boss, q.id);
  assert.deepEqual(fromQ.payMethods, { bank: false, momo: true });

  var es = await estimates.create(boss, { customerId: cust.id, items: item, payMethods: { bank: true, momo: false } });
  assert.deepEqual(await shown('estimate', es.id), ['bank']);
  var off = await estimates.update(boss, es.id, { customerId: cust.id, items: item, payMethods: { bank: false, momo: false } });
  assert.deepEqual(off.payMethods, { bank: false, momo: false });
  assert.deepEqual(await shown('estimate', es.id), [], 'both off: no box');
});
