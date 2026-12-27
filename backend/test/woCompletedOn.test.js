// A work order's completed date given by hand (migration 0239): the day the
// work was really finished, so it counts in that week. A day other than
// today needs a reason; it is kept on the WO and written as a comment.
// Made-up WOs, removed after.
var test = require('node:test');
var assert = require('node:assert/strict');
var { pool } = require('../src/db/pool');
var { buildContext } = require('../src/services/context.service');
var tasks = require('../src/services/tasks.service');

function day(n) { var d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
var boss;
test.before(async function () {
  boss = await buildContext((await pool.query("SELECT id FROM users WHERE email = 'kelvin.duho@bplghana.com'")).rows[0].id);
  await pool.query("DELETE FROM tasks WHERE title LIKE 'Zqc%'");
});
test.after(async function () { await pool.query("DELETE FROM tasks WHERE title LIKE 'Zqc%'"); });

test('completing with an earlier date needs a reason and counts on that day', async function () {
  var wo = await tasks.create(boss, { board: 'bpl', title: 'Zqc shelves for the store' });
  await pool.query('UPDATE tasks SET issued_on = $2 WHERE id = $1', [wo.id, day(-20)]);
  await assert.rejects(tasks.setStatus(boss, wo.id, 'completed', { completedOn: day(-9) }), /Say why/);
  await assert.rejects(tasks.setStatus(boss, wo.id, 'completed', { completedOn: day(2), reason: 'Finished early' }), /future/);
  await assert.rejects(tasks.setStatus(boss, wo.id, 'completed', { completedOn: day(-30), reason: 'Long ago really' }), /before the work order was issued/);
  var done = await tasks.setStatus(boss, wo.id, 'completed', { completedOn: day(-9), reason: 'Finished last week, marked late' });
  assert.equal(done.status, 'completed');
  assert.equal(new Date(done.completedAt).toISOString().slice(0, 10), day(-9));
  assert.equal(done.completedOnReason, 'Finished last week, marked late');
  assert.ok(done.completedOnSetBy && done.completedOnSetBy !== '—');
  assert.equal(done.daysToClose, 11);
  assert.ok(done.comments.some(function (c) { return /Completed date set to .* Reason: Finished last week/.test(c.text || c.body || ''); }));

  // Changed later: a reason again, and the old date in the comment.
  await assert.rejects(tasks.setCompletedOn(boss, wo.id, { date: day(-8) }), /Say why/);
  await assert.rejects(tasks.setCompletedOn(boss, wo.id, { date: day(-9), reason: 'Same day again' }), /already/);
  var moved = await tasks.setCompletedOn(boss, wo.id, { date: day(-8), reason: 'The supervisor checked the log' });
  assert.equal(new Date(moved.completedAt).toISOString().slice(0, 10), day(-8));
  assert.equal(moved.completedOnReason, 'The supervisor checked the log');
  assert.ok(moved.comments.some(function (c) { return (c.text || c.body || '').indexOf('changed from ' + day(-9) + ' to ' + day(-8)) >= 0; }));

  // Reopened: the date and its reason go.
  var open = await tasks.setStatus(boss, wo.id, 'in_progress', {});
  assert.equal(open.completedAt, null);
  assert.equal(open.completedOnReason, null);
  await assert.rejects(tasks.setCompletedOn(boss, wo.id, { date: day(-3), reason: 'Not completed now' }), /Only a completed/);
});

test('completing today needs no reason, and keeps the time', async function () {
  var wo = await tasks.create(boss, { board: 'bpl', title: 'Zqc a gate latch' });
  var done = await tasks.setStatus(boss, wo.id, 'completed', { completedOn: day(0) });
  assert.equal(done.completedOnReason, null);
  assert.ok(Date.now() - new Date(done.completedAt).getTime() < 60000);
  var plain = await tasks.create(boss, { board: 'bpl', title: 'Zqc a door hinge' });
  var d2 = await tasks.setStatus(boss, plain.id, 'completed', {});
  assert.equal(d2.completedOnReason, null);
});
