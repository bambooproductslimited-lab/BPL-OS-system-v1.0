var { pool, withTransaction } = require('../db/pool');
var { fail } = require('../utils/errors');
var { V } = require('../utils/validate');
var { audit } = require('../utils/audit');
var { notify } = require('../utils/notify');
var { visibleEmployee, fetchEmployeeById } = require('../middleware/rbac');
var woStock = require('./woStock.service');

var MAX_DONE_PHOTOS = 3;

// Work orders (WOs) — the tasks table, recorded the way the workshop has
// kept them in its Google Form and sheet (migration 0136): a number
// (WO-0001), who it is for (one of our companies, a customer, or a name),
// the item, quantity, specification, materials and process, a project
// manager over the team, the date issued and the estimated date due, and
// the timing the sheet worked out by hand (days to close, on time or not).
//
// A WO may make items kept on the daily stock sheet (woStock.service.js,
// migration 0226): picked on the form, they go onto that day's stock sheet
// when it is completed, and the stores team is texted. Photos of the
// finished work (done_photos) may go with "completed"; none are needed.

var STATUSES = ['discussing', 'not_started', 'in_progress', 'awaiting_material', 'waiting', 'under_review', 'completed', 'cancelled'];
// Marketing's WOs have one more step: approved and scheduled to go out (migration 0254).
var MK_STATUSES = ['discussing', 'not_started', 'in_progress', 'awaiting_material', 'waiting', 'under_review', 'scheduled', 'completed', 'cancelled'];
var CLOSED = ['completed', 'cancelled'];

function todayISO() { return new Date().toISOString().slice(0, 10); }
function dayOf(ts) { return ts ? new Date(ts).toISOString().slice(0, 10) : null; }
function daysBetween(a, b) { return Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 86400000); }
// The boards of work orders in this service, one per entity, each with its
// own numbers (woEntities.js): BPL's (WO-0001, the workshop's sheet),
// Marketing's (MWO-0001), Bamboo Garden's (BGWO-0001) and Star Bar's
// (SBWO-0001). Property Management's jobs are in the same table but are
// read and written by maintenanceWorkOrders.service.js.
var entities = require('./woEntities');
var woStaff = require('./woStaff');
var duplicates = require('./woDuplicates');
var BOARDS = ['bpl', 'marketing', 'garden', 'starbar'];
function boardOf(b) { return BOARDS.indexOf(b) >= 0 ? b : 'bpl'; }
function woNumber(n, board) { var e = entities.of(board) || entities.of('bpl'); return e.prefix + String(n).padStart(4, '0'); }
// Where a notification about a WO takes you: its own board's page.
function woLink(board, id) {
  if (board === 'marketing') return '/marketing-wo' + (id ? '?open=' + id : '');
  if (board === 'garden' || board === 'starbar') return '/work-orders?type=' + board + (id ? '&open=' + id : '');
  return 'tasks' + (id ? ':' + id : '');
}
// A project closes itself when its work orders are all done, and reopens
// when one is open again (projects.service.js syncClosing); every change
// to a WO's status or project goes through here, inside its transaction.
function syncProjects(db, ctx, ids) { return require('./projects.service').syncClosing(db, ctx, ids); }

// Ported from kernel.js's taskVisible(ctx, t). The project manager sees
// their WOs too. `cache` (optional) keeps project departments and assignees
// already looked up, for list().
async function taskVisible(ctx, task, cache) {
  if (task.assigneeIds.indexOf(ctx.employee.id) >= 0) return true;
  if (task.createdBy === ctx.employee.id) return true;
  if (task.projectManagerId && task.projectManagerId === ctx.employee.id) return true;
  if (!ctx.can('task.read')) return false;
  if (ctx.can('employee.read.all')) return true;
  cache = cache || {};
  if (task.projectId) {
    cache.projects = cache.projects || {};
    if (!(task.projectId in cache.projects)) {
      var projRes = await pool.query('SELECT department_id FROM projects WHERE id = $1', [task.projectId]);
      cache.projects[task.projectId] = projRes.rows[0] ? projRes.rows[0].department_id : null;
    }
    if (cache.projects[task.projectId] && cache.projects[task.projectId] === ctx.employee.department_id) return true;
  }
  if (ctx.can('task.manage')) {
    cache.people = cache.people || {};
    var people = task.assigneeIds.concat(task.projectManagerId ? [task.projectManagerId] : []);
    for (var i = 0; i < people.length; i++) {
      if (!(people[i] in cache.people)) cache.people[people[i]] = await visibleEmployee(ctx, await fetchEmployeeById(people[i]));
      if (cache.people[people[i]]) return true;
    }
  }
  return false;
}

async function loadTask(id) {
  if (!/^[0-9a-f-]{36}$/i.test(String(id || ''))) return null;
  var res = await pool.query("SELECT * FROM tasks WHERE id = $1 AND board <> 'property'", [id]);
  var t = res.rows[0];
  if (!t) return null;
  var assigneeRes = await pool.query('SELECT employee_id FROM task_assignees WHERE task_id = $1', [id]);
  return {
    id: t.id, woNo: t.wo_no, title: t.title, projectId: t.project_id, assigneeIds: assigneeRes.rows.map(function (r) { return r.employee_id; }),
    priority: t.priority, dueDate: t.due_date, status: t.status, createdBy: t.created_by, createdAt: t.created_at, description: t.description,
    completedAt: t.completed_at, projectManagerId: t.project_manager_id, issuedOn: t.issued_on, board: boardOf(t.board), row: t
  };
}

// Name, photo version, department and company of every person given, in
// one query: { id: { name, photo, departmentId, companyCode } }.
async function peopleById(ids) {
  var out = {};
  var uniq = Array.from(new Set(ids.filter(Boolean)));
  if (!uniq.length) return out;
  var res = await pool.query(
    'SELECT e.id, e.first_name, e.last_name, e.photo_key, e.photo_updated_at, e.department_id, c.code AS company_code ' +
    'FROM employees e LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN companies c ON c.id = d.company_id WHERE e.id = ANY($1)',
    [uniq]
  );
  res.rows.forEach(function (e) {
    out[e.id] = {
      id: e.id, name: e.first_name + ' ' + e.last_name, departmentId: e.department_id, companyCode: e.company_code,
      photo: e.photo_key && e.photo_updated_at ? new Date(e.photo_updated_at).getTime() : null
    };
  });
  return out;
}
function person(people, id) { return people[id] || { id: id, name: '—', photo: null }; }

