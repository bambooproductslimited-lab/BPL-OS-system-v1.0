// One work order system with an entity for every WO (migration 0259,
// services/woEntities.js): BPL, Marketing, Property Management, Bamboo
// Garden and Star Bar, each its own board and numbers. A new WO must name
// its entity; one that looks like a WO already open on that board is
// stopped until someone says it is a separate job; the same request sent
// twice makes one WO; a cancelled WO keeps why. The connector's
// list_tasks, create_task, update_task and cancel_task work on every entity.
// Test data uses the Zqe prefix and is removed afterwards.
var test = require('node:test');
var assert = require('node:assert/strict');
var { pool } = require('../src/db/pool');
var tasks = require('../src/services/tasks.service');
var mwo = require('../src/services/maintenanceWorkOrders.service');
var woAll = require('../src/services/workOrdersAll.service');
var woRoutines = require('../src/services/woRoutines.service');
var tools = require('../src/ai/tools');
var { buildContext } = require('../src/services/context.service');

var boss;
async function ctxFor(email) { return buildContext((await pool.query('SELECT id FROM users WHERE email = $1', [email])).rows[0].id); }
async function rejects(p, code) { await assert.rejects(p, function (e) { return e.code === code; }); }
// A connector call as /mcp makes it: prepared, then run at once.
async function call(name, input) {
  var t = tools.get(name);
  if (t.kind === 'read') return t.run(boss, input);
  var prepared = await t.prepare(boss, input);
  return Object.assign(await t.execute(boss, prepared.payload), { summary: prepared.summary });
}

test.before(async function () { boss = await ctxFor('kelvin.duho@bplghana.com'); });
test.after(async function () {
  await pool.query("DELETE FROM tasks WHERE title LIKE 'Zqe%' OR description LIKE 'Zqe%'");
  await pool.query("DELETE FROM wo_routines WHERE name LIKE 'Zqe%'");
  await pool.query("DELETE FROM notifications WHERE body LIKE '%Zqe%' OR title LIKE '%Zqe%'");
  await pool.end();
});

test('a new WO must name its entity; each entity takes its own numbers', async function () {
  await rejects(tasks.create(boss, { title: 'Zqe no entity' }), 'invalid');
  await rejects(tasks.create(boss, { board: 'nowhere', title: 'Zqe odd entity' }), 'invalid');
  var bplNext = Number((await pool.query("SELECT last_value FROM tasks_wo_no_seq")).rows[0].last_value);
  var g = await tasks.create(boss, { board: 'garden', title: 'Zqe fix the garden gate' });
  var s = await tasks.create(boss, { board: 'starbar', title: 'Zqe new bar stools' });
  var s2 = await tasks.create(boss, { board: 'starbar', title: 'Zqe paint the terrace' });
  assert.match(g.number, /^BGWO-\d{4}$/);
  assert.match(s.number, /^SBWO-\d{4}$/);
  assert.equal(s2.woNo, s.woNo + 1, 'Star Bar counts on from its own last number');
  assert.equal(g.board, 'garden');
  assert.equal(Number((await pool.query("SELECT last_value FROM tasks_wo_no_seq")).rows[0].last_value), bplNext, "BPL's numbers are not used up");
  // On their own boards, and in the one list of everything, with the dashboard's counts.
  assert.ok((await tasks.list(boss, { scope: 'all', board: 'garden' })).some(function (t) { return t.id === g.id; }));
  assert.ok(!(await tasks.list(boss, { scope: 'all', board: 'bpl' })).some(function (t) { return t.id === g.id; }));
  var all = await woAll.list(boss, { scope: 'all' });
  var row = all.items.find(function (x) { return x.id === s.id; });
  assert.equal(row.kind, 'starbar');
  assert.equal(row.entity, 'Star Bar');
  var sb = all.summary.entities.find(function (e) { return e.kind === 'starbar'; });
  assert.ok(sb.open >= 2);
  assert.deepEqual(all.summary.entities.map(function (e) { return e.entity; }), ['BPL', 'Property Management', 'Marketing', 'Bamboo Garden', 'Star Bar']);
  assert.equal(all.summary.total.open, all.summary.entities.reduce(function (n, e) { return n + e.open; }, 0));
});

test('the same job open on the same board is stopped, unless it is a separate job', async function () {
  var first = await tasks.create(boss, { board: 'garden', title: 'Zqe replace the kitchen sink tap' });
  await rejects(tasks.create(boss, { board: 'garden', title: 'Zqe kitchen sink tap: replace' }), 'duplicate');
  // Another entity's board, a different job, or one said to be separate: saved.
  await tasks.create(boss, { board: 'starbar', title: 'Zqe replace the kitchen sink tap' });
  await tasks.create(boss, { board: 'garden', title: 'Zqe replace the kitchen door' });
  var again = await tasks.create(boss, { board: 'garden', title: 'Zqe replace the kitchen sink tap', allowDuplicate: true });
  assert.notEqual(again.id, first.id);
  // Once the open ones are closed, the same job can come round again.
  await tasks.setStatus(boss, first.id, 'cancelled', { reason: 'Zqe asked twice' });
  await tasks.setStatus(boss, again.id, 'cancelled', {});
  await tasks.create(boss, { board: 'garden', title: 'Zqe replace the kitchen sink tap' });
  // Property jobs: the same job at the same place.
  await mwo.create(boss, { description: 'Zqe aircon dripping in the office', location: 'Zqe Block A' });
  await rejects(mwo.create(boss, { description: 'Zqe aircon in the office dripping', location: 'Zqe Block A' }), 'duplicate');
  await mwo.create(boss, { description: 'Zqe aircon dripping in the office', location: 'Zqe Block B' });
});

