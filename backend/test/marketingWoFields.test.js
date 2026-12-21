// Marketing's WOs ask their own questions: the kind of work and the channels.
var test = require('node:test');
var assert = require('node:assert/strict');
var { pool } = require('../src/db/pool');
var tasks = require('../src/services/tasks.service');
var { buildContext } = require('../src/services/context.service');

var boss, made = [];
async function ctxFor(email) { return buildContext((await pool.query('SELECT id FROM users WHERE email = $1', [email])).rows[0].id); }
function today() { return new Date().toISOString().slice(0, 10); }

test.before(async function () { boss = await ctxFor('kelvin.duho@bplghana.com'); });
test.after(async function () {
  for (var i = 0; i < made.length; i++) await tasks.remove(boss, made[i]).catch(function () {});
  await pool.end();
});

test('a marketing WO keeps its kind of work and channels, and they can be changed', async function () {
  var wo = await tasks.create(boss, { board: 'marketing', title: 'Zq Christmas flyer', workKind: 'design', channels: ['instagram', 'facebook', 'instagram'], issuedOn: today(), dueDate: today() });
  made.push(wo.id);
  assert.match(wo.number, /^MWO-/);
  assert.equal(wo.workKind, 'design');
  assert.deepEqual(wo.channels, ['instagram', 'facebook'], 'each channel once');
  var changed = await tasks.update(boss, wo.id, { workKind: 'social_post', channels: ['tiktok'] });
  assert.equal(changed.workKind, 'social_post');
  assert.deepEqual(changed.channels, ['tiktok']);
  var kept = await tasks.update(boss, wo.id, { title: 'Zq Christmas flyer v2' });
  assert.equal(kept.workKind, 'social_post', 'left out, it stays');
  assert.deepEqual(kept.channels, ['tiktok']);
});

test('only the listed kinds and channels are taken', async function () {
  await assert.rejects(tasks.create(boss, { board: 'marketing', title: 'Zq bad kind', workKind: 'welding' }), function (e) { return e.code === 'invalid'; });
  await assert.rejects(tasks.create(boss, { board: 'marketing', title: 'Zq bad channel', channels: ['myspace'] }), function (e) { return e.code === 'invalid'; });
});

test('a factory WO has none', async function () {
  var wo = await tasks.create(boss, { board: 'bpl', title: 'Zq plain shelf', issuedOn: today(), dueDate: today() });
  made.push(wo.id);
  assert.equal(wo.workKind, '');
  assert.deepEqual(wo.channels, []);
});

test('a marketing WO can be scheduled to go out; a factory WO cannot', async function () {
  var mk = await tasks.create(boss, { board: 'marketing', title: 'Zq Boxing Day post', issuedOn: today(), dueDate: today() });
  made.push(mk.id);
  var s = await tasks.setStatus(boss, mk.id, 'scheduled');
  assert.equal(s.status, 'scheduled');
  assert.equal(s.overdue, false, 'still open, not late on its own day');
  var done = await tasks.setStatus(boss, mk.id, 'completed');
  assert.equal(done.status, 'completed');

  var bpl = await tasks.create(boss, { board: 'bpl', title: 'Zq plain stool', issuedOn: today(), dueDate: today() });
  made.push(bpl.id);
  await assert.rejects(tasks.setStatus(boss, bpl.id, 'scheduled'), function (e) { return e.code === 'invalid' || e.code === 'validation'; });
  await assert.rejects(pool.query("UPDATE tasks SET status = 'scheduled' WHERE id = $1", [bpl.id]), /tasks_status_check/);
});