// kernel.js: handlers['tasks.list'] — params.companyId/departmentId keep a
// task if AT LEAST ONE assignee belongs to that company/department (a task
// has no single department of its own — it can span several assignees
// across companies, unlike Attendance/Leave/Payroll's one-employee-per-row
// shape), resolved via a set of eligible employee ids so the check below
// stays a plain array lookup instead of a query per task.
async function eligibleEmployeeIds(companyId, departmentId) {
  if (!companyId && !departmentId) return null;
  var where = [], args = [];
  if (departmentId) { args.push(departmentId); where.push('e.department_id = $' + args.length); }
  else if (companyId) { args.push(companyId); where.push('d.company_id = $' + args.length); }
  var res = await pool.query(
    'SELECT e.id FROM employees e JOIN departments d ON d.id = e.department_id WHERE ' + where.join(' AND '),
    args
  );
  return new Set(res.rows.map(function (r) { return r.id; }));
}

// Everything a WO row reads, with what it links to: its project, the
// company or customer it is for, the sales order (by number) and the
// catalogue product (by code, when the WO names exactly one).
var SELECT_WO =
  'SELECT t.*, p.name AS project_name, fc.code AS for_company_code, fc.name AS for_company_name, cu.name AS customer_display, ' +
  '(SELECT so.id FROM sales_orders so WHERE t.so_ref <> \'\' AND lower(so.order_no) = lower(t.so_ref) LIMIT 1) AS sales_order_id, ' +
  '(SELECT json_build_object(\'id\', pr.id, \'name\', pr.name) FROM products pr WHERE t.item_code <> \'\' AND lower(pr.sku) = lower(t.item_code) LIMIT 1) AS product, ' +
  '(SELECT array_agg(employee_id) FROM task_assignees ta WHERE ta.task_id = t.id) AS assignee_ids, ' +
  '(SELECT count(*)::int FROM task_comments tc WHERE tc.task_id = t.id) AS comment_count, ' +
  '(SELECT json_build_object(\'ref\', rt.ref, \'name\', rt.name) FROM wo_routines rt WHERE rt.id = t.routine_id) AS routine, ' +
  "(SELECT coalesce(json_agg(json_build_object('productId', si.product_id, 'qty', si.qty, 'addedOn', si.added_on, 'name', pr.name, 'sku', pr.sku, 'unit', pr.unit) " +
  "ORDER BY pr.sheet_order NULLS LAST, pr.sku), '[]') FROM task_stock_items si JOIN products pr ON pr.id = si.product_id WHERE si.task_id = t.id) AS stock_items " +
  'FROM tasks t LEFT JOIN projects p ON p.id = t.project_id LEFT JOIN companies fc ON fc.id = t.for_company_id ' +
  'LEFT JOIN customers cu ON cu.id = t.customer_id ';

// One WO as the pages read it, with the timing the sheet worked out:
// days to close (issued → completed), the days planned (issued → due), on
// time or late, and how long an open WO has been going.
function shape(r, people) {
  var today = todayISO();
  var assigneeIds = r.assignee_ids || [];
  var assignees = assigneeIds.map(function (id) { return person(people, id); });
  var pm = r.project_manager_id ? person(people, r.project_manager_id) : null;
  var open = CLOSED.indexOf(r.status) < 0;
  var issued = r.issued_on || dayOf(r.created_at);
  var doneDay = r.status === 'completed' ? dayOf(r.completed_at) : null;
  var overdue = !!(r.due_date && r.due_date < today && open);
  var codes = assignees.map(function (a) { return a.companyCode; }).concat([r.for_company_code]).filter(Boolean);
  return {
    id: r.id, woNo: r.wo_no, number: woNumber(r.wo_no, r.board), board: boardOf(r.board), title: r.title, description: r.description,
    projectId: r.project_id, projectName: r.project_name || '—', priority: r.priority, status: r.status,
    forCompanyId: r.for_company_id, forCompanyCode: r.for_company_code || null, forCompanyName: r.for_company_name || null,
    customerId: r.customer_id, customerName: r.customer_display || r.customer_name || '',
    requestedFor: r.for_company_name || r.customer_display || r.customer_name || '',
    contact: r.contact, soRef: r.so_ref, salesOrderId: r.sales_order_id || null,
    itemCode: r.item_code, product: r.product || null, quantity: r.quantity, specification: r.specification,
    materials: r.materials, materialQuantity: r.material_quantity, materialSpec: r.material_spec, process: r.process,
    workKind: r.work_kind || '', channels: r.channels || [],
    projectManagerId: r.project_manager_id, projectManager: pm ? { id: pm.id, name: pm.name, photo: pm.photo } : null,
    pmName: pm ? pm.name : r.pm_name || '',
    assigneeIds: assigneeIds, assigneeNames: assignees.map(function (a) { return a.name; }).concat(r.team_names ? [r.team_names] : []),
    assignees: assignees.map(function (a) { return { id: a.id, name: a.name, photo: a.photo }; }), teamNames: r.team_names,
    createdBy: r.created_by, createdByName: r.prepared_by_name || person(people, r.created_by).name, preparedByName: r.prepared_by_name,
    createdAt: r.created_at, issuedOn: issued, dueDate: r.due_date, completedAt: r.completed_at, cancelledAt: r.cancelled_at,
    cancelReason: r.status === 'cancelled' ? r.cancel_reason || null : null,
    // A completed date given by hand, and why (completedDate below).
    completedOnReason: r.status === 'completed' ? r.completed_on_reason || null : null,
    completedOnSetBy: r.status === 'completed' && r.completed_on_set_by ? person(people, r.completed_on_set_by).name : null,
    completedOnSetAt: r.status === 'completed' ? r.completed_on_set_at || null : null,
    workers: r.workers, workDays: r.work_days === null || r.work_days === undefined ? null : Number(r.work_days),
    departmentIds: Array.from(new Set(assignees.map(function (a) { return a.departmentId; }).filter(Boolean))),
    companyCodes: Array.from(new Set(codes)),
    overdue: overdue, daysOverdue: overdue ? daysBetween(r.due_date, today) : 0,
    daysOpen: open && issued ? Math.max(0, daysBetween(issued, today)) : null,
    daysToClose: doneDay && issued ? Math.max(0, daysBetween(issued, doneDay)) : null,
    plannedDays: r.due_date && issued ? daysBetween(issued, r.due_date) : null,
    onTime: doneDay && r.due_date ? doneDay <= r.due_date : null,
    imported: !!r.sheet_stamp, commentCount: r.comment_count || 0,
    // The routine that made it (woRoutines.service.js), and whether it made it by itself.
    routineId: r.routine_id || null, routine: r.routine || null, autoMade: !!r.auto_made,
    // Items it makes for the daily stock sheet; addedOn once they are on it.
    stockItems: (r.stock_items || []).map(function (x) { return { productId: x.productId, name: x.name, sku: x.sku, unit: x.unit || '', qty: Number(x.qty), addedOn: x.addedOn || null }; }),
    // Photos of the finished work (GET /api/tasks/:id/photos/:n).
    donePhotos: (r.done_photos || []).map(function (p, n) { return { n: n, at: p.at || null }; })
  };
}