test('the same request twice makes one WO; a cancelled WO keeps why', async function () {
  var a = await tasks.create(boss, { board: 'bpl', title: 'Zqe stack the slats', clientKey: 'zqe-key-1' });
  var b = await tasks.create(boss, { board: 'bpl', title: 'Zqe stack the slats', clientKey: 'zqe-key-1' });
  assert.equal(b.id, a.id);
  assert.equal(b.repeated, true);
  var c = await tasks.setStatus(boss, a.id, 'cancelled', { reason: 'Zqe the customer changed their mind' });
  assert.equal(c.cancelReason, 'Zqe the customer changed their mind');
  var log = (await pool.query("SELECT summary FROM audit_logs WHERE entity_id = $1 AND action = 'task.status' ORDER BY at DESC LIMIT 1", [a.id])).rows[0];
  assert.match(log.summary, /Reason: Zqe the customer changed their mind/);
  var back = await tasks.setStatus(boss, a.id, 'not_started', {});
  assert.equal(back.cancelReason, null, 'reopened, it has no cancel reason');
});

test('routines of Bamboo Garden make Bamboo Garden WOs', async function () {
  var r = await woRoutines.save(boss, null, { board: 'garden', name: 'Zqe deep clean the grill', everyDays: 7, nextOn: '2031-02-03' });
  var made = await woRoutines.order(boss, r.id);
  var wo = await tasks.get(boss, made.id || made.openTask.id);
  assert.equal(wo.board, 'garden');
  assert.match(wo.number, /^BGWO-/);
});

test('the connector issues, finds, changes and cancels WOs of the right entity', async function () {
  // No entity, or one that is not ours: refused, saying which there are.
  await rejects(call('create_task', { entity: 'Somewhere', title: 'Zqe x' }), 'invalid');
  var made = await call('create_task', { entity: 'Star Bar', title: 'Zqe fix the beer fridge', due_date: '2031-03-01', priority: 'high' });
  assert.match(made.message, /^Work order SBWO-\d{4} issued on Star Bar's board/);
  var number = /SBWO-\d{4}/.exec(made.message)[0];
  // Sent again (a retry): the one already issued, not a second.
  var again = await call('create_task', { entity: 'Star Bar', title: 'Zqe fix the beer fridge', due_date: '2031-03-01', priority: 'high' });
  assert.match(again.message || again.summary, new RegExp('already issued as ' + number, 'i'));
  // Asked differently on the same day: looks the same, so it is stopped until said to be separate.
  await rejects(call('create_task', { entity: 'Star Bar', title: 'Zqe beer fridge fix' }), 'duplicate');
  var separate = await call('create_task', { entity: 'Star Bar', title: 'Zqe beer fridge fix', separate_job: true });
  assert.match(separate.message, /SBWO-/);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM tasks WHERE board = 'starbar' AND title LIKE 'Zqe%fridge%'")).rows[0].n, 2);

  // Found by entity, and in full by number.
  var list = await call('list_tasks', { entity: 'Star Bar', query: 'fridge' });
  assert.ok(list.items.every(function (x) { return x.entity === 'Star Bar'; }));
  assert.ok(list.items.some(function (x) { return x.number === number; }));
  assert.ok(list.byEntity.find(function (e) { return e.entity === 'Star Bar'; }).open >= 2);
  var one = await call('list_tasks', { number: number.toLowerCase() });
  assert.equal(one.number, number);
  assert.equal(one.priority, 'high');

  // Changed: its due date and its status; it stays on Star Bar's board.
  await call('update_task', { number: number, due_date: '2031-03-05', status: 'in_progress' });
  var row = (await pool.query("SELECT board, status, due_date::text AS due FROM tasks WHERE board = 'starbar' AND title = 'Zqe fix the beer fridge'")).rows[0];
  assert.deepEqual(row, { board: 'starbar', status: 'in_progress', due: '2031-03-05' });
  await rejects(call('update_task', { number: number, status: 'cancelled' }), 'invalid');

  // Cancelled, with why.
  await call('cancel_task', { number: number, reason: 'Zqe the supplier fixed it' });
  var shut = await call('list_tasks', { number: number });
  assert.equal(shut.status, 'cancelled');
  assert.equal(shut.cancelReason, 'Zqe the supplier fixed it');
  await rejects(call('cancel_task', { number: number, reason: 'again' }), 'invalid');

  // Property Management: a job at a place, then called off.
  var job = await call('create_task', { entity: 'Property Management', title: 'Zqe leaking roof', location: 'Zqe Warehouse', priority: 'urgent' });
  var ref = /PWO-\d{4}/.exec(job.message)[0];
  await call('cancel_task', { number: ref, reason: 'Zqe a duplicate of a call' });
  var gone = await call('list_tasks', { number: ref });
  assert.equal(gone.status, 'cancelled');
  assert.match(gone.notes, /Cancelled: Zqe a duplicate of a call/);
  await rejects(call('list_tasks', { number: 'SBWO-9999' }), 'notfound');
});
