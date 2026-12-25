var tasks = require('./tasks.service');
var mwo = require('./maintenanceWorkOrders.service');

var entities = require('./woEntities');

// Every work order the caller may see, of every entity, in one list:
// BPL's factory (WO-), Property Management (PWO-), Marketing (MWO-),
// Bamboo Garden (BGWO-) and Star Bar (SBWO-). Each is read through its own
// service, so each keeps its own rules on who sees what; this only puts
// them side by side in one shape. `kind` is the entity's type
// (woEntities.js): factory, property, marketing, garden, starbar.
var KINDS = entities.ENTITIES.map(function (e) { return e.type; });
function boardOfKind(kind) { return entities.ENTITIES.filter(function (e) { return e.type === kind; })[0].board; }

function fromTask(t, kind) {
  return {
    id: t.id, kind: kind, entity: entities.of(boardOfKind(kind)).name, ref: t.number, title: t.title, status: t.status, priority: t.priority,
    issuedOn: t.issuedOn, dueDate: t.dueDate || null, doneOn: t.completedAt ? String(t.completedAt).slice(0, 10) : null,
    people: (t.assigneeNames || []).filter(Boolean), forWhom: t.requestedFor || '',
    overdue: !!t.overdue, open: ['completed', 'cancelled'].indexOf(t.status) < 0, forCheck: t.status === 'under_review'
  };
}

function fromJob(o) {
  return {
    id: o.id, kind: 'property', entity: entities.of('property').name, ref: o.ref, title: o.description, status: o.status, priority: o.priority,
    issuedOn: o.requestedOn, dueDate: o.scheduledOn || null, doneOn: o.completedOn || null,
    people: o.assignedTo ? [o.assignedTo.name] : [], forWhom: o.location || o.companyName || '', location: o.location || '',
    overdue: !!o.overdue, open: !!o.open, forCheck: false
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
    var rows = await tasks.list(ctx, { scope: scope, board: boardOfKind(kind) });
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
  return { items: items, me: me, summary: summarize(items, want), can: { manage: ctx.can('task.manage') } };
}

// The dashboard at the top of the All list: for each entity, how many are
// open, late, due in the next 7 days and ready to be checked.
function summarize(items, kinds) {
  var today = new Date().toISOString().slice(0, 10);
  var week = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
  var by = {};
  kinds.forEach(function (k) { by[k] = { kind: k, entity: entities.of(boardOfKind(k)).name, open: 0, late: 0, dueThisWeek: 0, forCheck: 0 }; });
  items.forEach(function (x) {
    var s = by[x.kind];
    if (!s || !x.open) return;
    s.open += 1;
    if (x.overdue) s.late += 1;
    else if (x.dueDate && String(x.dueDate).slice(0, 10) >= today && String(x.dueDate).slice(0, 10) <= week) s.dueThisWeek += 1;
    if (x.forCheck) s.forCheck += 1;
  });
  var list = kinds.map(function (k) { return by[k]; });
  var total = { kind: 'all', entity: 'All', open: 0, late: 0, dueThisWeek: 0, forCheck: 0 };
  list.forEach(function (s) { ['open', 'late', 'dueThisWeek', 'forCheck'].forEach(function (f) { total[f] += s[f]; }); });
  return { entities: list, total: total };
}

module.exports = { list: list, KINDS: KINDS };
