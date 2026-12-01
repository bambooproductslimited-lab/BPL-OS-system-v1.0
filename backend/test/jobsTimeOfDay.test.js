// Jobs (maintenance work orders) and routines: done without a photo when
// none is taken; planned for the morning, afternoon or evening of their day,
// and My Jobs in that order; and a place written as the factory saved as BPL
// (migration 0229 did it for those before). Made-up jobs marked Ztod.
var test = require('node:test');
var assert = require('node:assert/strict');
var fs = require('fs');
var path = require('path');
var { pool } = require('../src/db/pool');
var mwo = require('../src/services/maintenanceWorkOrders.service');
var { buildContext } = require('../src/services/context.service');

var boss, worker, reader, bplId;

async function ctxFor(email) { return buildContext((await pool.query('SELECT id FROM users WHERE email = $1', [email])).rows[0].id); }
function today() { return new Date().toISOString().slice(0, 10); }
function addDays(iso, n) { var d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
async function rejects(p, code) { await assert.rejects(p, function (e) { return e.code === code; }); }
var PHOTO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

async function cleanUp() {
  await pool.query("DELETE FROM stored_files WHERE ('db:' || id) IN (SELECT p->>'key' FROM maint_work_orders w, jsonb_array_elements(w.done_photos) p WHERE w.description LIKE '%Ztod%')");
  await pool.query("DELETE FROM maint_routine_log WHERE routine_id IN (SELECT id FROM maint_routines WHERE name LIKE 'Ztod%')");
  await pool.query("DELETE FROM maint_work_orders WHERE description LIKE '%Ztod%'");
  await pool.query("DELETE FROM maint_routines WHERE name LIKE 'Ztod%'");
  await pool.query("DELETE FROM notifications WHERE title LIKE '%Ztod%' OR body LIKE '%Ztod%'");
}
test.before(async function () {
  boss = await ctxFor('kelvin.duho@bplghana.com');
  worker = await ctxFor('samuel.kiptoo@bplghana.com');
  reader = await ctxFor('alice.kamau@bplghana.com'); // asks for jobs, plans none
  bplId = (await pool.query("SELECT id FROM companies WHERE code = 'BPL'")).rows[0].id;
  await cleanUp();
});
test.after(async function () { await cleanUp(); await pool.end(); });

test('a job is done without a photo too; one taken is kept', async function () {
  var a = await mwo.create(boss, { description: 'Ztod fan bearing', location: 'BPL', assignedToId: worker.employee.id, scheduledOn: today() });
  var done = await mwo.setStatus(worker, a.id, { status: 'completed', note: 'Ztod no camera today' });
  assert.equal(done.status, 'completed');
  assert.deepEqual(done.donePhotos, []);
  var b = await mwo.create(boss, { description: 'Ztod door hinge', location: 'BPL', assignedToId: worker.employee.id, scheduledOn: today() });
  assert.equal((await mwo.setStatus(worker, b.id, { status: 'completed', photos: [PHOTO] })).donePhotos.length, 1);

  // A routine done by hand, no photo either.
  var rt = await mwo.saveRoutine(boss, null, { name: 'Ztod oil the press', location: 'BPL', everyDays: 7, assignedToId: worker.employee.id, lastDoneOn: addDays(today(), -7) });
  var r = await mwo.routineDone(worker, rt.id, {});
  assert.equal(r.lastDoneOn, today());
  assert.equal(r.nextOn, addDays(today(), 7));
});

test('morning, afternoon or evening of its day: set, changed, carried by a routine\'s job; My Jobs in that order', async function () {
  await rejects(mwo.create(boss, { description: 'Ztod bad part', timeOfDay: 'night', scheduledOn: today() }), 'invalid');
  var day = addDays(today(), 1);
  var eve = await mwo.create(boss, { description: 'Ztod lights check', location: 'BPL', assignedToId: worker.employee.id, scheduledOn: day, timeOfDay: 'evening' });
  assert.equal(eve.timeOfDay, 'evening');
  var any = await mwo.create(boss, { description: 'Ztod tidy the store', location: 'BPL', assignedToId: worker.employee.id, scheduledOn: day });
  assert.equal(any.timeOfDay, null, 'none: any time that day');
  var aft = await mwo.create(boss, { description: 'Ztod pump service', location: 'Star Bar', assignedToId: worker.employee.id, scheduledOn: day, timeOfDay: 'morning' });
  assert.equal((await mwo.update(boss, aft.id, { timeOfDay: 'afternoon' })).timeOfDay, 'afternoon');
  // Planned from the job: a day and a time of day.
  var mor = await mwo.create(boss, { description: 'Ztod generator start', location: 'BPL', assignedToId: worker.employee.id });
  var planned = await mwo.setStatus(boss, mor.id, { status: 'scheduled', scheduledOn: day, timeOfDay: 'morning' });
  assert.deepEqual([planned.scheduledOn, planned.timeOfDay], [day, 'morning']);
  // Asked for by someone who plans nothing: no time set by them.
  var asked = await mwo.create(reader, { description: 'Ztod leaking tap', location: 'BPL', timeOfDay: 'morning' });
  assert.equal(asked.timeOfDay, null);

  // From My Jobs, with its time of day.
  var mine = await mwo.addJob(worker, { description: 'Ztod check the fence', location: 'BPL', scheduledOn: day, timeOfDay: 'evening' });
  assert.equal(mine.timeOfDay, 'evening');

  var list = (await mwo.mine(worker)).todo.filter(function (o) { return /Ztod/.test(o.description) && o.scheduledOn === day; });
  assert.deepEqual(list.map(function (o) { return o.timeOfDay; }), ['morning', 'afternoon', 'evening', 'evening', null], 'the morning\'s first, any time last');

  // A routine's time of day goes onto the job made from it.
  var rt = await mwo.saveRoutine(boss, null, { name: 'Ztod night guard round', location: 'BPL', everyDays: 1, assignedToId: worker.employee.id, timeOfDay: 'evening', nextOn: day });
  assert.equal(rt.timeOfDay, 'evening');
  var wo = await mwo.routineOrder(boss, rt.id, {});
  assert.equal(wo.timeOfDay, 'evening');
  var my = await mwo.saveMyRoutine(worker, null, { name: 'Ztod sweep the yard', everyDays: 2, timeOfDay: 'morning' });
  assert.equal(my.timeOfDay, 'morning');
  await rejects(mwo.saveMyRoutine(worker, my.id, { timeOfDay: 'noon' }), 'invalid');
});

test('the factory is BPL: saved as BPL, with BPL\'s company', async function () {
  var names = ['Factory', 'factory', 'The factory', 'BPL Factory', 'Factory (BPL)', ' factory  '];
  for (var i = 0; i < names.length; i++) {
    var o = await mwo.create(boss, { description: 'Ztod place ' + i, location: names[i] });
    assert.deepEqual([o.location, o.companyId], ['BPL', bplId], names[i]);
  }
  var kept = await mwo.create(boss, { description: 'Ztod road', location: 'Factory road' });
  assert.equal(kept.location, 'Factory road', 'only the factory itself');
  var changed = await mwo.update(boss, kept.id, { location: 'factory' });
  assert.equal(changed.location, 'BPL');
  var mine = await mwo.addJob(worker, { description: 'Ztod from the phone', location: 'Factory' });
  assert.equal(mine.location, 'BPL');
  var rt = await mwo.saveRoutine(boss, null, { name: 'Ztod grease the belts', location: 'the Factory', everyDays: 14 });
  assert.equal(rt.location, 'BPL');
});

test('migration 0229: the jobs and routines written as the factory before are BPL\'s', async function () {
  var sql = fs.readFileSync(path.join(__dirname, '..', 'src', 'db', 'migrations', '0229_jobs_time_of_day.up.sql'), 'utf8');
  var updates = sql.split(';').map(function (q) { return q.replace(/--.*$/gm, '').trim(); }).filter(function (q) { return /^UPDATE/i.test(q); });
  assert.equal(updates.length, 2);
  var o = await mwo.create(boss, { description: 'Ztod old row', location: 'Star Bar' });
  await pool.query("UPDATE maint_work_orders SET location = 'Factory', company_id = NULL WHERE id = $1", [o.id]);
  var keep = await mwo.create(boss, { description: 'Ztod old road row', location: 'Star Bar' });
  await pool.query("UPDATE maint_work_orders SET location = 'Factory road' WHERE id = $1", [keep.id]);
  for (var i = 0; i < updates.length; i++) await pool.query(updates[i]);
  var row = (await pool.query('SELECT location, company_id FROM maint_work_orders WHERE id = $1', [o.id])).rows[0];
  assert.deepEqual([row.location, row.company_id], ['BPL', bplId]);
  assert.equal((await pool.query('SELECT location FROM maint_work_orders WHERE id = $1', [keep.id])).rows[0].location, 'Factory road');
});