async function list(ctx, params) {
  params = params || {};
  var scope = params.scope || 'mine';
  var eligibleIds = await eligibleEmployeeIds(params.companyId, params.departmentId);
  // One board at a time: BPL's unless another is asked for (?board=marketing …).
  var res = await pool.query(SELECT_WO + 'WHERE t.board = $1 ORDER BY t.due_date, t.wo_no', [boardOf(params.board)]);

  var kept = [], cache = {};
  for (var i = 0; i < res.rows.length; i++) {
    var r = res.rows[i];
    var assigneeIds = r.assignee_ids || [];
    var task = { id: r.id, projectId: r.project_id, createdBy: r.created_by, assigneeIds: assigneeIds, projectManagerId: r.project_manager_id };
    if (!(await taskVisible(ctx, task, cache))) continue;
    // "Mine": the WOs I am on the team of, or manage.
    if (scope === 'mine' && assigneeIds.indexOf(ctx.employee.id) < 0 && r.project_manager_id !== ctx.employee.id) continue;
    if (params.status && r.status !== params.status) continue;
    if (params.q) {
      var q = String(params.q).toLowerCase();
      if ((r.title + ' ' + woNumber(r.wo_no, r.board) + ' ' + (r.customer_name || '') + ' ' + (r.for_company_name || '')).toLowerCase().indexOf(q) < 0) continue;
    }
    if (eligibleIds && !assigneeIds.some(function (id) { return eligibleIds.has(id); })) continue;
    kept.push(r);
  }

  var people = await peopleById(kept.reduce(function (ids, r) { return ids.concat(r.assignee_ids || [], [r.created_by, r.project_manager_id, r.completed_on_set_by]); }, []));
  return kept.map(function (r) { return shape(r, people); });
}

// kernel.js: handlers['tasks.get']
async function get(ctx, id) {
  var task = await loadTask(id);
  if (!task) fail('notfound', 'Work order not found.');
  if (!(await taskVisible(ctx, task))) fail('forbidden', 'Outside your scope.');

  var r = (await pool.query(SELECT_WO + "WHERE t.id = $1 AND t.board <> 'property'", [id])).rows[0];
  var commentsRes = await pool.query('SELECT tc.* FROM task_comments tc WHERE tc.task_id = $1 ORDER BY tc.at', [id]);
  var people = await peopleById((r.assignee_ids || []).concat([r.created_by, r.project_manager_id, r.completed_on_set_by], commentsRes.rows.map(function (c) { return c.author_id; })));
  return Object.assign(shape(r, people), {
    comments: commentsRes.rows.map(function (c) {
      var a = person(people, c.author_id);
      return { id: c.id, authorId: c.author_id, body: c.text, at: c.at, authorName: a.name, authorPhoto: a.photo };
    })
  });
}

// ── reading what was typed ─────────────────────────────────────────────

function opt(v, label, max) {
  v = v === null || v === undefined ? '' : String(v).trim();
  if (v.length > max) fail('invalid', label + ' must be under ' + max + ' characters.');
  return v;
}
function optNumber(v, label, max, whole) {
  if (v === null || v === undefined || String(v).trim() === '') return null;
  var n = Number(v);
  if (!isFinite(n) || n < 0 || n > max || (whole && Math.floor(n) !== n)) fail('invalid', label + ' must be a number from 0 to ' + max + '.');
  return n;
}
async function existing(table, id, label) {
  if (!id) return null;
  if (!/^[0-9a-f-]{36}$/i.test(String(id))) fail('invalid', label + ' was not found.');
  var r = (await pool.query('SELECT id FROM ' + table + ' WHERE id = $1', [id])).rows[0];
  if (!r) fail('invalid', label + ' was not found.');
  return r.id;
}

