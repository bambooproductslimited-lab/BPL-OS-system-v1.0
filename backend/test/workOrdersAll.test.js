// One list of every kind of work order: Factory, Property and Marketing.
var test = require('node:test');
var assert = require('node:assert/strict');
var { pool } = require('../src/db/pool');
var mwo = require('../src/services/maintenanceWorkOrders.service');
var tasks = require('../src/services/tasks.service');
var woAll = require('../src/services/workOrdersAll.service');
var { buildContext } = require('../src/services/context.service');

var boss, worker, job, wo;

async function ctxFor(email) { return buildContext((await pool.query('SELECT id FROM users WHERE email = $1', [email])).rows[0].id); }
function today() { return new Date().toISOString().slice(0, 10); }

test.before(async function () {
  boss = await ctxFor('kelvin.duho@bplghana.com');
  worker = await ctxFor('samuel.kiptoo@bplghana.com');
});
test.after(async function () {
  if (job) await mwo.remove(boss, job.id).catch(function () {});
  if (wo) await tasks.remove(boss, wo.id).catch(function () {});
  await pool.end();
});

test('factory and property work orders come back side by side, each with its kind', async function () {
  job = await mwo.create(boss, { description: 'Zq all-list: gate lock', location: 'Factory', category: 'plumbing', priority: 'low', assignedToId: worker.employee.id });
  wo = await tasks.create(boss, { title: 'Zq all-list: shelf', assigneeIds: [worker.employee.id], issuedOn: today(), dueDate: today(), board: 'bpl' });
  var all = await woAll.list(boss, { scope: 'all' });
  var p = all.items.find(function (x) { return x.id === job.id; });
  var f = all.items.find(function (x) { return x.id === wo.id; });
  assert.equal(p.kind, 'property');
  assert.match(p.ref, /^PWO-/);
  assert.equal(p.title, 'Zq all-list: gate lock');
  assert.equal(f.kind, 'factory');
  assert.match(f.ref, /^WO-/);

  var onlyProp = await woAll.list(boss, { scope: 'all', kind: 'property' });
  assert.ok(onlyProp.items.every(function (x) { return x.kind === 'property'; }));
  assert.ok(onlyProp.items.some(function (x) { return x.id === job.id; }));
});

test('"mine" is only what I am on: the worker sees both, given to him', async function () {
  var mine = await woAll.list(worker, {});
  assert.ok(mine.items.some(function (x) { return x.id === job.id; }), 'the property job given to him');
  assert.ok(mine.items.some(function (x) { return x.id === wo.id; }), 'the factory WO he is on');
  assert.ok((await woAll.list(boss, {})).items.some(function (x) { return x.id === job.id; }), 'the boss asked for the job, so it is his too');
  var other = await ctxFor('alice.kamau@bplghana.com');
  var hers = await woAll.list(other, {});
  assert.ok(!hers.items.some(function (x) { return x.id === job.id || x.id === wo.id; }), 'someone on neither does not see them under mine');
});
