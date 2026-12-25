var crypto = require('crypto');
var { pool } = require('../db/pool');
var { fail } = require('../utils/errors');
var { V } = require('../utils/validate');
var entities = require('../services/woEntities');
var duplicates = require('../services/woDuplicates');
var tasksService = require('../services/tasks.service');
var mwo = require('../services/maintenanceWorkOrders.service');
var woAll = require('../services/workOrdersAll.service');

// The connector's and the AI Assistant's work order tools (tools.js puts
// them in its list): find, issue, change and cancel a WO on the board of
// the entity it is for — BPL, Marketing, Property Management, Bamboo Garden
// or Star Bar (woEntities.js). Every call goes through the WO's own service,
// so it runs with the signed-in person's own rights.

var ENTITY_NAMES = entities.ENTITIES.map(function (e) { return e.name; });
var ENTITY_HELP = 'The entity the work order is for: one of ' + ENTITY_NAMES.join(', ') + '. ' +
  'BPL is the bamboo factory\'s workshop (making and fixing products); Marketing is design, posts and campaigns; ' +
  'Property Management is repairs, maintenance and IT at our buildings and places; Bamboo Garden and Star Bar are the restaurants\' own jobs. ' +
  'If the person has not made clear which one, ask them; never guess.';

function todayISO() { return new Date().toISOString().slice(0, 10); }
function day(v) { if (!v) return null; return v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10); }

function boardFrom(said) {
  var b = entities.find(said);
  if (!b) fail('invalid', (said ? '"' + said + '" is not one of the entities. ' : 'Say which entity the work order is for. ') + 'Choose one of: ' + ENTITY_NAMES.join(', ') + '.');
  return b;
}

// A WO number as typed ("BGWO-3", "wo-0042", "PWO-1012") → { board, id, number }.
async function resolveWo(said) {
  var hit = entities.boardOfNumber(said);
  if (!hit) fail('invalid', '"' + said + '" is not a work order number. They look like WO-0042, MWO-0007, PWO-1012, BGWO-0003 or SBWO-0001.');
  var row = hit.board === 'property'
    ? (await pool.query("SELECT id FROM tasks WHERE board = 'property' AND upper(ref) = $1", [hit.ref])).rows[0]
    : (await pool.query('SELECT id FROM tasks WHERE board = $1 AND wo_no = $2', [hit.board, hit.n])).rows[0];
  if (!row) fail('notfound', 'There is no work order ' + hit.ref + '.');
  return { board: hit.board, id: row.id, number: hit.ref };
}

function statusesOf(board) {
  if (board === 'property') return mwo.STATUSES;
  return board === 'marketing' ? tasksService.MK_STATUSES : tasksService.STATUSES;
}

// The key that makes a repeated request (a retry) give back the WO it made.
function keyOf(ctx, input, board, title) {
  if (input.request_id) return 'mcp:' + ctx.employee.id + ':' + String(input.request_id).slice(0, 120);
  if (input.separate_job) return null;
  var h = crypto.createHash('sha1').update([board, title, input.description || '', input.due_date || '', input.location || '', todayISO()].join('|')).digest('hex');
  return 'mcp:' + ctx.employee.id + ':' + h;
}
async function madeBefore(key) {
  if (!key) return null;
  var r = (await pool.query('SELECT board, wo_no, ref FROM tasks WHERE client_key = $1', [key])).rows[0];
  return r ? (r.ref || tasksService.woNumber(r.wo_no, r.board)) : null;
}

function detailOfTask(t) {
  return {
    number: t.number, entity: entities.of(t.board).name, title: t.title, description: t.description || undefined, status: t.status, priority: t.priority,
    for: t.requestedFor || undefined, project: t.projectName !== '—' ? t.projectName : undefined, projectManager: t.pmName || undefined,
    team: t.assigneeNames.length ? t.assigneeNames : undefined, issued: day(t.issuedOn), due: day(t.dueDate), completed: day(t.completedAt) || undefined,
    cancelled: day(t.cancelledAt) || undefined, cancelReason: t.cancelReason || undefined, overdue: t.overdue || undefined,
    routine: t.routine ? t.routine.ref + ' ' + t.routine.name : undefined,
    comments: (t.comments || []).slice(-5).map(function (c) { return day(c.at) + ' ' + c.authorName + ': ' + c.body; })
  };
}
function detailOfJob(o) {
  return {
    number: o.ref, entity: entities.of('property').name, title: o.description, status: o.status, priority: o.priority, place: o.location || undefined,
    category: o.category || undefined, givenTo: o.assignedTo ? o.assignedTo.name : undefined, askedBy: o.requestedBy ? o.requestedBy.name : undefined,
    asked: day(o.requestedOn), scheduled: day(o.scheduledOn) || undefined, completed: day(o.completedOn) || undefined, notes: o.notes || undefined,
    overdue: o.overdue || undefined
  };
}