// The WO's own fields from a create/update body; `was` (on update) fills in
// whatever the body leaves out.
var MK_KINDS = ['design', 'social_post', 'video', 'photo', 'campaign', 'customer_follow_up', 'event', 'report', 'other'];
var MK_CHANNELS = ['facebook', 'instagram', 'tiktok', 'whatsapp', 'linkedin', 'x', 'youtube', 'website', 'email', 'print', 'in_store'];
function channelsOf(v) {
  if (v === null || v === undefined || v === '') return [];
  if (!Array.isArray(v)) fail('invalid', 'Channels must be a list.');
  var out = [];
  v.forEach(function (c) {
    if (MK_CHANNELS.indexOf(c) < 0) fail('invalid', 'Channels: "' + String(c).slice(0, 30) + '" is not one of the choices.');
    if (out.indexOf(c) < 0) out.push(c);
  });
  return out;
}
async function fields(p, was) {
  was = was || {};
  function pick(key, fallback) { return p[key] !== undefined ? p[key] : was[key] !== undefined ? was[key] : fallback; }
  // With no date issued, it was issued today, or by the day it is due if that is earlier.
  var dueGiven = pick('dueDate', null);
  var issuedOn = V.date(pick('issuedOn', null) || (dueGiven && /^\d{4}-\d{2}-\d{2}$/.test(dueGiven) && dueGiven < todayISO() ? dueGiven : todayISO()), 'Date issued');
  var dueDate = V.date(dueGiven || issuedOn, 'Estimated date due');
  // An old WO from the sheet may be due before it was issued; only a new
  // WO, or a change to either date, has to put them in order.
  var datesChanged = !was.issuedOn || issuedOn !== was.issuedOn || dueDate !== was.dueDate;
  if (datesChanged && dueDate < issuedOn) fail('invalid', 'The date due can’t be before the date issued.');
  var forCompanyId = await existing('companies', pick('forCompanyId', null), 'That company');
  var customerId = forCompanyId ? null : await existing('customers', pick('customerId', null), 'That customer');
  return {
    title: V.text(pick('title', ''), 'Description of the work', 200),
    description: opt(pick('description', ''), 'Notes', 4000),
    projectId: (await existing('projects', pick('projectId', null), 'That project')) || null,
    priority: V.oneOf(pick('priority', 'medium') || 'medium', ['low', 'medium', 'high'], 'Priority'),
    issuedOn: issuedOn, dueDate: dueDate,
    forCompanyId: forCompanyId, customerId: customerId,
    customerName: forCompanyId || customerId ? '' : opt(pick('customerName', ''), 'Customer name', 120),
    contact: opt(pick('contact', ''), 'Contact', 120),
    soRef: opt(pick('soRef', ''), 'Sales order number', 40),
    itemCode: opt(pick('itemCode', ''), 'Item number', 60),
    quantity: opt(pick('quantity', ''), 'Quantity', 60),
    specification: opt(pick('specification', ''), 'Specification', 1000),
    materials: opt(pick('materials', ''), 'Material needed', 1000),
    materialQuantity: opt(pick('materialQuantity', ''), 'Material quantity', 200),
    materialSpec: opt(pick('materialSpec', ''), 'Material specification', 500),
    process: opt(pick('process', ''), 'Process', 1000),
    // Marketing's WOs: the kind of work and where it goes out (migration 0253).
    workKind: V.oneOf(pick('workKind', '') || '', [''].concat(MK_KINDS), 'Kind of work'),
    channels: channelsOf(pick('channels', [])),
    projectManagerId: (await existing('employees', pick('projectManagerId', null), 'That project manager')) || null,
    workers: optNumber(pick('workers', null), 'Number of workers', 500, true),
    workDays: optNumber(pick('workDays', null), 'Number of days', 3650, false)
  };
}
var COLUMNS = [
  ['title', 'title'], ['description', 'description'], ['projectId', 'project_id'], ['priority', 'priority'], ['issuedOn', 'issued_on'], ['dueDate', 'due_date'],
  ['forCompanyId', 'for_company_id'], ['customerId', 'customer_id'], ['customerName', 'customer_name'], ['contact', 'contact'], ['soRef', 'so_ref'],
  ['itemCode', 'item_code'], ['quantity', 'quantity'], ['specification', 'specification'], ['materials', 'materials'], ['materialQuantity', 'material_quantity'],
  ['materialSpec', 'material_spec'], ['process', 'process'], ['projectManagerId', 'project_manager_id'], ['workers', 'workers'], ['workDays', 'work_days'],
  ['workKind', 'work_kind'], ['channels', 'channels']
];
// The fields of a stored WO, by the names fields() reads.
function asInput(row) {
  var out = {};
  COLUMNS.forEach(function (c) { out[c[0]] = row[c[1]]; });
  out.workDays = row.work_days === null ? null : Number(row.work_days);
  return out;
}

// A notification's link "tasks:<id>" opens that WO (NotificationsBell, sw.js).
async function tellTeam(client, ctx, ids, f, woNo, taskId, board) {
  for (var i = 0; i < ids.length; i++) {
    if (ids[i] !== ctx.employee.id) await notify(client, ids[i], 'New work order ' + woNumber(woNo, board), f.title, woLink(board, taskId));
  }
}

