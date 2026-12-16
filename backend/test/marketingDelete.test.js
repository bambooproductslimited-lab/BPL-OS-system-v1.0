// Deleting marketing requests and routines (mkRequests.remove,
// mkRoutines.remove): the one who asked may delete theirs while it is new;
// once marketing starts, only marketing may. A routine deleted keeps the
// requests it made, unless asked to take those nobody started. On
// throwaway ZMD data.
var test = require('node:test');
var assert = require('node:assert/strict');
var { pool } = require('../src/db/pool');
var { buildContext } = require('../src/services/context.service');
var routines = require('../src/services/mkRoutines.service');
var requests = require('../src/services/mkRequests.service');
var S = require('../src/services/mkShared');

var boss, staff;
async function ctxFor(email) { return buildContext((await pool.query('SELECT id FROM users WHERE email = $1', [email])).rows[0].id); }
async function cleanup() {
  await pool.query("DELETE FROM notifications WHERE link IN (SELECT '/mkrequests?open=' || id FROM marketing_requests WHERE title LIKE 'ZMD%')");
  await pool.query("DELETE FROM marketing_requests WHERE title LIKE 'ZMD%'");
  await pool.query("DELETE FROM marketing_request_routines WHERE title LIKE 'ZMD%'");
}
async function exists(id) { return !!(await pool.query('SELECT 1 FROM marketing_requests WHERE id = $1', [id])).rows[0]; }

test.before(async function () {
  boss = await ctxFor('kelvin.duho@bplghana.com');
  staff = await ctxFor('alice.kamau@bplghana.com');
  await cleanup();
});
test.after(async function () { await cleanup(); await pool.end(); });

test('a request: its asker deletes it while new; once started, only marketing', async function () {
  var a = await requests.create(staff, { company: 'BPL', title: 'ZMD Flyer', kind: 'flyer' });
  await requests.comment(staff, a.id, { body: 'ZMD a note' });
  await requests.addLink(staff, a.id, { url: 'https://example.com/ref' });
  assert.deepEqual(await requests.remove(staff, a.id), { deleted: true });
  assert.equal(await exists(a.id), false);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM marketing_request_comments WHERE request_id = $1', [a.id])).rows[0].n, 0, 'its comments go with it');

  var b = await requests.create(staff, { company: 'BPL', title: 'ZMD Banner', kind: 'banner' });
  await requests.setStatus(boss, b.id, { status: 'in_progress' });
  await assert.rejects(requests.remove(staff, b.id), /only marketing can delete/);
  assert.equal(await exists(b.id), true);
  await requests.remove(boss, b.id);
  assert.equal(await exists(b.id), false);
  await assert.rejects(requests.get(boss, b.id), /not found/);
  assert.ok((await pool.query("SELECT 1 FROM audit_logs WHERE action = 'marketing.request.delete' AND entity_id = $1", [b.id])).rows[0], 'audited');
});

test('a routine: deleted, its requests stay; or those nobody started go with it', async function () {
  var today = S.todayIso();
  var wd = new Date(today + 'T00:00:00Z').getUTCDay();
  var one = await routines.create(boss, { company: 'BPL', title: 'ZMD Weekly post', every: 'week', weekdays: [wd] });
  var kept = (await pool.query('SELECT id FROM marketing_requests WHERE routine_id = $1', [one.id])).rows;
  assert.equal(kept.length, 1);
  assert.deepEqual(await routines.remove(boss, one.id), { deleted: true, requestsDeleted: 0 });
  assert.equal(await exists(kept[0].id), true, 'kept by default');

  var two = await routines.create(boss, { company: 'BPL', title: 'ZMD Daily story', every: 'week', weekdays: [wd] });
  var mine = (await pool.query('SELECT id FROM marketing_requests WHERE routine_id = $1', [two.id])).rows[0];
  var started = await requests.create(boss, { company: 'BPL', title: 'ZMD Story started' });
  await pool.query('UPDATE marketing_requests SET routine_id = $1, routine_on = $2 WHERE id = $3', [two.id, '2000-01-01', started.id]);
  await requests.setStatus(boss, started.id, { status: 'in_progress' });
  await assert.rejects(routines.remove(staff, two.id), /not yours|Only the one/);
  var res = await routines.remove(boss, two.id, { unstarted: '1' });
  assert.deepEqual(res, { deleted: true, requestsDeleted: 1 });
  assert.equal(await exists(mine.id), false, 'the new one went');
  assert.equal(await exists(started.id), true, 'the one under way stays');
  assert.equal((await pool.query('SELECT 1 FROM marketing_request_routines WHERE id = $1', [two.id])).rows.length, 0);
});
