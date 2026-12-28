var { pool, withTransaction } = require('../db/pool');
var { fail } = require('../utils/errors');
var { audit } = require('../utils/audit');
var { notify } = require('../utils/notify');

// Routines of BPL's and Marketing's work orders (migration 0247), as
// Property Mgmt. WO has its own (maintenanceWorkOrders.service.js): work
// that comes round every so many days, each board its own (RT-001 …).
//
// As a routine's next day comes close (LEAD_DAYS, less for one that comes
// round sooner) and it has no work order open, it becomes a work order by
// itself (runDue, jobs/woRoutines.js): issued that day, due on the
// routine's day, with its team and project manager, who are told.
// Completing that work order marks the routine done (tasks.service.js
// setStatus); so does "Done" on the routine itself, when no work order is
// open. Either way its next day moves on by every so many days, from the
// day it was due (nextAfter), so it keeps to its weekday.
//
// Who sees: whoever manages work orders (task.manage) sees every routine
// of the board; anyone else those they are on (team or project manager).
// Only task.manage adds, changes, puts away or deletes one; the team and the
// project manager may also mark it done.

// The boards of tasks.service.js (woEntities.js); property's routines are maintenanceWorkOrders.service.js's.
var BOARDS = ['bpl', 'marketing', 'garden', 'starbar'];
var PRIORITIES = ['low', 'medium', 'high'];
var LEAD_DAYS = 2;
var OPEN = "t.status NOT IN ('completed', 'cancelled')";

function todayISO() { return new Date().toISOString().slice(0, 10); }
function addDays(iso, n) { var d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function daysBetween(a, b) { return Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 86400000); }
function day(v) { if (!v) return null; return v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10); }
function text(v, max) { return String(v == null ? '' : v).replace(/[ \t]+/g, ' ').trim().slice(0, max); }
function isUuid(v) { return /^[0-9a-f-]{36}$/i.test(String(v || '')); }
var woStaff = require('./woStaff');
function boardOf(b) { return BOARDS.indexOf(b) >= 0 ? b : 'bpl'; }
function leadOf(every) { return every ? Math.max(0, Math.min(LEAD_DAYS, every - 1)) : LEAD_DAYS; }
function needManage(ctx) { if (!ctx.can('task.manage')) fail('forbidden', 'Your role does not allow this action (task.manage).'); }
function dayOr(v, label) {
  if (v === undefined || v === null || v === '') return null;
  var d = String(v).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || isNaN(new Date(d + 'T12:00:00Z').getTime())) fail('invalid', label + ' is not a date.');
  return d;
}
function tasks() { return require('./tasks.service'); }

var SELECT_RT =
  'SELECT r.*, r.next_on::text AS next_day, r.last_done_on::text AS last_day, fc.code AS for_company_code, fc.name AS for_company_name, cu.name AS customer_display, ' +
  'pm.first_name AS pm_first, pm.last_name AS pm_last, ' +
  "(SELECT coalesce(json_agg(json_build_object('id', e.id, 'name', e.first_name || ' ' || e.last_name) ORDER BY e.first_name, e.last_name), '[]') FROM employees e WHERE e.id = ANY(r.assignee_ids)) AS team, " +
  '(SELECT json_build_object(\'id\', t.id, \'woNo\', t.wo_no, \'board\', t.board, \'status\', t.status, \'dueDate\', t.due_date::text, \'title\', t.title) FROM tasks t WHERE t.routine_id = r.id AND ' + OPEN + ' ORDER BY t.created_at DESC LIMIT 1) AS open_task, ' +
  '(SELECT count(*)::int FROM wo_routine_log l WHERE l.routine_id = r.id) AS times_done ' +
  'FROM wo_routines r LEFT JOIN companies fc ON fc.id = r.for_company_id LEFT JOIN customers cu ON cu.id = r.customer_id ' +
  'LEFT JOIN employees pm ON pm.id = r.project_manager_id ';