module.exports = function woTools(h) {
  var resolveEmployee = h.resolveEmployee, capped = h.capped, matches = h.matches;

  var list = {
    name: 'list_tasks',
    kind: 'read',
    perm: 'task.read',
    description: 'Work orders (WOs) of every entity (' + ENTITY_NAMES.join(', ') + '), or of one: number, entity, what it is, status, priority, team, date issued and due. ' +
      'Give a number (e.g. BGWO-0003) to see that one WO in full, with its latest comments. "mine" is WOs this person is on the team of or manages (or asked for, for Property Management); "all" is every WO they can see. ' +
      'Also returns, for each entity, how many are open, late, due in the next 7 days and ready to be checked.',
    input_schema: {
      type: 'object',
      properties: {
        entity: { type: 'string', enum: ENTITY_NAMES, description: 'Only this entity\'s WOs. Leave out for all of them.' },
        number: { type: 'string', description: 'One WO\'s number, to see it in full.' },
        scope: { type: 'string', enum: ['mine', 'all'] },
        open_only: { type: 'boolean', description: 'Only WOs not yet completed or cancelled. Defaults to true.' },
        status: { type: 'string', description: 'Only this status, e.g. in_progress, under_review, scheduled, on_hold.' },
        overdue_only: { type: 'boolean' },
        query: { type: 'string', description: 'Words to look for in the number, title, place, who it is for or the team.' }
      },
      additionalProperties: false
    },
    run: async function (ctx, input) {
      if (input.number) {
        var w = await resolveWo(input.number);
        return w.board === 'property' ? detailOfJob(await mwo.get(ctx, w.id)) : detailOfTask(await tasksService.get(ctx, w.id));
      }
      var kind = input.entity ? entities.of(boardFrom(input.entity)).type : undefined;
      var data = await woAll.list(ctx, { scope: input.scope || 'all', kind: kind });
      var m = matches(input.query);
      var hits = data.items.filter(function (x) {
        if (input.open_only !== false && !x.open) return false;
        if (input.status && x.status !== input.status) return false;
        if (input.overdue_only && !x.overdue) return false;
        return !input.query || m(x.ref, x.title, x.forWhom, x.people.join(' '));
      });
      return Object.assign({
        byEntity: data.summary.entities.map(function (s) { return { entity: s.entity, open: s.open, late: s.late, dueInNext7Days: s.dueThisWeek, readyForCheck: s.forCheck }; })
      }, capped(hits, function (x) {
        return {
          number: x.ref, entity: x.entity, title: x.title, status: x.status, priority: x.priority || undefined, for: x.forWhom || undefined,
          place: x.location || undefined, team: x.people.length ? x.people : undefined, issued: day(x.issuedOn), due: day(x.dueDate) || undefined, done: day(x.doneOn) || undefined,
          overdue: x.overdue || undefined
        };
      }));
    }
  };

  var create = {
    name: 'create_task',
    kind: 'action',
    perm: 'task.manage',
    description: 'Issue a work order (WO) on the board of the entity it is for, and assign its team. The entity is required: ' + ENTITY_HELP + ' ' +
      'If an open WO of that entity looks the same, this refuses and names it: tell the person, and only if they say it is a separate job call again with separate_job true. ' +
      'Sending the same request twice (with the same request_id, or the same details on the same day) gives back the WO already issued instead of a second one.',
    input_schema: {
      type: 'object',
      properties: {
        entity: { type: 'string', enum: ENTITY_NAMES, description: ENTITY_HELP },
        title: { type: 'string', description: 'What the work order is for, in a few words (up to 200 characters).' },
        description: { type: 'string' },
        due_date: { type: 'string', description: 'YYYY-MM-DD. Defaults to today. For Property Management: the day it is planned for.' },
        priority: { type: 'string', enum: ['low', 'medium', 'high', 'urgent'], description: 'urgent is for Property Management only. Defaults to medium.' },
        assignees: { type: 'array', items: { type: 'string' }, description: 'Names or employee codes of the people to assign. Defaults to the person asking. Property Management jobs are given to one person (the first named).' },
        location: { type: 'string', description: 'Property Management: the place, e.g. "Star Bar kitchen".' },
        category: { type: 'string', enum: mwo.CATEGORIES, description: 'Property Management: the kind of job.' },
        separate_job: { type: 'boolean', description: 'true only when the person has said it is a separate job from an open WO that looks the same.' },
        request_id: { type: 'string', description: 'Optional key for this request; a retry with the same key never makes a second WO.' }
      },
      required: ['entity', 'title'],
      additionalProperties: false
    },
    prepare: async function (ctx, input) {
      var board = boardFrom(input.entity);
      var e = entities.of(board);
      var title = V.text(input.title, 'Title', 200);
      var due = input.due_date ? V.date(input.due_date, 'Due date') : todayISO();
      var priority = V.oneOf(input.priority || 'medium', board === 'property' ? mwo.PRIORITIES : ['low', 'medium', 'high'], 'Priority');
      var people = [];
      for (var i = 0; i < (input.assignees || []).length; i++) people.push(await resolveEmployee(ctx, input.assignees[i]));
      if (board === 'property' && people.length > 1) fail('invalid', 'A Property Management job goes to one person: name only one.');
      if (board !== 'property' && (input.location || input.category)) fail('invalid', 'Only Property Management jobs have a place and a kind of job.');
      var key = keyOf(ctx, input, board, title);
      var before = await madeBefore(key);
      if (before) return { summary: 'This work order was already issued as ' + before + '.', payload: { already: before } };
      var text = board === 'property' ? title + (input.description ? '\n' + String(input.description).trim() : '') : title;
      if (!input.separate_job) {
        var hits = await duplicates.find(board, text, { location: input.location || '' });
        if (hits.length) {
          fail('duplicate', 'Not issued: ' + e.name + ' already has open ' + hits.map(function (x) { return x.number + ' "' + x.title + '" (' + x.status.replace(/_/g, ' ') + ')'; }).join(', ') +
            '. Ask the person whether it is the same job. Only if they say it is a separate one, call create_task again with separate_job true.');
        }
      }
      var names = people.length ? people.map(function (p) { return p.firstName + ' ' + p.lastName; }).join(', ') : 'you';
      var payload = board === 'property'
        ? { board: board, key: key, body: { description: text, location: input.location || '', category: input.category, priority: priority, scheduledOn: input.due_date ? due : null, assignedToId: people[0] ? people[0].id : null, allowDuplicate: !!input.separate_job } }
        : { board: board, key: key, body: { board: board, title: title, description: String(input.description || '').slice(0, 4000), dueDate: due, priority: priority, assigneeIds: people.map(function (p) { return p.id; }), allowDuplicate: !!input.separate_job, clientKey: key } };
      return {
        summary: 'Issue a ' + e.name + ' work order "' + title + '"' + (board === 'property' ? (input.location ? ' at ' + input.location : '') + (people[0] ? ', given to ' + names : '') : ' for ' + names + ', due ' + due) + ' (' + priority + ' priority).',
        payload: payload
      };
    },
    execute: async function (ctx, p) {
      if (p.already) return { message: 'Already issued as ' + p.already + '; nothing new was made.' };
      var again = await madeBefore(p.key);
      if (again) return { message: 'Already issued as ' + again + '; nothing new was made.' };
      if (p.board === 'property') {
        var o = await mwo.create(ctx, p.body);
        if (p.key) await pool.query('UPDATE tasks SET client_key = $2 WHERE id = $1 AND client_key IS NULL', [o.id, p.key]);
        return { message: 'Work order ' + o.ref + ' issued on Property Management\'s board: ' + o.description + '.' };
      }
      var t = await tasksService.create(ctx, p.body);
      return { message: t.repeated ? 'Already issued as ' + t.number + '; nothing new was made.' : 'Work order ' + t.number + ' issued on ' + entities.of(t.board).name + '\'s board: ' + t.title + '.' };
    }
  };

  var update = {
    name: 'update_task',
    kind: 'action',
    perm: 'task.manage',
    description: 'Change a work order, found by its number (e.g. WO-0042, MWO-0007, PWO-1012, BGWO-0003, SBWO-0001): its title, notes, due date, priority, team, place, or move it to another status. Only what is given changes. ' +
      'A WO stays on its entity\'s board. To call one off, use cancel_task.',
    input_schema: {
      type: 'object',
      properties: {
        number: { type: 'string', description: 'The WO\'s number.' },
        title: { type: 'string' },
        description: { type: 'string', description: 'Its notes. For Property Management, the title and the notes are one text: what needs doing.' },
        due_date: { type: 'string', description: 'YYYY-MM-DD. For Property Management: the day it is planned for.' },
        priority: { type: 'string', enum: ['low', 'medium', 'high', 'urgent'] },
        assignees: { type: 'array', items: { type: 'string' }, description: 'The whole new team (names or employee codes). Property Management: the one person it is given to.' },
        location: { type: 'string', description: 'Property Management only: the place.' },
        status: { type: 'string', description: 'BPL, Bamboo Garden, Star Bar: discussing, not_started, in_progress, awaiting_material, waiting, under_review, completed. Marketing: the same and scheduled. Property Management: new, scheduled, in_progress, on_hold, completed.' }
      },
      required: ['number'],
      additionalProperties: false
    },
    prepare: async function (ctx, input) {
      var w = await resolveWo(input.number);
      var said = [], body = {};
      if (w.board === 'property') await mwo.get(ctx, w.id); else await tasksService.get(ctx, w.id);
      if (input.status !== undefined) {
        if (input.status === 'cancelled') fail('invalid', 'To call off ' + w.number + ', use cancel_task with the reason.');
        V.oneOf(input.status, statusesOf(w.board), 'Status');
        said.push('status ' + input.status.replace(/_/g, ' '));
      }
      if (input.priority !== undefined) { V.oneOf(input.priority, w.board === 'property' ? mwo.PRIORITIES : ['low', 'medium', 'high'], 'Priority'); body.priority = input.priority; said.push(input.priority + ' priority'); }
      if (input.due_date !== undefined) { var d = V.date(input.due_date, 'Due date'); if (w.board === 'property') body.scheduledOn = d; else body.dueDate = d; said.push((w.board === 'property' ? 'planned for ' : 'due ') + d); }
      var people = [];
      if (input.assignees !== undefined) {
        for (var i = 0; i < input.assignees.length; i++) people.push(await resolveEmployee(ctx, input.assignees[i]));
        if (!people.length) fail('invalid', 'Name at least one person.');
        if (w.board === 'property' && people.length > 1) fail('invalid', 'A Property Management job goes to one person: name only one.');
        if (w.board === 'property') body.assignedToId = people[0].id; else body.assigneeIds = people.map(function (p) { return p.id; });
        said.push((w.board === 'property' ? 'given to ' : 'team ') + (w.board === 'property' ? [people[0]] : people).map(function (p) { return p.firstName + ' ' + p.lastName; }).join(', '));
      }
      if (w.board === 'property') {
        if (input.title !== undefined || input.description !== undefined) { body.description = [input.title, input.description].filter(Boolean).join('\n'); said.push('what needs doing: "' + body.description.slice(0, 80) + '"'); }
        if (input.location !== undefined) { body.location = input.location; said.push('place ' + input.location); }
      } else {
        if (input.location !== undefined) fail('invalid', 'Only Property Management jobs have a place.');
        if (input.title !== undefined) { body.title = V.text(input.title, 'Title', 200); said.push('title "' + body.title + '"'); }
        if (input.description !== undefined) { body.description = String(input.description).slice(0, 4000); said.push('new notes'); }
      }
      if (!said.length) fail('invalid', 'Say what to change on ' + w.number + '.');
      return { summary: 'Change ' + w.number + ': ' + said.join(', ') + '.', payload: { board: w.board, id: w.id, number: w.number, body: body, status: input.status } };
    },
    execute: async function (ctx, p) {
      var changed = Object.keys(p.body).length > 0;
      if (p.board === 'property') {
        if (changed) await mwo.update(ctx, p.id, p.body);
        if (p.status) await mwo.setStatus(ctx, p.id, { status: p.status });
      } else {
        if (changed) await tasksService.update(ctx, p.id, p.body);
        if (p.status) await tasksService.setStatus(ctx, p.id, p.status, {});
      }
      return { message: p.number + ' changed.' };
    }
  };

  var cancel = {
    name: 'cancel_task',
    kind: 'action',
    perm: 'task.manage',
    description: 'Call off (cancel) a work order, found by its number, with the reason, which is kept on it and in its history. It stays on its board, cancelled, and can be reopened on screen.',
    input_schema: {
      type: 'object',
      properties: {
        number: { type: 'string', description: 'The WO\'s number, e.g. SBWO-0004.' },
        reason: { type: 'string', description: 'Why it is called off (up to 300 characters).' }
      },
      required: ['number', 'reason'],
      additionalProperties: false
    },
    prepare: async function (ctx, input) {
      var w = await resolveWo(input.number);
      var reason = V.text(input.reason, 'Reason', 300);
      var now = w.board === 'property' ? await mwo.get(ctx, w.id) : await tasksService.get(ctx, w.id);
      if (now.status === 'cancelled') fail('invalid', w.number + ' is already cancelled.');
      if (now.status === 'completed') fail('invalid', w.number + ' is already completed; reopen it on screen first if it should be called off.');
      return { summary: 'Cancel ' + w.number + ' "' + (now.title || now.description) + '": ' + reason, payload: { board: w.board, id: w.id, number: w.number, reason: reason } };
    },
    execute: async function (ctx, p) {
      if (p.board === 'property') await mwo.setStatus(ctx, p.id, { status: 'cancelled', reason: p.reason });
      else await tasksService.setStatus(ctx, p.id, 'cancelled', { reason: p.reason });
      return { message: p.number + ' cancelled.' };
    }
  };

  return { list: list, create: create, update: update, cancel: cancel };
};
