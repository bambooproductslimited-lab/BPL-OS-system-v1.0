// Property jobs live in the one work orders table (tasks, board 'property').
// maint_work_orders is a view over them; the Factory/Marketing lists never show them.
var test = require('node:test');
var assert = require('node:assert/strict');
var { pool } = require('../src/db/pool');
var mwo = require('../src/services/maintenanceWorkOrders.service');
var tasks = require('../src/services/tasks.service');
var { buildContext } = require('../src/services/context.service');

var boss, made;

async function ctxFor(email) { return buildContext((await pool.query('SELECT id FROM users WHERE email = $1', [email])).rows[0].id); }

test.before(async function () { boss = await ctxFor('kelvin.duho@bplghana.com'); });
test.after(async function () {
  if (made) await mwo.remove(boss, made.id).catch(function () {});
  await pool.end();
});

test('a property job is a row of the one work orders table', async function () {
  made = await mwo.create(boss, { description: 'Zq merge check: door hinge', location: 'Factory', category: 'plumbing', priority: 'low' });
  assert.match(made.ref, /^PWO-\d+$/);
  var row = (await pool.query('SELECT board, title, ref FROM tasks WHERE id = $1', [made.id])).rows[0];
  assert.equal(row.board, 'property');
  assert.equal(row.title, 'Zq merge check: door hinge', 'the title follows the description');
  assert.equal(row.ref, made.ref);
  var kind = (await pool.query("SELECT relkind FROM pg_class WHERE relname = 'maint_work_orders'")).rows[0].relkind;
  assert.equal(kind, 'v', 'maint_work_orders is only a view now');
});

test('the Factory and Marketing boards never show property jobs', async function () {
  var bpl = await tasks.list(boss, { scope: 'all' });
  var all = [].concat(bpl.items || bpl.rows || bpl || []);
  assert.ok(!all.some(function (t) { return t.id === made.id; }), 'not on the BPL board');
  var mk = await tasks.list(boss, { scope: 'all', board: 'marketing' });
  var mAll = [].concat(mk.items || mk.rows || mk || []);
  assert.ok(!mAll.some(function (t) { return t.id === made.id; }), 'not on the Marketing board');
  await assert.rejects(tasks.get(boss, made.id));
});

test('an update through the property screens reaches the one table', async function () {
  await mwo.update(boss, made.id, { description: 'Zq merge check: door hinge fixed' });
  var row = (await pool.query('SELECT title FROM tasks WHERE id = $1', [made.id])).rows[0];
  assert.equal(row.title, 'Zq merge check: door hinge fixed');
  await mwo.remove(boss, made.id);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM tasks WHERE id = $1', [made.id])).rows[0].n, 0);
  made = null;
});