function shape(r) {
  var today = todayISO();
  var next = r.next_day;
  var open = r.open_task;
  return {
    id: r.id, board: r.board, ref: r.ref, name: r.name, description: r.description,
    forCompanyId: r.for_company_id || null, customerId: r.customer_id || null,
    requestedFor: r.for_company_name || r.customer_display || '',
    projectManager: r.project_manager_id ? { id: r.project_manager_id, name: ((r.pm_first || '') + ' ' + (r.pm_last || '')).trim() } : null,
    assigneeIds: r.assignee_ids || [], team: r.team || [],
    priority: r.priority, scheduleNote: r.schedule_note, everyDays: r.every_days,
    lastDoneOn: r.last_day, nextOn: next, notes: r.notes,
    archived: !!r.archived_at, timesDone: r.times_done || 0,
    openTask: open ? { id: open.id, number: tasks().woNumber(open.woNo, open.board), status: open.status, dueDate: open.dueDate, title: open.title } : null,
    dueIn: next ? daysBetween(today, next) : null,
    late: !!(next && next < today && !r.archived_at)
  };
}

async function load(id, db) {
  if (!isUuid(id)) fail('notfound', 'That routine no longer exists.');
  // Property Mgmt.'s routines share the table (migration 0255) but are
  // its own (maintenanceWorkOrders.service.js), not handled here.
  var r = (await (db || pool).query(SELECT_RT + "WHERE r.id = $1 AND r.board <> 'property'", [id])).rows[0];
  if (!r) fail('notfound', 'That routine no longer exists.');
  return r;
}
function onIt(ctx, r) {
  var me = ctx.employee.id;
  return r.project_manager_id === me || (r.assignee_ids || []).indexOf(me) >= 0;
}

// GET /api/tasks/routines?board= — the board's routines this person may see,
// the next one first, those put away last.
async function list(ctx, board) {
  var args = [boardOf(board)];
  var where = 'WHERE r.board = $1';
  if (!ctx.can('task.manage')) {
    args.push(ctx.employee.id);
    where += ' AND (r.project_manager_id = $2 OR $2 = ANY(r.assignee_ids))';
  }
  var rows = (await pool.query(SELECT_RT + where + ' ORDER BY r.archived_at IS NOT NULL, r.next_on NULLS LAST, r.ref', args)).rows;
  return rows.map(shape);
}

// The next RT number of a board: RT-001, RT-002 …
async function nextRef(client, board) {
  var r = (await client.query("SELECT coalesce(max(substring(ref from '([0-9]+)$')::int), 0) AS n FROM wo_routines WHERE board = $1", [board])).rows[0];
  return 'RT-' + String(r.n + 1).padStart(3, '0');
}
async function exists(client, table, id, label) {
  if (!id) return null;
  if (!isUuid(id)) fail('invalid', label + ' was not found.');
  var r = (await client.query('SELECT id FROM ' + table + ' WHERE id = $1', [id])).rows[0];
  if (!r) fail('invalid', label + ' was not found.');
  return r.id;
}

