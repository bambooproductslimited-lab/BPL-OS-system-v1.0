var tasks = require('./tasks.service');
var mwo = require('./maintenanceWorkOrders.service');

// Every work order the caller may see, of all three kinds, in one list:
// Factory (BPL's, WO-), Property (PWO-) and Marketing (MWO-). Each kind is
// read through its own service, so each keeps its own rules on who sees
// what; this only puts them side by side in one shape.
var KINDS = ['factory', 'property', 'marketing'];

function fromTask(t, kind) {
  return {
    id: t.id, kind: kind, ref: t.number, title: t.title, status: t.status, priority: t.priority,
    issuedOn: t.issuedOn, dueDate: t.dueDate || null, doneOn: t.completedAt ? String(t.completedAt).slice(0, 10) : null,
    people: (t.assigneeNames || []).filter(Boolean), forWhom: t.requestedFor || '',
    overdue: !!t.overdue, open: ['completed', 'cancelled'].indexOf(t.status) < 0
  };
}

function fromJob(o) {
  return {
    id: o.id, kind: 'property', ref: o.ref, title: o.description, status: o.status, priority: o.priority,
    issuedOn: o.requestedOn, dueDate: o.scheduledOn || null, doneOn: o.completedOn || null,
    people: o.assignedTo ? [o.assignedTo.name] : [], forWhom: o.location || o.companyName || '',
    overdue: !!o.overdue, open: !!o.open
  };
}

async function list(ctx, q) {
  q = q || {};
  var scope = q.scope === 'all' ? 'all' : 'mine';
  var want = KINDS.indexOf(q.kind) >= 0 ? [q.kind] : KINDS;
  var me = ctx.employee ? ctx.employee.id : null;
  var parts = await Promise.all(want.map(async function (kind) {
    if (kind === 'property') {
      var orders = (await mwo.list(ctx, {})).orders;
      if (scope === 'mine') orders = orders.filter(function (o) { return o.mine && (o.mine.given || o.mine.asked); });
      return orders.map(fromJob);
    }
    var rows = await tasks.list(ctx, { scope: scope, board: kind === 'marketing' ? 'marketing' : 'bpl' });
    return rows.map(function (t) { return fromTask(t, kind); });
  }));
  var items = [].concat.apply([], parts);
  // Open ones first, the latest due first among them; then the finished, newest first.
  items.sort(function (a, b) {
    if (a.open !== b.open) return a.open ? -1 : 1;
    var da = (a.open ? a.dueDate || a.issuedOn : a.doneOn || a.issuedOn) || '';
    var db = (b.open ? b.dueDate || b.issuedOn : b.doneOn || b.issuedOn) || '';
    return a.open ? da.localeCompare(db) : db.localeCompare(da);
  });
  return { items: items, me: me, can: { manage: ctx.can('task.manage') } };
}

module.exports = { list: list, KINDS: KINDS };
