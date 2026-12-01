/*
 * The bank account boxed at the foot of every invoice: from Billing settings
 * (How clients pay), on the invoice preview, the page behind a share link and
 * the emailed PDF; not on a sister company's (Poki) bills; and the made-up
 * account the system was first set up with cleared (migration 0228). Made-up
 * bank details only; the settings are changed field by field, never replaced,
 * so the payment instructions every new invoice takes stay while other tests
 * run.
 */
var test = require('node:test');
var assert = require('node:assert/strict');
var fs = require('fs');
var path = require('path');
var app = require('../src/app');
var { pool } = require('../src/db/pool');
var settings = require('../src/services/commercialSettings.service');
var invoices = require('../src/services/invoices.service');
var shares = require('../src/services/shares.service');
var documentPdf = require('../src/services/documentPdf.service');
var { buildContext } = require('../src/services/context.service');

var server, base, token, boss, had, invId;
var ZQ = {
  accountName: 'ZQ TEST PRODUCTS LTD', accountType: 'Current cedi account', accountNumber: '0000111122223',
  bankName: 'Zq Test Bank PLC', branch: 'Zq Main', bankAddress: '1 Test Lane, Zq Town', swift: 'ZQTBGHAC', sortCode: '990001',
  momoProvider: '', momoName: '', momoNumber: '', momoBranch: ''
};

test.before(async function () {
  server = app.listen(0);
  await new Promise(function (r) { server.on('listening', r); });
  base = 'http://127.0.0.1:' + server.address().port;
  token = (await (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'kelvin.duho@bplghana.com', password: 'bamboo123' }) })).json()).token;
  boss = await buildContext((await pool.query("SELECT id FROM users WHERE email = 'kelvin.duho@bplghana.com'")).rows[0].id);
  had = (await pool.query("SELECT commercial->'paymentDetails' AS pd FROM settings WHERE id = 1")).rows[0].pd;
  // Its own invoice of Bamboo Products, for a made-up customer (ZBB), so no
  // other test takes it away mid-run.
  var cust = (await pool.query("INSERT INTO customers (name, email) VALUES ('ZBB Box Buyers', 'zbb@example.com') RETURNING id")).rows[0].id;
  invId = (await invoices.createManual(boss, { customerId: cust, items: [{ description: 'ZBB poles', qty: 2, unitPrice: 50 }] })).id;
});
test.after(async function () {
  if (server) server.close();
  var zbb = "(SELECT id FROM invoices WHERE customer_id IN (SELECT id FROM customers WHERE name LIKE 'ZBB%'))";
  await pool.query("DELETE FROM document_line_items WHERE document_type = 'invoice' AND document_id IN " + zbb);
  await pool.query('DELETE FROM document_emails WHERE document_id IN ' + zbb).catch(function () {});
  await pool.query('DELETE FROM invoices WHERE id IN ' + zbb);
  await pool.query("DELETE FROM customers WHERE name LIKE 'ZBB%'");
  await pool.query("UPDATE settings SET commercial = jsonb_set(commercial, '{paymentDetails}', $1::jsonb) WHERE id = 1", [JSON.stringify(had || {})]);
  await pool.end();
});

test('none filled in: no box', async function () {
  await settings.save(boss, { paymentDetails: { bankName: '', accountName: '', accountType: '', accountNumber: '', branch: '', bankAddress: '', swift: '', sortCode: '', momoProvider: '', momoNumber: '' } });
  assert.equal(await settings.bankDetailsFor(null), null);
});

