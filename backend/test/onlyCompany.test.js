// One company only (src/db/onlyCompany.js, bootstrap ONLY_COMPANY_CODE /
// ONLY_COMPANY_NAME): it changes nothing unless asked with both, with a
// proper code, on a database not yet in use; and the screens outside
// Poki's own work without Poki (poki.service pokiCompanyIdOrNone). The
// change itself was checked on an empty database: migrations, then
// bootstrap with RSB / Royal Sports Bar → that company alone.
var test = require('node:test');
var assert = require('node:assert/strict');
var { pool, withTransaction } = require('../src/db/pool');
var { ensureOnlyCompany } = require('../src/db/onlyCompany');
var poki = require('../src/services/poki.service');

test.after(async function () { await pool.end(); });

test('nothing changes unless asked with a code and a name, on a database not in use', async function () {
  var before = (await pool.query('SELECT code, name FROM companies ORDER BY code')).rows;
  var said = [];
  var log = function (m) { said.push(m); };
  await withTransaction(async function (client) {
    assert.deepEqual(await ensureOnlyCompany(client, { log: log }), { skipped: 'not asked' });
    assert.deepEqual(await ensureOnlyCompany(client, { code: 'ZQOC', log: log }), { skipped: 'half set' });
    assert.deepEqual(await ensureOnlyCompany(client, { code: 'Z Q!', name: 'Zq Only', log: log }), { skipped: 'bad code' });
    // This database has other companies and is in use: left alone, and the log says why.
    var r = await ensureOnlyCompany(client, { code: 'zqoc', name: ' Zq   Only ', log: log });
    assert.ok(r.skipped === 'other companies' || r.skipped === 'in use');
    // A company already there with that code: done already.
    var bpl = await ensureOnlyCompany(client, { code: 'BPL', name: 'Zq Only', log: log });
    assert.equal(bpl.skipped, 'already set up');
  });
  assert.ok(said.some(function (m) { return /nothing changed/.test(m); }));
  assert.deepEqual((await pool.query('SELECT code, name FROM companies ORDER BY code')).rows, before);
});

test('screens outside Poki\'s own: Poki\'s id when it exists, else an id no row has', async function () {
  var real = await poki.pokiCompanyId();
  assert.equal(await poki.pokiCompanyIdOrNone(), real);
  // As in a database without Poki: inside a transaction, rolled back.
  var client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("UPDATE companies SET code = 'ZQPKX' WHERE code = 'PKI'");
    await assert.rejects(poki.pokiCompanyId(client), /Poki company record is missing/);
    var none = await poki.pokiCompanyIdOrNone(client);
    assert.equal(none, '00000000-0000-0000-0000-000000000000');
    assert.equal((await client.query('SELECT count(*)::int AS n FROM companies WHERE id = $1', [none])).rows[0].n, 0);
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
});
