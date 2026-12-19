// Routines of BPL's and Marketing's work orders (migration 0247): each
// board its own, RT numbers per board, a work order made by itself as the
// day comes close (once), completing it moves the next day on, and done by
// hand with nothing open.
var test = require('node:test');
var assert = require('node:assert/strict');
var { pool } = require('../src/db/pool');
var tasks = require('../src/services/tasks.service');
var routines = require('../src/services/woRoutines.service');
var { buildContext } = require('../src/services/context.service');

var boss, worker, workerId, staff, staffId;
async function ctxFor(email) { return buildContext((await pool.query('SELECT id FROM users WHERE email = $1', [email])).rows[0].id); }
function today() { return new Date().toISOString().slice(0, 10); }
function addDays(iso, n) { var d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }

test.before(async function () {
  boss = await ctxFor('kelvin.duho@bplghana.com');
  worker = await ctxFor('samuel.kiptoo@bplghana.com');
  workerId = worker.employee.id;
  staff = await ctxFor('alice.kamau@bplghana.com');
  staffId = staff.employee.id;
});
test.after(async function () {
  await pool.query("DELETE FROM tasks WHERE routine_id IN (SELECT id FROM wo_routines WHERE name LIKE 'Rtx %')");
  await pool.query("DELETE FROM wo_routines WHERE name LIKE 'Rtx %'");
  await pool.query("DELETE FROM notifications WHERE body LIKE 'Rtx %'");
  await pool.end();
});

test('a routine becomes a work order by itself as its day comes close, and completing it moves the day on', async function () {
  var last = addDays(today(), -6);
  var r = await routines.save(boss, null, { board: 'marketing', name: 'Rtx weekly social posts', everyDays: 7, lastDoneOn: last, assigneeIds: [workerId], priority: 'high' });
  assert.equal(r.board, 'marketing');
  assert.match(r.ref, /^RT-\d{3}$/);
  assert.equal(r.nextOn, addDays(last, 7));
  var b = await routines.save(boss, null, { board: 'bpl', name: 'Rtx sharpen the saws', everyDays: 30 });
  assert.equal(b.nextOn, today());

  // Each board lists its own.
  assert.ok((await routines.list(boss, 'marketing')).some(function (x) { return x.id === r.id; }));
  assert.ok(!(await routines.list(boss, 'bpl')).some(function (x) { return x.id === r.id; }));
  // The team sees it; someone not on it does not.
  assert.ok((await routines.list(worker, 'marketing')).some(function (x) { return x.id === r.id; }));

  assert.ok(await routines.runDue() >= 2);
  assert.equal(await routines.runDue(), 0, 'only once while its work order is open');
  var after = (await routines.list(boss, 'marketing')).find(function (x) { return x.id === r.id; });
  assert.ok(after.openTask);
  assert.match(after.openTask.number, /^MWO-/);
  var wo = await tasks.get(boss, after.openTask.id);
  assert.equal(wo.board, 'marketing');
  assert.equal(wo.routineId, r.id);
  assert.equal(wo.autoMade, true);
  assert.equal(wo.priority, 'high');
  assert.equal(wo.dueDate, r.nextOn);
  assert.deepEqual(wo.assigneeIds, [workerId]);
  var told = (await pool.query("SELECT link FROM notifications WHERE employee_id = $1 AND body LIKE 'Rtx weekly%'", [workerId])).rows;
  assert.equal(told[0].link, '/marketing-wo?open=' + wo.id);

  // Done by hand is refused while the work order is open.
  await assert.rejects(routines.done(worker, r.id, {}), /complete that work order/);
  await tasks.setStatus(worker, wo.id, 'completed', {});
  var moved = (await routines.list(boss, 'marketing')).find(function (x) { return x.id === r.id; });
  assert.equal(moved.lastDoneOn, today());
  assert.equal(moved.nextOn, addDays(r.nextOn, 7), 'done a day early, it keeps to its own day');
  assert.equal(moved.openTask, null);
  assert.equal(moved.timesDone, 1);
});