// kernel.js: handlers['tasks.create']. A new WO starts as Issued, or as
// Discussing while it is still being talked over.
async function create(ctx, p) {
  if (!ctx.can('task.manage')) fail('forbidden', 'Your role does not allow this action (task.manage).');
  var assigneeIds = (p.assigneeIds && p.assigneeIds.length) ? p.assigneeIds : [ctx.employee.id];
  for (var a = 0; a < assigneeIds.length; a++) await existing('employees', assigneeIds[a], 'A team member');
  var f = await fields(p);
  var status = V.oneOf(p.status || 'not_started', ['discussing', 'not_started'], 'Status');
  // Which entity it is for has to be said: there is no default.
  if (!p.board) fail('invalid', 'Choose which entity the work order is for: ' + BOARDS.map(function (b) { return entities.of(b).name; }).join(', ') + '.');
  var board = V.oneOf(p.board, BOARDS, 'Entity');
  // Only BPL's staff go across entities (woStaff.js). Nobody picked makes
  // the WO the creator's, which is no pick.
  await woStaff.check(null, board, ((p.assigneeIds && p.assigneeIds.length) ? p.assigneeIds : []).concat([f.projectManagerId]));
  var clientKey = p.clientKey ? opt(p.clientKey, 'Request key', 200) : null;
  // The same request again (a retry, a double tap): the WO it made.
  if (clientKey) {
    var again = (await pool.query('SELECT id FROM tasks WHERE client_key = $1', [clientKey])).rows[0];
    if (again) return Object.assign(await get(ctx, again.id), { projectChanges: [], repeated: true });
  }
  await duplicates.guard(board, f.title, { allowDuplicate: p.allowDuplicate === true });
  var stockItems = await woStock.readItems(p.stockItems);

  var changes = [];
  var newId = await withTransaction(async function (client) {
    var cols = COLUMNS.map(function (c) { return c[1]; }).concat(['status', 'created_by', 'board', 'client_key']);
    var vals = COLUMNS.map(function (c) { return f[c[0]]; }).concat([status, ctx.employee.id, board, clientKey]);
    var marks = vals.map(function (_, i) { return '$' + (i + 1); });
    // Each board takes the next of its own numbers; BPL's is the column's default.
    if (board !== 'bpl') { cols.push('wo_no'); marks.push("nextval('" + entities.of(board).seq + "')"); }
    var res = await client.query(
      'INSERT INTO tasks (' + cols.join(', ') + ') VALUES (' + marks.join(',') + ') RETURNING id, wo_no, title, board',
      vals
    );
    var t = res.rows[0];
    for (var i = 0; i < assigneeIds.length; i++) await client.query('INSERT INTO task_assignees (task_id, employee_id) VALUES ($1,$2)', [t.id, assigneeIds[i]]);
    await woStock.setItems(client, t.id, stockItems || []);
    var told = assigneeIds.concat(f.projectManagerId && assigneeIds.indexOf(f.projectManagerId) < 0 ? [f.projectManagerId] : []);
    await tellTeam(client, ctx, told, f, t.wo_no, t.id, t.board);
    await audit(client, ctx, 'task.create', 'task', t.id, 'Issued ' + woNumber(t.wo_no, t.board) + ' "' + t.title + '".');
    changes = await syncProjects(client, ctx, [f.projectId]);
    return t.id;
  });
  // get() reads via the plain pool, so it must run after the transaction
  // above has committed — reading through `client` mid-transaction would see
  // uncommitted state on a *different* connection, hence the two-step return.
  return Object.assign(await get(ctx, newId), { projectChanges: changes });
}

// kernel.js: handlers['tasks.setStatus']. body: { photos } — completing
// may take up to 3 photos of the finished work (JPEG data URLs, made small
// on the phone); they are optional. A WO that makes stock sheet items
// puts them on the day's sheet when completed, and takes them back off when
// reopened; the people chosen on the stock sheet page are told.
async function setStatus(ctx, id, status, body) {
  body = body || {};
  var task = await loadTask(id);
  if (!task) fail('notfound', 'Work order not found.');
  if (!(await taskVisible(ctx, task))) fail('forbidden', 'Outside your scope.');
  status = V.oneOf(status, task.board === 'marketing' ? MK_STATUSES : STATUSES, 'Status');

  if (status === task.status) return get(ctx, id);
  var label = woNumber(task.woNo, task.board) + ' "' + task.title + '"';
  var me = { id: id, number: woNumber(task.woNo, task.board), title: task.title };
  var shots = [];
  // Photos of the finished work: optional (any sent must be real photos).
  if (status === 'completed' && Array.isArray(body.photos) && body.photos.filter(Boolean).length) {
    shots = await photosFrom(ctx, body.photos, woNumber(task.woNo, task.board).toLowerCase() + '-done');
  }
  // The day it was really finished, when that was not today (with a reason).
  var given = status === 'completed' ? completedDate(task, body.completedOn, body.reason) : null;
  // Why it is called off, when said (kept on the WO and in its history).
  var cancelReason = status === 'cancelled' ? opt(body.reason, 'Reason', 500) : '';
  var changes = [], added = [], removed = [];
  await withTransaction(async function (client) {
    // completed_at / cancelled_at record when it was closed; reopening clears them.
    await client.query(
      "UPDATE tasks SET status = $1, completed_at = CASE WHEN $1 = 'completed' THEN coalesce($4::timestamptz, now()) ELSE NULL END, " +
      "cancelled_at = CASE WHEN $1 = 'cancelled' THEN now() ELSE NULL END, " +
      "completed_on_reason = CASE WHEN $4::timestamptz IS NULL THEN NULL ELSE $5 END, " +
      "completed_on_set_by = CASE WHEN $4::timestamptz IS NULL THEN NULL ELSE $6::uuid END, " +
      "completed_on_set_at = CASE WHEN $4::timestamptz IS NULL THEN NULL ELSE now() END, " +
      "cancel_reason = CASE WHEN $1 = 'cancelled' THEN $7 ELSE NULL END, " +
      'done_photos = coalesce($3::jsonb, done_photos) WHERE id = $2',
      [status, id, shots.length ? JSON.stringify((task.row.done_photos || []).concat(shots).slice(-9)) : null,
        given ? given.at : null, given ? given.reason : null, given ? ctx.employee.id : null, cancelReason || null]
    );
    if (given) {
      await client.query('INSERT INTO task_comments (task_id, author_id, text) VALUES ($1,$2,$3)',
        [id, ctx.employee.id, 'Completed date set to ' + given.date + ' (marked completed on ' + todayISO() + '). Reason: ' + given.reason]);
    }
    // The stock sheet: on when completed, back off when a completed WO is reopened.
    if (status === 'completed') added = await woStock.addToSheet(client, ctx, me);
    // A routine's work order completed: the routine is done that day, and its next day moves on.
    if (status === 'completed' && task.row.routine_id) {
      await require('./woRoutines.service').markDone(client, ctx, task.row.routine_id, given ? given.date : todayISO(), '', id);
    }
    else if (task.status === 'completed') removed = await woStock.takeOffSheet(client, ctx, me);
    if (added.length) await woStock.notifyTold(client, ctx, me, added, 'added');
    if (removed.length) await woStock.notifyTold(client, ctx, me, removed, 'removed');
    // Whoever issued the WO, and its project manager, hear when it is ready
    // to check or done, unless they moved it themselves.
    if (status === 'under_review' || status === 'completed') {
      var who = ctx.employee.first_name + ' ' + ctx.employee.last_name;
      var told = [task.createdBy, task.projectManagerId].filter(function (x, i, all) { return x && x !== ctx.employee.id && all.indexOf(x) === i; });
      for (var i = 0; i < told.length; i++) {
        await notify(client, told[i],
          status === 'completed' ? 'Work order completed' : task.board === 'marketing' ? 'Work order ready for approval' : 'Work order ready for checking',
          who + (status === 'completed' ? ' completed ' : ' sent ') + label + (status === 'completed' ? '.' : task.board === 'marketing' ? ' for approval.' : ' for checking.'),
          woLink(task.board, id));
      }
    }
    await audit(client, ctx, 'task.status', 'task', id, 'Set ' + label + ' to ' + status + '.' + (cancelReason ? ' Reason: ' + cancelReason : '') + (given ? ' Completed date ' + given.date + ': ' + given.reason : '') + (shots.length ? ' ' + shots.length + ' photo(s) of the finished work.' : ''));
    changes = await syncProjects(client, ctx, [task.projectId]);
  });
  var texted = added.length ? await woStock.textTold(ctx, me, added, 'added') : removed.length ? await woStock.textTold(ctx, me, removed, 'removed') : null;
  return Object.assign(await get(ctx, id), { projectChanges: changes, stock: { added: added, removed: removed, texted: texted } });
}

