// A maintenance job may be several kinds of work (migration 0238): asked for
// with a list, the first its main kind; shown as all of them; counted under
// each in the dashboard's kinds. A made-up job, removed after.
var test = require('node:test');
var assert = require('node:assert/strict');
var { pool } = require('../src/db/pool');
var { buildContext } = require('../src/services/context.service');
var W = require('../src/services/maintenanceWorkOrders.service');

var boss, id;
test.before(async function () { boss = await buildContext((await pool.query("SELECT id FROM users WHERE email = 'kelvin.duho@bplghana.com'")).rows[0].id); });
test.after(async function () { if (id) await pool.query('DELETE FROM maint_work_orders WHERE id = $1', [id]); });

test('a job can be more than one kind of work', async function () {
  var fns = Object.keys(W);
  var create = W.create || W.createOrder || W.add;
  assert.ok(create, 'create is exported: ' + fns.join(','));
  var job = await create(boss, { description: 'Zqk socket sparks and the tap leaks', location: 'Zqk Office', categories: ['electrical', 'plumbing', 'electrical'] });
  id = job.id;
  var row = (await pool.query('SELECT category, extra_categories FROM maint_work_orders WHERE id = $1', [id])).rows[0];
  assert.equal(row.category, 'electrical');
  assert.deepEqual(row.extra_categories, ['plumbing']);
  await assert.rejects(create(boss, { description: 'Zqk bad', categories: ['electrical', 'rockets'] }), /not one of the choices/);
  var upd = W.update || W.updateOrder;
  await upd(boss, id, { categories: ['hvac'] });
  row = (await pool.query('SELECT category, extra_categories FROM maint_work_orders WHERE id = $1', [id])).rows[0];
  assert.deepEqual([row.category, row.extra_categories], ['hvac', []]);
  // The old way, one kind, still works.
  await upd(boss, id, { category: 'it' });
  row = (await pool.query('SELECT category FROM maint_work_orders WHERE id = $1', [id])).rows[0];
  assert.equal(row.category, 'it');
});