test('the account from Billing settings, on the invoice preview and the customer\'s copy', async function () {
  var saved = await settings.save(boss, { paymentDetails: Object.assign({}, ZQ, { bankAddress: '  ' + ZQ.bankAddress + '  ' }) });
  assert.equal(saved.paymentDetails.bankAddress, ZQ.bankAddress, 'kept, trimmed');
  assert.equal(saved.paymentDetails.sortCode, ZQ.sortCode);
  await assert.rejects(settings.save(boss, { paymentDetails: { sortCode: 'x'.repeat(21) } }), /too long \(sortCode/);

  var res = await fetch(base + '/api/invoices/bank-details', { headers: { Authorization: 'Bearer ' + token } });
  assert.equal(res.status, 200);
  var b = (await res.json()).bankDetails;
  assert.deepEqual(b, { accountName: ZQ.accountName, accountType: ZQ.accountType, accountNumber: ZQ.accountNumber, bankName: ZQ.bankName, branch: ZQ.branch, bankAddress: ZQ.bankAddress, swift: ZQ.swift, sortCode: ZQ.sortCode });

  var inv = { id: invId };
  assert.ok(inv, 'an invoice of Bamboo Products to look at');
  var view = await shares.documentView('invoice', inv.id);
  assert.equal(view.bankDetails.accountNumber, ZQ.accountNumber);
  var made = await documentPdf.documentPdf('invoice', inv.id);
  assert.ok(made.buffer.length > 1000, 'the PDF is drawn with the box');
  assert.equal(made.view.bankDetails.swift, ZQ.swift);

  var q = (await pool.query('SELECT id FROM quotations LIMIT 1')).rows[0];
  if (q) assert.equal((await shares.documentView('quotation', q.id)).bankDetails, null, 'a quotation has none');
});

test('a sister company\'s bills are paid into its own account: no Bamboo Products box', async function () {
  var poki = (await pool.query("SELECT id FROM companies WHERE code = 'PKI'")).rows[0];
  assert.ok(poki);
  assert.equal(await settings.bankDetailsFor(poki.id), null);
  var bpl = (await pool.query("SELECT id FROM companies WHERE code = 'BPL'")).rows[0];
  assert.equal((await settings.bankDetailsFor(bpl.id)).accountNumber, ZQ.accountNumber);
});

test('the mobile money account, with its name and branch, under the bank; or alone', async function () {
  await settings.save(boss, { paymentDetails: Object.assign({}, ZQ, { momoProvider: 'Zq Money', momoName: 'ZQ AND PARTNERS', momoNumber: '020 000 0000', momoBranch: 'Zq Comm. 1' }) });
  var both = await settings.bankDetailsFor(null);
  assert.deepEqual([both.accountNumber, both.momoProvider, both.momoName, both.momoNumber, both.momoBranch], [ZQ.accountNumber, 'Zq Money', 'ZQ AND PARTNERS', '020 000 0000', 'Zq Comm. 1']);
  await assert.rejects(settings.save(boss, { paymentDetails: { momoBranch: 'x'.repeat(121) } }), /too long \(momoBranch/);
  var inv = { id: invId };
  var made = await documentPdf.documentPdf('invoice', inv.id);
  assert.equal(made.view.bankDetails.momoName, 'ZQ AND PARTNERS', 'both sections drawn');

  await settings.save(boss, { paymentDetails: { accountNumber: '', bankName: '' } });
  var b = await settings.bankDetailsFor(null);
  assert.deepEqual([b.momoProvider, b.momoNumber, b.accountNumber], ['Zq Money', '020 000 0000', undefined], 'mobile money alone is enough for a box');
  await documentPdf.documentPdf('invoice', inv.id);
});

test('migration 0228: the made-up starting account is cleared, a real one is left alone', async function () {
  var sql = fs.readFileSync(path.join(__dirname, '..', 'src', 'db', 'migrations', '0228_invoice_bank_box.up.sql'), 'utf8');
  var demo = { bankName: 'Ghana Commercial Bank', accountName: 'Bamboo Products Limited', accountNumber: '1021304050607', branch: 'Tema Branch', swift: 'GHCBGHAC', momoProvider: 'MTN Mobile Money', momoNumber: '024 700 1122', instructions: 'Quote the invoice number.' };
  await pool.query("UPDATE settings SET commercial = jsonb_set(commercial, '{paymentDetails}', (commercial->'paymentDetails') || $1::jsonb) WHERE id = 1", [JSON.stringify(demo)]);
  await pool.query(sql);
  var pd = (await pool.query("SELECT commercial->'paymentDetails' AS pd FROM settings WHERE id = 1")).rows[0].pd;
  assert.deepEqual([pd.bankName, pd.accountNumber, pd.swift, pd.momoNumber, pd.instructions], ['', '', '', '', 'Quote the invoice number.']);
  assert.equal(await settings.bankDetailsFor(null), null);

  await pool.query("UPDATE settings SET commercial = jsonb_set(commercial, '{paymentDetails}', (commercial->'paymentDetails') || $1::jsonb) WHERE id = 1", [JSON.stringify(ZQ)]);
  await pool.query(sql);
  assert.equal((await settings.bankDetailsFor(null)).accountNumber, ZQ.accountNumber, 'left alone');
});
