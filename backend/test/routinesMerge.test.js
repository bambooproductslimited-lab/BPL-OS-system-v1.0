// Every routine lives in the one routines table (wo_routines): Property
// Mgmt.'s as board 'property' (migration 0255). maint_routines and
// maint_routine_log are views over them; the Factory/Marketing routines
// never pick them up.
var test = require('node:test');
var assert = require('node:assert/strict');
var { pool } = require('../src/db/pool');
var mwo = require('../src/services/maintenanceWorkOrders.service');
var routines = require('../src/services/woRoutines.service');
var { buildContext } = require('../src/services/context.service');

var boss, rt;

async function ctxFor(email) { return buildContext((await pool.query('SELECT id FROM users WHERE email = $1', [email])).rows[0].id); }
function day(n) { var d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }

test.before(async function () { boss = await ctxFor('kelvin.duho@bplghana.com'); });
test.after(async function () {
  if (rt) {
    await pool.query("DELETE FROM task_assignees WHERE task_id IN (SELECT id FROM tasks WHERE maint_routine_id = $1 OR routine_id = $1)", [rt.id]);
    await pool.query('DELETE FROM tasks WHERE maint_routine_id = $1 OR routine_id = $1', [rt.id]);
    await pool.query('DELETE FROM wo_routines WHERE id = $1', [rt.id]);
  }
  await pool.end();
});

test('a property routine is a row of the one routines table', async function () {
  rt = await mwo.saveRoutine(boss, null, { name: 'Zq merge routine: gutters', location: 'BPL', category: 'plumbing', everyDays: 30, assignedToId: boss.employee.id });
  var row = (await pool.query('SELECT board, ref, category, assignee_ids FROM wo_routines WHERE id = $1', [rt.id])).rows[0];
  assert.equal(row.board, 'property');
  assert.equal(row.category, 'plumbing');
  assert.deepEqual(row.assignee_ids, [boss.employee.id], 'the one it is given to is its team');
  var kinds = (await pool.query("SELECT relname, relkind FROM pg_class WHERE relname IN ('maint_routines', 'maint_routine_log') ORDER BY relname")).rows;
  assert.deepEqual(kinds.map(function (k) { return k.relkind; }), ['v', 'v'], 'the old names are only views now');
});

test('the Factory and Marketing routines never show or handle it', async function () {
  var bpl = await routines.list(boss, 'bpl');
  var mk = await routines.list(boss, 'marketing');
  [].concat(bpl.items || bpl, mk.items || mk).forEach(function (r) { assert.notEqual(r.id, rt.id); });
  await assert.rejects(routines.archive(boss, rt.id, true), /no longer exists/);
  await assert.rejects(routines.remove(boss, rt.id), /no longer exists/);
  // Due now: the Factory runner leaves it to Property's own.
  await pool.query('UPDATE wo_routines SET next_on = $2 WHERE id = $1', [rt.id, day(0)]);
  await routines.runDue();
  var made = (await pool.query('SELECT count(*)::int AS n FROM tasks WHERE routine_id = $1', [rt.id])).rows[0].n;
  assert.equal(made, 0, 'no Factory WO made from a property routine');
});

test('marking it done on the property side is logged in the one log', async function () {
  await mwo.routineDone(boss, rt.id, { doneOn: day(0) });
  var log = (await pool.query('SELECT count(*)::int AS n FROM wo_routine_log WHERE routine_id = $1', [rt.id])).rows[0].n;
  assert.equal(log, 1);
  var viaView = (await pool.query('SELECT count(*)::int AS n FROM maint_routine_log WHERE routine_id = $1', [rt.id])).rows[0].n;
  assert.equal(viaView, 1);
});
