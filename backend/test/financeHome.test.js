// Finance home (GET /api/finance-home, financeHome.service.js): what is
// waiting in Finance, each part only for whoever may see it. Made-up
// supplier bills marked ZFH.
var test = require('node:test');
var assert = require('node:assert/strict');
var app = require('../src/app');
var { pool } = require('../src/db/pool');
var bills = require('../src/services/bills.service');
var fh = require('../src/services/financeHome.service');
var { buildContext } = require('../src/services/context.service');

var server, base, token, boss, bpl;
function day(n) { var d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function only(ctx, perms) { return Object.assign({}, ctx, { can: function (p) { return perms.indexOf(p) >= 0; } }); }

async function cleanUp() {
  await pool.query("DELETE FROM supplier_bill_payments WHERE bill_id IN (SELECT id FROM supplier_bills WHERE supplier_name LIKE 'ZFH%')");
  await pool.query("DELETE FROM supplier_bills WHERE supplier_name LIKE 'ZFH%'");
  await pool.query("DELETE FROM notifications WHERE title LIKE '%ZFH%' OR body LIKE '%ZFH%'");
}
test.before(async function () {
  await cleanUp();
  server = app.listen(0);
  await new Promise(function (r) { server.on('listening', r); });
  base = 'http://127.0.0.1:' + server.address().port;
  token = (await (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'kelvin.duho@bplghana.com', password: 'bamboo123' }) })).json()).token;
  boss = await buildContext((await pool.query("SELECT id FROM users WHERE email = 'kelvin.duho@bplghana.com'")).rows[0].id);
  bpl = (await pool.query("SELECT id FROM companies WHERE code = 'BPL'")).rows[0].id;
});
test.after(async function () { if (server) server.close(); await cleanUp(); await pool.end(); });

test('a supplier bill past its day is on Finance home, for whoever sees bills', async function () {
  await bills.save(boss, { companyId: bpl, supplierName: 'ZFH Timber Ltd', amount: 120, billDate: day(-20), dueDate: day(-2) });
  var r = await fetch(base + '/api/finance-home', { headers: { Authorization: 'Bearer ' + token } });
  assert.equal(r.status, 200);
  var home = await r.json();
  var late = home.items.find(function (x) { return x.kind === 'billsOverdue'; });
  assert.ok(late && late.n >= 1 && late.amount >= 120, 'the overdue bills, with what is owed on them');
  assert.deepEqual([late.area, late.tone, late.link], ['bills', 'bad', '/bills']);
  var rank = { bad: 0, warn: 1, info: 2 };
  assert.ok(home.items.every(function (x, i) { return i === 0 || rank[home.items[i - 1].tone] <= rank[x.tone]; }), 'late things first');
});

test('each part only for whoever may see it; someone with no part of Finance is refused', async function () {
  var clerk = await fh.home(only(boss, ['bill.read']));
  assert.ok(clerk.items.length >= 1);
  assert.ok(clerk.items.every(function (x) { return x.area === 'bills'; }), 'bills only');
  assert.ok(!clerk.items.some(function (x) { return x.kind === 'billsApprove'; }), 'approving is for those who approve');
  await assert.rejects(fh.home(only(boss, [])), function (e) { return e.code === 'forbidden'; }, 'no part of Finance: refused');
  var reportsOnly = await fh.home(only(boss, ['report.read']));
  assert.deepEqual(reportsOnly, { items: [], skipped: [] }, 'reports only: nothing to act on');
});

test('a part that cannot be read is left out, and the rest still come', async function () {
  var broken = only(boss, ['bill.read', 'bank.manage']);
  var bank = require('../src/services/bank.service');
  var real = bank.overview;
  bank.overview = async function () { throw new Error('ZFH bank down'); };
  try {
    var home = await fh.home(broken);
    assert.deepEqual(home.skipped, ['bank']);
    assert.ok(home.items.some(function (x) { return x.area === 'bills'; }));
  } finally { bank.overview = real; }
});
