// Who may be put on whose work orders (services/woStaff.js): Property
// Management's staff (its department, migration 0261) only on Property
// Management's WOs, jobs and routines; Star Bar's and Bamboo Garden's only on
// their own; BPL's staff on any. A WO made before keeps its people.
// Test data uses the Zqs prefix and is removed afterwards.
var test = require('node:test');
var assert = require('node:assert/strict');
var { pool } = require('../src/db/pool');
var tasks = require('../src/services/tasks.service');
var mwo = require('../src/services/maintenanceWorkOrders.service');
var woRoutines = require('../src/services/woRoutines.service');
var employees = require('../src/services/employees.service');
var { buildContext } = require('../src/services/context.service');

var boss, pmPerson, barPerson, bplPerson, depSbr, depBpl;
async function rejects(p, re) { await assert.rejects(p, function (e) { return e.code === 'invalid' && re.test(e.message); }); }
async function cleanup() {
  await pool.query("DELETE FROM tasks WHERE title LIKE 'Zqs%' OR description LIKE 'Zqs%'");
  await pool.query("DELETE FROM wo_routines WHERE name LIKE 'Zqs%'");
  await pool.query("DELETE FROM notifications WHERE body LIKE '%Zqs%' OR title LIKE '%Zqs%'");
  await pool.query("DELETE FROM employees WHERE code LIKE 'ZQS-%'");
  await pool.query("DELETE FROM departments WHERE code LIKE 'ZQS-%'");
}
async function person(code, last, dep) {
  return (await pool.query("INSERT INTO employees (code, first_name, last_name, email, department_id, hire_date) VALUES ($1, 'Zq', $2, $3, $4, '2025-01-01') RETURNING id",
    [code, last, code.toLowerCase() + '@example.com', dep])).rows[0].id;
}

test.before(async function () {
  await cleanup();
  boss = await buildContext((await pool.query("SELECT id FROM users WHERE email = 'kelvin.duho@bplghana.com'")).rows[0].id);
  var pmDep = (await pool.query("SELECT id FROM departments WHERE code = 'PMG'")).rows[0];
  assert.ok(pmDep, 'the migration made the Property Management department');
  depSbr = (await pool.query("INSERT INTO departments (code, name, company_id) VALUES ('ZQS-SBR', 'Zqs Bar floor', (SELECT id FROM companies WHERE code = 'SBR')) RETURNING id")).rows[0].id;
  depBpl = (await pool.query("INSERT INTO departments (code, name, company_id) VALUES ('ZQS-BPL', 'Zqs Workshop', (SELECT id FROM companies WHERE code = 'BPL')) RETURNING id")).rows[0].id;
  pmPerson = await person('ZQS-1', 'Caretaker', pmDep.id);
  barPerson = await person('ZQS-2', 'Barkeep', depSbr);
  bplPerson = await person('ZQS-3', 'Fitter', depBpl);
});
test.after(async function () { await cleanup(); await pool.end(); });

test('the staff list says whose work orders each person can be on', async function () {
  var list = await employees.list(boss, {});
  var of = function (id) { return list.find(function (e) { return e.id === id; }).woEntity; };
  assert.equal(of(pmPerson), 'property');
  assert.equal(of(barPerson), 'starbar');
  assert.equal(of(bplPerson), 'bpl');
});

test('Property Management staff only on its own WOs; BPL staff anywhere', async function () {
  await rejects(tasks.create(boss, { board: 'bpl', title: 'Zqs fix the saw', assigneeIds: [pmPerson] }), /Property Management staff/);
  await rejects(tasks.create(boss, { board: 'garden', title: 'Zqs fix the gate', projectManagerId: pmPerson }), /Property Management staff/);
  await rejects(tasks.create(boss, { board: 'bpl', title: 'Zqs stock the bar', assigneeIds: [barPerson] }), /Star Bar staff/);
  var g = await tasks.create(boss, { board: 'starbar', title: 'Zqs new stools', assigneeIds: [barPerson, bplPerson] });
  assert.deepEqual(g.assigneeIds.slice().sort(), [barPerson, bplPerson].sort());
  var b = await tasks.create(boss, { board: 'garden', title: 'Zqs paint the fence', assigneeIds: [bplPerson], projectManagerId: bplPerson });
  await rejects(tasks.update(boss, b.id, { assigneeIds: [bplPerson, pmPerson] }), /Property Management staff/);
  // Someone already on a WO from before stays on when it is edited.
  await pool.query('INSERT INTO task_assignees (task_id, employee_id) VALUES ($1, $2)', [b.id, pmPerson]);
  var edited = await tasks.update(boss, b.id, { title: 'Zqs paint the fence white', assigneeIds: [bplPerson, pmPerson] });
  assert.ok(edited.assigneeIds.indexOf(pmPerson) >= 0);
});

test('routines and property jobs follow the same rule', async function () {
  await rejects(woRoutines.save(boss, null, { board: 'bpl', name: 'Zqs oil the press', everyDays: 7, assigneeIds: [pmPerson] }), /Property Management staff/);
  var r = await woRoutines.save(boss, null, { board: 'starbar', name: 'Zqs clean the taps', everyDays: 7, assigneeIds: [barPerson] });
  assert.ok(r.id);
  await rejects(mwo.create(boss, { description: 'Zqs leaking roof', location: 'BPL', assignedToId: barPerson }), /Star Bar staff/);
  var job = await mwo.create(boss, { description: 'Zqs leaking roof', location: 'BPL', assignedToId: pmPerson });
  assert.equal(job.assignedTo.id, pmPerson);
  var job2 = await mwo.create(boss, { description: 'Zqs broken lock', location: 'BPL', assignedToId: bplPerson });
  assert.equal(job2.assignedTo.id, bplPerson);
});
