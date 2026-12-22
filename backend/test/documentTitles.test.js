// A title typed in on an estimate or an invoice: kept, changed or cleared on
// edit, carried on to the quotation and invoice made from it, and heading the
// customer's copy. Without one, the page still reads "<Kind> for <customer>".
var test = require('node:test');
var assert = require('node:assert/strict');
var { pool } = require('../src/db/pool');
var customers = require('../src/services/customers.service');
var estimates = require('../src/services/estimates.service');
var quotations = require('../src/services/quotations.service');
var invoices = require('../src/services/invoices.service');
var shares = require('../src/services/shares.service');
var { buildContext } = require('../src/services/context.service');

var boss, cust;
var line = [{ description: 'Zqt panel', qty: 2, unitPrice: 50 }];
test.before(async function () {
  boss = await buildContext((await pool.query("SELECT id FROM users WHERE email = 'kelvin.duho@bplghana.com'")).rows[0].id);
  cust = await customers.create(boss, { name: 'Zqt Titles Co', phone: '0240000777', category: 'prospect' });
});
test.after(async function () {
  await pool.query('DELETE FROM payments WHERE customer_id = $1', [cust.id]);
  await pool.query("DELETE FROM document_line_items WHERE document_id IN (SELECT id FROM invoices WHERE customer_id = $1 UNION SELECT id FROM quotations WHERE customer_id = $1 UNION SELECT id FROM estimates WHERE customer_id = $1)", [cust.id]);
  await pool.query('DELETE FROM invoices WHERE customer_id = $1', [cust.id]);
  await pool.query('DELETE FROM quotations WHERE customer_id = $1', [cust.id]);
  await pool.query('DELETE FROM estimates WHERE customer_id = $1', [cust.id]);
  await pool.query('DELETE FROM customers WHERE id = $1', [cust.id]);
  await pool.end();
});

test('an estimate keeps its title, edits it, and passes it on to its quotation and invoice', async function () {
  var es = await estimates.create(boss, { customerId: cust.id, title: '  Zqt office fit-out  ', items: line });
  assert.equal(es.title, 'Zqt office fit-out');
  es = await estimates.update(boss, es.id, { customerId: cust.id, title: 'Zqt office fit-out, phase 1', items: line });
  assert.equal(es.title, 'Zqt office fit-out, phase 1');
  // An edit that does not send a title leaves it alone.
  es = await estimates.update(boss, es.id, { customerId: cust.id, items: line });
  assert.equal(es.title, 'Zqt office fit-out, phase 1');
  assert.equal((await shares.documentView('estimate', es.id)).title, 'Zqt office fit-out, phase 1');

  var q = await estimates.convertToQuotation(boss, es.id);
  assert.equal(q.title, 'Zqt office fit-out, phase 1');
  await quotations.setStatus(boss, q.id, 'sent');
  await quotations.setStatus(boss, q.id, 'accepted');
  var inv = await invoices.createFromQuotation(boss, q.id);
  assert.equal(inv.title, 'Zqt office fit-out, phase 1');
});

test('an estimate with no title makes the usual quotation; an invoice from it has none', async function () {
  var es = await estimates.create(boss, { customerId: cust.id, items: line });
  assert.equal(es.title, '');
  var q = await estimates.convertToQuotation(boss, es.id);
  assert.equal(q.title, 'Quotation for Zqt Titles Co');
  await quotations.setStatus(boss, q.id, 'sent');
  await quotations.setStatus(boss, q.id, 'accepted');
  assert.equal((await invoices.createFromQuotation(boss, q.id)).title, '');
});

test('an invoice typed in: title set, changed, cleared; too long is refused', async function () {
  var inv = await invoices.createManual(boss, { customerId: cust.id, title: 'Zqt December service', items: line });
  assert.equal(inv.title, 'Zqt December service');
  assert.equal((await shares.documentView('invoice', inv.id)).title, 'Zqt December service');
  inv = await invoices.update(boss, inv.id, { title: 'Zqt December service (revised)' });
  assert.equal(inv.title, 'Zqt December service (revised)');
  inv = await invoices.update(boss, inv.id, { dueDate: undefined });
  assert.equal(inv.title, 'Zqt December service (revised)');
  inv = await invoices.update(boss, inv.id, { title: '' });
  assert.equal(inv.title, '');
  await assert.rejects(invoices.createManual(boss, { customerId: cust.id, title: 'x'.repeat(121), items: line }), /under 120/);
});