// A completed date given by hand: { date, at, reason }, or null when none
// was given or it is today (the usual case: no reason needed). Not in the
// future, not before the WO was issued, and never without a reason, since
// it moves the WO into another week's figures.
function completedDate(task, date, reason) {
  if (date === undefined || date === null || date === '') return null;
  date = String(date).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(new Date(date + 'T12:00:00Z').getTime())) fail('validation', 'The completed date is not a date.');
  if (date === todayISO()) return null;
  if (date > todayISO()) fail('validation', 'The completed date cannot be in the future.');
  var issued = task.issuedOn ? String(task.issuedOn).slice(0, 10) : dayOf(task.createdAt);
  if (issued && date < issued) fail('validation', 'The completed date cannot be before the work order was issued (' + issued + ').');
  reason = String(reason || '').trim();
  if (reason.length < 5) fail('validation', 'Say why the completed date is different from today.');
  // Midday UTC: the same calendar day in Ghana and on every screen.
  return { date: date, at: date + 'T12:00:00Z', reason: reason.slice(0, 500) };
}

// POST /api/tasks/:id/completed-on { date, reason } — change the completed
// date of a WO already completed (task.manage). Always with a reason, kept
// on the WO and in its comments, so the week it counts in is never moved
// quietly.
async function setCompletedOn(ctx, id, body) {
  body = body || {};
  if (!ctx.can('task.manage')) fail('forbidden', 'Your role does not allow this action (task.manage).');
  var task = await loadTask(id);
  if (!task) fail('notfound', 'Work order not found.');
  if (!(await taskVisible(ctx, task))) fail('forbidden', 'Outside your scope.');
  if (task.status !== 'completed') fail('conflict', 'Only a completed work order has a completed date.');
  var was = dayOf(task.completedAt);
  var date = String(body.date || '').slice(0, 10);
  if (date === was) fail('validation', 'That is already its completed date.');
  var given = completedDate(task, date, body.reason);
  var reason = given ? given.reason : String(body.reason || '').trim();
  // Back to today still needs a reason: it is a change all the same.
  if (!given && reason.length < 5) fail('validation', 'Say why the completed date is changing.');
  var at = given ? given.at : date + 'T12:00:00Z';
  var label = woNumber(task.woNo, task.board) + ' "' + task.title + '"';
  await withTransaction(async function (client) {
    await client.query('UPDATE tasks SET completed_at = $2, completed_on_reason = $3, completed_on_set_by = $4, completed_on_set_at = now() WHERE id = $1',
      [id, at, reason.slice(0, 500), ctx.employee.id]);
    await client.query('INSERT INTO task_comments (task_id, author_id, text) VALUES ($1,$2,$3)',
      [id, ctx.employee.id, 'Completed date changed from ' + was + ' to ' + date + '. Reason: ' + reason.slice(0, 500)]);
    await audit(client, ctx, 'task.completed_on', 'task', id, 'Completed date of ' + label + ' changed from ' + was + ' to ' + date + ': ' + reason.slice(0, 500));
  });
  return get(ctx, id);
}

// The photos sent with "completed", kept in file storage: [{ key, type, at, by }].
async function photosFrom(ctx, given, name) {
  var list = given.filter(Boolean).slice(0, MAX_DONE_PHOTOS);
  var photoFrom = require('./restaurantCashOffice.service').photoFrom;
  var out = [];
  for (var i = 0; i < list.length; i++) {
    var p = await photoFrom(list[i], name + '-' + (i + 1));
    out.push({ key: p.key, type: p.type, at: new Date().toISOString(), by: ctx.employee.id });
  }
  return out;
}

// GET /api/tasks/:id/photos/:n — whoever may see the WO.
async function photoOf(ctx, id, n) {
  var task = await loadTask(id);
  if (!task || !(await taskVisible(ctx, task))) fail('notfound', 'No such photo.');
  var p = (task.row.done_photos || [])[Number(n)];
  if (!p) fail('notfound', 'No such photo.');
  return { key: p.key, name: woNumber(task.woNo, task.board).toLowerCase() + '-done-' + (Number(n) + 1) + (p.type === 'image/png' ? '.png' : p.type === 'image/webp' ? '.webp' : '.jpg') };
}