test('done by hand, made a work order on request, put away and deleted', async function () {
  var r = await routines.save(boss, null, { board: 'bpl', name: 'Rtx oil the press', everyDays: 14, assigneeIds: [staffId] });
  // Someone on it who does not manage work orders sees it and may mark it done, but not change it.
  assert.ok((await routines.list(staff, 'bpl')).some(function (x) { return x.id === r.id; }));
  var d = await routines.done(staff, r.id, { on: today() });
  assert.equal(d.nextOn, addDays(today(), 14));
  await assert.rejects(routines.save(staff, r.id, { name: 'Rtx nope' }), /task.manage/);
  var other = await routines.save(boss, null, { board: 'bpl', name: 'Rtx not hers', everyDays: 5 });
  assert.ok(!(await routines.list(staff, 'bpl')).some(function (x) { return x.id === other.id; }));
  await assert.rejects(routines.done(staff, other.id, {}), /Only the work order managers/);
  var wo = await routines.order(boss, r.id);
  assert.match(wo.number, /^WO-/);
  assert.equal(wo.routineId, r.id);
  await assert.rejects(routines.order(boss, r.id), /already has a work order/);
  var away = await routines.archive(boss, r.id, true);
  assert.equal(away.archived, true);
  await routines.remove(boss, r.id);
  // The work order it made stays.
  assert.equal((await tasks.get(boss, wo.id)).routineId, null);
});

test('the connector lists and saves a board\'s routines, by RT number, only for task.manage', async function () {
  var tools = require('../src/ai/tools');
  var save = tools.get('save_wo_routine'), list = tools.get('list_wo_routines');
  assert.ok(tools.toolsFor(boss).indexOf(save) >= 0);
  assert.equal(tools.toolsFor(staff).indexOf(save), -1, 'someone without task.manage is not offered it');
  var next = addDays(today(), 3);
  var prep = await save.prepare(boss, { board: 'marketing', name: 'Rtx weekly pulse', every_days: 7, next_on: next, team: ['Samuel Kiptoo'], when: 'Every week' });
  assert.match(prep.summary, /^Add a marketing routine "Rtx weekly pulse", every 7 days, next on \w+day /);
  var done = await save.execute(boss, prep.payload);
  assert.match(done.message, /^Added routine RT-\d+ "Rtx weekly pulse", next on/);
  var seen = (await list.run(boss, { board: 'marketing' })).items.filter(function (r) { return r.name === 'Rtx weekly pulse'; });
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0].team, ['Samuel Kiptoo']);
  assert.equal(seen[0].nextOn, next);
  assert.equal(seen[0].everyDays, 7);
  var ref = seen[0].ref;

  var change = await save.prepare(boss, { board: 'marketing', routine: ref, team: ['Alice Kamau', 'Samuel Kiptoo'] });
  assert.match(change.summary, new RegExp('^Change marketing routine ' + ref + ' "Rtx weekly pulse": team Alice Kamau, Samuel Kiptoo\\.$'));
  await save.execute(boss, change.payload);
  var after = (await list.run(boss, { board: 'marketing' })).items.find(function (r) { return r.ref === ref; });
  assert.equal(after.team.length, 2);
  assert.equal(after.nextOn, next, 'changing the team keeps its next day');

  await save.execute(boss, (await save.prepare(boss, { board: 'marketing', routine: ref, put_away: true })).payload);
  assert.equal((await list.run(boss, { board: 'marketing' })).items.some(function (r) { return r.ref === ref; }), false);
  assert.equal((await list.run(boss, { board: 'marketing', include_put_away: true })).items.find(function (r) { return r.ref === ref; }).putAway, true);
  await assert.rejects(save.prepare(boss, { board: 'marketing', routine: 'RT-9999' }), /no routine RT-9999/);
});

test('a routine keeps to its own day whether done early, late or very late', async function () {
  var monday = addDays(today(), 2);
  var r = await routines.save(boss, null, { board: 'marketing', name: 'Rtx keeps its day', everyDays: 7, nextOn: monday });
  // Done two days early: next is a week after its day, not after the day done.
  var early = await routines.done(boss, r.id, { on: today() });
  assert.equal(early.nextOn, addDays(monday, 7));
  // Done again the same day: it does not skip a further week.
  assert.equal((await routines.done(boss, r.id, { on: today() })).nextOn, addDays(monday, 7));
  // Late: its day set three weeks and a day ago, done today — the next of its days after today.
  var late = await routines.save(boss, null, { board: 'marketing', name: 'Rtx late one', everyDays: 7, nextOn: addDays(today(), -22) });
  assert.equal((await routines.done(boss, late.id, { on: today() })).nextOn, addDays(today(), 6));
  // One day late: the same weekday next week.
  var day = await routines.save(boss, null, { board: 'marketing', name: 'Rtx a day late', everyDays: 7, nextOn: addDays(today(), -1) });
  assert.equal((await routines.done(boss, day.id, { on: today() })).nextOn, addDays(today(), 6));
});