// POST /api/tasks/routines (body.board) and PATCH /api/tasks/routines/:id.
async function save(ctx, id, body) {
  needManage(ctx);
  body = body || {};
  return withTransaction(async function (client) {
    var was = id ? await load(id, client) : null;
    var has = function (k) { return !was || body[k] !== undefined; };
    var f = {};
    if (has('name')) { f.name = text(body.name, 200); if (!f.name) fail('invalid', 'Give the routine a name: the work to be done.'); }
    if (has('description')) f.description = text(body.description, 4000);
    if (has('forCompanyId') || has('customerId')) {
      f.for_company_id = await exists(client, 'companies', body.forCompanyId || null, 'That company');
      f.customer_id = f.for_company_id ? null : await exists(client, 'customers', body.customerId || null, 'That customer');
    }
    if (has('projectManagerId')) f.project_manager_id = await exists(client, 'employees', body.projectManagerId || null, 'That project manager');
    if (has('assigneeIds')) {
      var ids = Array.isArray(body.assigneeIds) ? Array.from(new Set(body.assigneeIds.filter(Boolean).map(String))) : [];
      if (ids.length > 50) fail('invalid', 'Pick at most 50 people.');
      for (var i = 0; i < ids.length; i++) await exists(client, 'employees', ids[i], 'A team member');
      f.assignee_ids = ids;
    }
    // Only BPL's staff go across entities (woStaff.js); a routine made before
    // the rule keeps its people.
    await woStaff.check(client, was ? was.board : boardOf(body.board), (f.assignee_ids || []).filter(function (x) { return !was || (was.assignee_ids || []).indexOf(x) < 0; })
      .concat(f.project_manager_id && (!was || f.project_manager_id !== was.project_manager_id) ? [f.project_manager_id] : []));
    if (has('priority')) {
      f.priority = body.priority || 'medium';
      if (PRIORITIES.indexOf(f.priority) < 0) fail('invalid', 'Priority must be low, medium or high.');
    }
    if (has('scheduleNote')) f.schedule_note = text(body.scheduleNote, 80);
    if (has('notes')) f.notes = text(body.notes, 1000);
    if (has('everyDays')) {
      var n = body.everyDays === null || body.everyDays === '' || body.everyDays === undefined ? null : Number(body.everyDays);
      if (n !== null && !(Number.isInteger(n) && n >= 1 && n <= 3660)) fail('invalid', 'Every how many days must be a whole number from 1 to 3660.');
      f.every_days = n;
    }
    if (has('lastDoneOn')) {
      f.last_done_on = dayOr(body.lastDoneOn, 'Last done');
      if (f.last_done_on && f.last_done_on > todayISO()) fail('invalid', 'Last done cannot be in the future.');
    }
    // The next day: as given, or the last time it was done + every so many days.
    var every = f.every_days !== undefined ? f.every_days : was && was.every_days;
    var last = f.last_done_on !== undefined ? f.last_done_on : was && was.last_day;
    var cleared = body.nextOn === '' || body.nextOn === null;
    if (body.nextOn !== undefined && !cleared) f.next_on = dayOr(body.nextOn, 'Next date');
    else if (!was || cleared || body.everyDays !== undefined || body.lastDoneOn !== undefined) f.next_on = every && last ? addDays(last, every) : (every ? todayISO() : null);

    var rid;
    if (!was) {
      f.board = boardOf(body.board);
      if (body.board && BOARDS.indexOf(body.board) < 0) fail('invalid', 'Board must be one of ' + BOARDS.join(', ') + '.');
      f.ref = await nextRef(client, f.board);
      f.created_by = ctx.employee.id;
      var keys = Object.keys(f);
      rid = (await client.query('INSERT INTO wo_routines (' + keys.join(', ') + ') VALUES (' + keys.map(function (k, i) { return '$' + (i + 1); }).join(', ') + ') RETURNING id',
        keys.map(function (k) { return f[k]; }))).rows[0].id;
      await audit(client, ctx, 'task.routine.create', 'wo_routine', rid, 'Added routine ' + f.ref + ' "' + f.name + '" (' + f.board + ').');
    } else {
      rid = id;
      var ks = Object.keys(f);
      if (ks.length) await client.query('UPDATE wo_routines SET ' + ks.map(function (k, i) { return k + ' = $' + (i + 2); }).join(', ') + ', updated_at = now() WHERE id = $1',
        [id].concat(ks.map(function (k) { return f[k]; })));
      await audit(client, ctx, 'task.routine.update', 'wo_routine', id, 'Updated routine ' + was.ref + ' "' + (f.name || was.name) + '".');
    }
    return shape(await load(rid, client));
  });
}