// kernel.js: handlers['tasks.update']
async function update(ctx, id, p) {
  if (!ctx.can('task.manage')) fail('forbidden', 'Your role does not allow this action (task.manage).');
  var was = await loadTask(id);
  if (!was) fail('notfound', 'Work order not found.');
  if (!(await taskVisible(ctx, was))) fail('forbidden', 'Outside your scope.');

  var f = await fields(p, asInput(was.row));
  var stockItems = await woStock.readItems(p.stockItems);
  var assigneeIds = (p.assigneeIds && p.assigneeIds.length) ? p.assigneeIds : was.assigneeIds;
  for (var a = 0; a < assigneeIds.length; a++) await existing('employees', assigneeIds[a], 'A team member');
  // Those newly put on it only: a WO made before the rule keeps its people.
  await woStaff.check(null, was.board, assigneeIds.filter(function (x) { return was.assigneeIds.indexOf(x) < 0; })
    .concat(f.projectManagerId && f.projectManagerId !== was.projectManagerId ? [f.projectManagerId] : []));

  var changes = [];
  await withTransaction(async function (client) {
    var sets = COLUMNS.map(function (c, i) { return c[1] + ' = $' + (i + 1); });
    var vals = COLUMNS.map(function (c) { return f[c[0]]; });
    // A name kept from the sheet goes once someone is picked in its place.
    if (f.projectManagerId) sets.push("pm_name = ''");
    if (p.teamNames !== undefined) { vals.push(opt(p.teamNames, 'Other team members', 300)); sets.push('team_names = $' + vals.length); }
    vals.push(id);
    await client.query('UPDATE tasks SET ' + sets.join(', ') + ' WHERE id = $' + vals.length, vals);
    await client.query('DELETE FROM task_assignees WHERE task_id = $1', [id]);
    for (var i = 0; i < assigneeIds.length; i++) await client.query('INSERT INTO task_assignees (task_id, employee_id) VALUES ($1,$2)', [id, assigneeIds[i]]);
    await woStock.setItems(client, id, stockItems);
    // Someone newly put on the WO (or made its project manager) hears about it, as on create().
    var newly = assigneeIds.concat(f.projectManagerId ? [f.projectManagerId] : []).filter(function (x, i2, all) {
      return all.indexOf(x) === i2 && was.assigneeIds.indexOf(x) < 0 && x !== was.projectManagerId;
    });
    await tellTeam(client, ctx, newly, f, was.woNo, id, was.board);
    await audit(client, ctx, 'task.update', 'task', id, 'Updated ' + woNumber(was.woNo, was.board) + ' "' + f.title + '".');
    changes = await syncProjects(client, ctx, [was.projectId, f.projectId]);
  });
  return Object.assign(await get(ctx, id), { projectChanges: changes });
}

// kernel.js: handlers['tasks.delete']
async function remove(ctx, id) {
  if (!ctx.can('task.manage')) fail('forbidden', 'Your role does not allow this action (task.manage).');
  var was = await loadTask(id);
  if (!was) fail('notfound', 'Work order not found.');
  if (!(await taskVisible(ctx, was))) fail('forbidden', 'Outside your scope.');
  var changes = await withTransaction(async function (client) {
    await client.query('DELETE FROM tasks WHERE id = $1', [id]);
    await audit(client, ctx, 'task.delete', 'task', id, 'Deleted ' + woNumber(was.woNo, was.board) + ' "' + was.title + '".');
    return syncProjects(client, ctx, [was.projectId]);
  });
  return { deleted: true, projectChanges: changes };
}

// kernel.js: handlers['tasks.addComment']
async function addComment(ctx, id, body) {
  var task = await loadTask(id);
  if (!task) fail('notfound', 'Work order not found.');
  if (!(await taskVisible(ctx, task))) fail('forbidden', 'Outside your scope.');
  body = V.text(body, 'Comment', 1000);
  var label = woNumber(task.woNo, task.board) + ' "' + task.title + '"';

  await withTransaction(async function (client) {
    await client.query('INSERT INTO task_comments (task_id, author_id, text) VALUES ($1,$2,$3)', [id, ctx.employee.id, body]);
    var told = task.assigneeIds.concat([task.projectManagerId, task.createdBy]).filter(function (x, i, all) { return x && x !== ctx.employee.id && all.indexOf(x) === i; });
    for (var i = 0; i < told.length; i++) await notify(client, told[i], 'New comment on ' + label, body.slice(0, 140), woLink(task.board, id));
    await audit(client, ctx, 'task.comment', 'task', id, 'Commented on ' + label + '.');
  });
  return get(ctx, id);
}

// Several WOs into one project at once (projectId), or out of their
// project (projectId null) — for work orders brought in from the sheet,
// which has no project column. Every WO must be one this person can see.
async function setProject(ctx, ids, projectId) {
  if (!ctx.can('task.manage')) fail('forbidden', 'Your role does not allow this action (task.manage).');
  ids = Array.isArray(ids) ? Array.from(new Set(ids.filter(Boolean).map(String))) : [];
  if (!ids.length) fail('invalid', 'Pick the work orders first.');
  if (ids.length > 2000) fail('invalid', 'Pick at most 2000 work orders at a time.');
  if (ids.some(function (id) { return !/^[0-9a-f-]{36}$/i.test(id); })) fail('invalid', 'A work order picked was not found.');
  var project = null;
  if (projectId) {
    if (!/^[0-9a-f-]{36}$/i.test(String(projectId))) fail('invalid', 'That project was not found.');
    project = (await pool.query('SELECT p.*, (SELECT array_agg(employee_id) FROM project_members pm WHERE pm.project_id = p.id) AS member_ids FROM projects p WHERE p.id = $1', [projectId])).rows[0];
    if (!project) fail('invalid', 'That project was not found.');
    if (!require('./projects.service').projectVisible(ctx, project)) fail('forbidden', 'That project is outside your scope.');
  }
  var rows = (await pool.query(
    "SELECT t.id, t.project_id, t.created_by, t.project_manager_id, (SELECT array_agg(employee_id) FROM task_assignees ta WHERE ta.task_id = t.id) AS assignee_ids FROM tasks t WHERE t.id = ANY($1) AND t.board <> 'property'",
    [ids])).rows;
  if (rows.length !== ids.length) fail('invalid', 'A work order picked was not found.');
  var cache = {};
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    if (!(await taskVisible(ctx, { id: r.id, projectId: r.project_id, createdBy: r.created_by, assigneeIds: r.assignee_ids || [], projectManagerId: r.project_manager_id }, cache))) {
      fail('forbidden', 'A work order picked is outside your scope.');
    }
  }
  var changes = [];
  var n = await withTransaction(async function (client) {
    var res = await client.query('UPDATE tasks SET project_id = $1 WHERE id = ANY($2) AND project_id IS DISTINCT FROM $1', [project ? project.id : null, ids]);
    // The projects they left, and the one they joined.
    if (res.rowCount) changes = await syncProjects(client, ctx, rows.map(function (r) { return r.project_id; }).concat(project ? [project.id] : []));
    if (res.rowCount) await audit(client, ctx, 'task.project', 'task', project ? project.id : 'none',
      project ? 'Added ' + res.rowCount + ' work orders to ' + project.code + ' — ' + project.name + '.' : 'Took ' + res.rowCount + ' work orders out of their project.');
    return res.rowCount;
  });
  return { updated: n, project: project ? { id: project.id, code: project.code, name: project.name } : null, projectChanges: changes };
}

// Several WOs to another project manager at once: { ids, projectManagerId,
// sheetName }. sheetName (optional) is how the workshop's sheet writes the
// new manager's name; it is remembered, so the next import of the sheet
// matches that name to them (crm_name_aliases, as the import's own
// "who is this" does). For an import that matched a name to the wrong
// person.
async function setManager(ctx, ids, projectManagerId, sheetName) {
  if (!ctx.can('task.manage')) fail('forbidden', 'Your role does not allow this action (task.manage).');
  ids = Array.isArray(ids) ? Array.from(new Set(ids.filter(Boolean).map(String))) : [];
  if (!ids.length) fail('invalid', 'Pick the work orders first.');
  if (ids.length > 2000) fail('invalid', 'Pick at most 2000 work orders at a time.');
  if (ids.some(function (id) { return !/^[0-9a-f-]{36}$/i.test(id); })) fail('invalid', 'A work order picked was not found.');
  if (!/^[0-9a-f-]{36}$/i.test(String(projectManagerId || ''))) fail('invalid', 'Choose the project manager.');
  var pm = (await pool.query("SELECT id, first_name, last_name, status FROM employees WHERE id = $1", [projectManagerId])).rows[0];
  if (!pm || pm.status === 'terminated') fail('invalid', 'That project manager was not found.');
  var pmName = (pm.first_name + ' ' + pm.last_name).trim();
  var key = sheetName === undefined || sheetName === null ? '' : String(sheetName).trim().toLowerCase().replace(/\s+/g, ' ');
  if (key.length > 80) fail('invalid', 'The name on the sheet must be under 80 characters.');
  var rows = (await pool.query(
    "SELECT t.id, t.wo_no, t.board, t.project_id, t.created_by, t.project_manager_id, t.pm_name, (SELECT array_agg(employee_id) FROM task_assignees ta WHERE ta.task_id = t.id) AS assignee_ids FROM tasks t WHERE t.id = ANY($1) AND t.board <> 'property'",
    [ids])).rows;
  if (rows.length !== ids.length) fail('invalid', 'A work order picked was not found.');
  var cache = {};
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    if (!(await taskVisible(ctx, { id: r.id, projectId: r.project_id, createdBy: r.created_by, assigneeIds: r.assignee_ids || [], projectManagerId: r.project_manager_id }, cache))) {
      fail('forbidden', 'A work order picked is outside your scope.');
    }
  }
  var boards = Array.from(new Set(rows.map(function (r) { return r.board; })));
  for (var bi = 0; bi < boards.length; bi++) await woStaff.check(null, boards[bi], [pm.id]);
  var was = await peopleById(rows.map(function (r) { return r.project_manager_id; }));
  var moving = rows.filter(function (r) { return r.project_manager_id !== pm.id || r.pm_name; });
  await withTransaction(async function (client) {
    if (moving.length) {
      await client.query("UPDATE tasks SET project_manager_id = $1, pm_name = '' WHERE id = ANY($2)", [pm.id, moving.map(function (r) { return r.id; })]);
      for (var j = 0; j < moving.length; j++) {
        var m = moving[j];
        var before = m.project_manager_id ? person(was, m.project_manager_id).name : (m.pm_name || 'nobody');
        await audit(client, ctx, 'task.update', 'task', m.id, 'Project manager of ' + woNumber(m.wo_no, m.board) + ' changed from ' + before + ' to ' + pmName + '.');
      }
      if (pm.id !== ctx.employee.id) {
        await notify(client, pm.id, moving.length === 1 ? 'You manage ' + woNumber(moving[0].wo_no, moving[0].board) : 'You manage ' + moving.length + ' more work orders',
          moving.length === 1 ? 'You are now its project manager.' : 'You are now their project manager.', woLink(moving[0].board, moving.length === 1 ? moving[0].id : null));
      }
    }
    if (key) {
      await client.query('INSERT INTO crm_name_aliases (name_key, employee_id, created_by) VALUES ($1, $2, $3) ON CONFLICT (name_key) DO UPDATE SET employee_id = EXCLUDED.employee_id', [key, pm.id, ctx.employee.id]);
      await audit(client, ctx, 'task.import', 'employee', pm.id, 'On the work-order sheet, "' + String(sheetName).trim() + '" now means ' + pmName + '.');
    }
  });
  return { updated: moving.length, unchanged: rows.length - moving.length, projectManager: { id: pm.id, name: pmName }, remembered: key ? String(sheetName).trim().replace(/\s+/g, ' ') : null };
}

// What the WO form offers to pick from: our companies, customers and staff.
async function options(ctx) {
  if (!ctx.can('task.manage')) fail('forbidden', 'Your role does not allow this action (task.manage).');
  var companies = (await pool.query("SELECT id, code, name FROM companies WHERE status = 'active' ORDER BY (code = 'BPL') DESC, name")).rows;
  var customers = (await pool.query("SELECT id, name FROM customers WHERE status = 'active' ORDER BY lower(name) LIMIT 5000")).rows;
  // The daily stock sheet's items, for "Is this for items on the stock sheet?".
  return { companies: companies, customers: customers, stockProducts: await woStock.products(), stockTextIds: await woStock.textIds() };
}

module.exports = {
  list: list, get: get, create: create, setStatus: setStatus, update: update, remove: remove, addComment: addComment, setManager: setManager,
  options: options, setProject: setProject, taskVisible: taskVisible, woNumber: woNumber, woLink: woLink, BOARDS: BOARDS, STATUSES: STATUSES, MK_STATUSES: MK_STATUSES, photoOf: photoOf,
  setCompletedOn: setCompletedOn
};