// The routine's next day once done on `on`: it keeps to its own days, so a
// Monday routine done early on Saturday or late on Tuesday is next due the
// Monday after — not a week from the day it happened to be done. Without a
// day set yet, every so many days from `on`.
function nextAfter(r, on) {
  if (!r.every_days) return null;
  if (!r.next_day) return addDays(on, r.every_days);
  var next = addDays(r.next_day, r.every_days);
  if (next <= on) next = addDays(next, Math.ceil((daysBetween(next, on) + 1) / r.every_days) * r.every_days);
  return next;
}

// Inside a transaction: the routine done on `on`, by ctx (null: by itself),
// as work order taskId if any. A late record of an earlier time does not
// move the dates back.
async function markDone(client, ctx, id, on, note, taskId) {
  var r = await load(id, client);
  await client.query('INSERT INTO wo_routine_log (routine_id, done_on, done_by_id, task_id, note) VALUES ($1, $2, $3, $4, $5)',
    [id, on, ctx ? ctx.employee.id : null, taskId || null, text(note, 300)]);
  if (!r.last_day || on > r.last_day || (on === r.last_day && (!r.next_day || r.next_day <= on))) {
    await client.query('UPDATE wo_routines SET last_done_on = $2, next_on = $3, updated_at = now() WHERE id = $1',
      [id, on, nextAfter(r, on)]);
  }
}

// POST /api/tasks/routines/:id/done { on?, note? } — task.manage, or whoever
// is on it. With a work order open, that work order is completed instead.
async function done(ctx, id, body) {
  body = body || {};
  return withTransaction(async function (client) {
    var r = await load(id, client);
    if (!ctx.can('task.manage') && !onIt(ctx, r)) fail('forbidden', 'Only the work order managers, or whoever is on this routine, can mark it done.');
    if (r.open_task) fail('conflict', 'This routine is work order ' + tasks().woNumber(r.open_task.woNo, r.open_task.board) + ' now: complete that work order instead.');
    var on = dayOr(body.on, 'Done on') || todayISO();
    if (on > todayISO()) fail('invalid', 'The day it was done cannot be in the future.');
    await markDone(client, ctx, id, on, body.note, null);
    await audit(client, ctx, 'task.routine.done', 'wo_routine', id, 'Routine ' + r.ref + ' "' + r.name + '" done on ' + on + '.');
    return shape(await load(id, client));
  });
}

// The routine's next time as a work order, inside a transaction: issued
// `today`, due on its next day (today if that has passed), with its team and
// project manager, who are told. byCtx null: made by itself (runDue).
async function makeTask(client, byCtx, r, today) {
  var creator = byCtx ? byCtx.employee.id : (r.created_by || r.project_manager_id || (r.assignee_ids || [])[0] || null);
  if (!creator) return null;
  var due = r.next_day && r.next_day > today ? r.next_day : today;
  var cols = ['title', 'description', 'priority', 'issued_on', 'due_date', 'for_company_id', 'customer_id', 'project_manager_id', 'status', 'created_by', 'board', 'routine_id', 'auto_made'];
  var vals = [r.name.slice(0, 200), [r.description, r.schedule_note ? 'When: ' + r.schedule_note : '', r.notes].filter(Boolean).join('\n\n').slice(0, 4000),
    r.priority || 'medium', today, due, r.for_company_id, r.for_company_id ? null : r.customer_id, r.project_manager_id, 'not_started', creator, r.board, r.id, !byCtx];
  var marks = vals.map(function (_, i) { return '$' + (i + 1); });
  if (r.board !== 'bpl') { cols.push('wo_no'); marks.push("nextval('" + require('./woEntities').of(r.board).seq + "')"); }
  var t = (await client.query('INSERT INTO tasks (' + cols.join(', ') + ') VALUES (' + marks.join(', ') + ') RETURNING id, wo_no, board, title', vals)).rows[0];
  var team = (r.assignee_ids || []).length ? r.assignee_ids : [creator];
  for (var i = 0; i < team.length; i++) await client.query('INSERT INTO task_assignees (task_id, employee_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [t.id, team[i]]);
  var number = tasks().woNumber(t.wo_no, t.board);
  var told = team.concat(r.project_manager_id ? [r.project_manager_id] : []).filter(function (x, k, all) { return all.indexOf(x) === k && (!byCtx || x !== byCtx.employee.id); });
  for (var j = 0; j < told.length; j++) {
    await notify(client, told[j], '🔁 Routine work order ' + number, t.title + ' — due ' + due, tasks().woLink(t.board, t.id));
  }
  await audit(client, byCtx, 'task.create', 'task', t.id, 'Made ' + number + (byCtx ? ' from' : ' by itself from') + ' routine ' + r.ref + ' "' + r.name + '", due ' + due + '.');
  return t;
}

// POST /api/tasks/routines/:id/order — make its next time a work order now.
async function order(ctx, id) {
  needManage(ctx);
  var tid = await withTransaction(async function (client) {
    await client.query('SELECT id FROM wo_routines WHERE id = $1 FOR UPDATE', [id]);
    var r = await load(id, client);
    if (r.archived_at) fail('conflict', 'This routine is put away: bring it back first.');
    if (r.open_task) fail('conflict', 'This routine already has a work order open.');
    return (await makeTask(client, ctx, r, todayISO())).id;
  });
  return tasks().get(ctx, tid);
}

// POST /api/tasks/routines/:id/archive { archived } — put away, or bring back.
async function archive(ctx, id, on) {
  needManage(ctx);
  return withTransaction(async function (client) {
    var r = await load(id, client);
    await client.query('UPDATE wo_routines SET archived_at = ' + (on ? 'now()' : 'NULL') + ', updated_at = now() WHERE id = $1', [id]);
    await audit(client, ctx, 'task.routine.archive', 'wo_routine', id, (on ? 'Put away' : 'Brought back') + ' routine ' + r.ref + ' "' + r.name + '".');
    return shape(await load(id, client));
  });
}

// DELETE /api/tasks/routines/:id — the routine and its record of times
// done; the work orders it made stay.
async function remove(ctx, id) {
  needManage(ctx);
  return withTransaction(async function (client) {
    var r = await load(id, client);
    await client.query('DELETE FROM wo_routines WHERE id = $1', [id]);
    await audit(client, ctx, 'task.routine.delete', 'wo_routine', id, 'Deleted routine ' + r.ref + ' "' + r.name + '".');
    return { deleted: true };
  });
}

// Every routine whose next day is close and has no work order open becomes
// one. Returns how many were made.
async function runDue(on) {
  var today = on || todayISO();
  var due = (await pool.query(SELECT_RT + "WHERE r.board <> 'property' AND r.archived_at IS NULL AND r.next_on IS NOT NULL AND r.next_on <= $1::date ORDER BY r.next_on, r.ref",
    [addDays(today, LEAD_DAYS)])).rows
    .filter(function (r) { return !r.open_task && r.next_day <= addDays(today, leadOf(r.every_days)); });
  var made = 0;
  for (var i = 0; i < due.length; i++) {
    var ok = await withTransaction(async function (client) {
      // One at a time per routine, and only if it still has nothing open.
      await client.query('SELECT id FROM wo_routines WHERE id = $1 FOR UPDATE', [due[i].id]);
      var r = await load(due[i].id, client);
      if (r.open_task || r.archived_at || !r.next_day) return false;
      return !!(await makeTask(client, null, r, today));
    });
    if (ok) made++;
  }
  return made;
}

module.exports = { list: list, save: save, done: done, order: order, archive: archive, remove: remove, markDone: markDone, runDue: runDue, LEAD_DAYS: LEAD_DAYS, BOARDS: BOARDS };
