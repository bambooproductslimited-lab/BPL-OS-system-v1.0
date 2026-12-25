var { pool } = require('../db/pool');
var { fail } = require('../utils/errors');
var { V } = require('../utils/validate');

var dashboardService = require('../services/dashboard.service');
var reportsService = require('../services/reports.service');
var employeesService = require('../services/employees.service');
var attendanceService = require('../services/attendance.service');
var productsService = require('../services/products.service');
var customersService = require('../services/customers.service');
var invoicesService = require('../services/invoices.service');
var quotationsService = require('../services/quotations.service');
var suppliersService = require('../services/suppliers.service');
var tasksService = require('../services/tasks.service');
var propertyJobs = require('../services/maintenanceWorkOrders.service');
var leaveService = require('../services/leave.service');
var approvalsService = require('../services/approvals.service');
var procurementService = require('../services/procurement.service');
var expensesService = require('../services/expenses.service');
var expenseSheetsService = require('../services/expenseSheets.service');
var employeeCodes = require('../services/employeeCodes.service');
var woRoutines = require('../services/woRoutines.service');

// What Claude can look up and do in Bamboo OS, shared by the AI Assistant
// screen (services/ai.service.js) and the connector that lets claude.ai and
// the Claude apps reach the OS (mcp/server.js).
//
// Every tool runs through the same service functions the screens call, with
// the signed-in person's own ctx — so Claude sees exactly what that person
// could see, and can do only what they could do. There is no separate
// "AI permission" to keep in step: if a role can't open Invoices, Claude
// can't read invoices on that person's behalf either. toolsFor() also hides
// the tools a person has no permission for, so Claude doesn't offer them.
//
// Two kinds of tool:
//
//   read    — look something up and return it. Nothing changes.
//   action  — change something (create a task, request leave…). prepare()
//             checks the request and describes it; execute() does it. On
//             the Assistant screen execute() runs only when the person
//             presses Confirm (see ai/actions.js). Through the connector,
//             Claude's own apps ask the person to approve each such call
//             before it is made, and it runs at once.
//
// Results are JSON, trimmed to the fields that answer questions — ids and
// internal columns are left out unless a follow-up needs them — and lists
// are capped, saying so, so one broad question can't flood the context.

var LIST_LIMIT = 50;

function capped(items, map, limit) {
  var n = limit || LIST_LIMIT;
  var shown = items.slice(0, n).map(map);
  return { total: items.length, shown: shown.length, note: items.length > n ? 'Showing the first ' + n + ' of ' + items.length + ' — narrow the search to see others.' : undefined, items: shown };
}

function matches(query) {
  var words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  return function () {
    var hay = Array.prototype.slice.call(arguments).map(function (v) { return String(v == null ? '' : v); }).join(' ').toLowerCase();
    return words.every(function (w) { return hay.indexOf(w) >= 0; });
  };
}

function money(list) {
  return (list || []).map(function (m) { return m.currency + ' ' + Number(m.amount).toFixed(2); }).join(' + ') || '0';
}

function todayISO() { return new Date().toISOString().slice(0, 10); }

// DATE columns arrive as 'YYYY-MM-DD' strings (db/pool.js), timestamps as
// Date objects — both become a plain day.
function day(v) {
  if (!v) return null;
  return v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
}

// Resolves a person named in a request ("give it to Kofi") to one visible
// employee — refusing when the name matches nobody or several people, so an
// action is never pointed at the wrong person.
async function resolveEmployee(ctx, name) {
  var list = await employeesService.list(ctx, {});
  var m = matches(name);
  var hits = list.filter(function (e) { return m(e.firstName, e.lastName, e.code, e.email); });
  if (!hits.length) fail('invalid', 'No employee matches "' + name + '".');
  if (hits.length > 1) {
    fail('invalid', '"' + name + '" matches ' + hits.length + ' people: ' +
      hits.slice(0, 6).map(function (e) { return e.firstName + ' ' + e.lastName + ' (' + e.code + ')'; }).join(', ') + '. Say which one.');
  }
  return hits[0];
}

async function resolveProduct(ctx, skuOrName) {
  var list = await productsService.list(ctx);
  var key = String(skuOrName || '').trim().toLowerCase();
  var exact = list.filter(function (p) { return p.sku.toLowerCase() === key || p.name.toLowerCase() === key; });
  if (exact.length === 1) return exact[0];
  var m = matches(skuOrName);
  var hits = list.filter(function (p) { return m(p.sku, p.name); });
  if (!hits.length) fail('invalid', 'No product matches "' + skuOrName + '".');
  if (hits.length > 1) {
    fail('invalid', '"' + skuOrName + '" matches ' + hits.length + ' products: ' +
      hits.slice(0, 8).map(function (p) { return p.name + ' (' + p.sku + ')'; }).join(', ') + '. Give the SKU.');
  }
  return hits[0];
}

// The kinds of work order create_task issues, as the "+ New WO" button offers
// them: BPL's and Marketing's are boards of tasks.service.js, property
// management's jobs are kept by maintenanceWorkOrders.service.js.
var WO_TYPE_NAMES = { bpl: 'BPL', property_management: 'Property Management', marketing: 'Marketing' };

// Every status a WO of any type can have, for list_tasks.
var WO_STATUSES = Array.from(new Set(tasksService.MK_STATUSES.concat(tasksService.STATUSES, propertyJobs.STATUSES)));

// A work order as list_tasks gives it: a BPL or Marketing WO, or a property job.
function woRow(type, x) {
  return {
    type: type, number: x.number, title: x.title, description: String(x.description || '').slice(0, 300) || undefined,
    for: x.requestedFor || undefined, quantity: x.quantity || undefined, project: x.projectName !== '—' ? x.projectName : undefined,
    projectManager: x.pmName || undefined, priority: x.priority, status: x.status, issued: day(x.issuedOn), due: day(x.dueDate), overdue: x.overdue || undefined,
    completed: day(x.completedAt) || undefined, daysToClose: x.daysToClose === null ? undefined : x.daysToClose, team: x.assigneeNames.length ? x.assigneeNames : undefined
  };
}
function jobRow(o) {
  return {
    type: 'property_management', number: o.ref, title: o.description.slice(0, 300), location: o.location || undefined, for: o.companyName || undefined,
    category: o.categories.join(', '), askedBy: o.requestedBy.name || undefined, priority: o.priority, status: o.status,
    issued: o.requestedOn, due: o.scheduledOn || null, overdue: o.overdue || undefined, completed: o.completedOn || undefined,
    team: o.assignedTo ? [o.assignedTo.name] : undefined
  };
}

var TOOLS = [
  // ---- read -------------------------------------------------------------
  {
    name: 'get_company_overview',
    kind: 'read',
    description: "Today's snapshot of the company as this person is allowed to see it: headcount, who is present, late or on leave, attendance by department, pending leave and approvals, low-stock count, open procurement, assets due service, outstanding invoices and expense claims, and — for people with report access — revenue this month and year. Start here for broad \"how are we doing\" questions.",
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    run: async function (ctx) {
      var d = await dashboardService.load(ctx);
      var out = {
        today: todayISO(), headcount: d.headcount, presentToday: d.presentToday, lateToday: d.lateToday,
        notClockedIn: d.notClockedIn, onLeaveToday: d.onLeaveToday, pendingLeaveRequests: d.pendingLeave,
        approvalQueue: d.approvalQueue, departments: d.departments, lowStockProducts: d.lowStockCount,
        pendingPurchaseRequests: d.pendingProcurement, assetsDueServiceWithin7Days: d.assetsDueService,
        outstandingInvoices: d.outstandingInvoices, pendingExpenseClaims: d.pendingExpenses
      };
      if (ctx.can('report.read')) {
        var c = await reportsService.commercialDashboard(ctx, null, { allCompanies: true });
        out.revenueThisMonth = money(c.revenueThisMonthByCurrency);
        out.revenueThisYear = money(c.revenueThisYearByCurrency);
        out.outstandingBalance = money(c.outstandingByCurrency);
        out.overdueInvoices = { count: c.overdueCount, amount: money(c.overdueAmountByCurrency) };
        out.quotations = { total: c.totalQuotations, awaitingResponse: c.awaitingResponse, conversionRatePercent: c.conversionRate };
      }
      return out;
    }
  },
  {
    name: 'search_employees',
    kind: 'read',
    perm: 'employee.read',
    description: 'Find employees by name, employee code, job title or department (all words must match). Leave query empty to list everyone this person can see. Returns code, name, title, department, contact details, employment type and shift.',
    input_schema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Words to match, e.g. "Kofi", "BPL-012", "security", "store clerk". Empty for everyone.' } },
      additionalProperties: false
    },
    run: async function (ctx, input) {
      var list = await employeesService.list(ctx, {});
      var depts = (await pool.query('SELECT id, name FROM departments')).rows;
      var deptName = {};
      depts.forEach(function (d) { deptName[d.id] = d.name; });
      var m = matches(input.query);
      var hits = list.filter(function (e) { return m(e.firstName, e.lastName, e.code, e.positionTitle, deptName[e.departmentId], e.email); });
      return capped(hits, function (e) {
        return {
          code: e.code, name: e.firstName + ' ' + e.lastName, title: e.positionTitle, department: deptName[e.departmentId] || '',
          email: e.email, phone: e.phone, employmentType: e.employmentType, status: e.status, shift: e.shift, location: e.location
        };
      });
    }
  },
  {
    name: 'get_attendance',
    kind: 'read',
    description: "Attendance for one day: each employee this person can see, with status (present, late, absent, leave, off), clock-in and clock-out times, and whether the clock-out was automatic (the kiosk clocks a forgotten shift out after 15 hours). Defaults to today.",
    input_schema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'YYYY-MM-DD. Omit for today.' },
        status: { type: 'string', enum: ['present', 'late', 'absent', 'leave', 'off', 'holiday'], description: 'Only people with this status.' }
      },
      additionalProperties: false
    },
    run: async function (ctx, input) {
      var date = input.date ? V.date(input.date, 'Date') : todayISO();
      var res = await attendanceService.list(ctx, { date: date });
      var rows = res.rows.filter(function (r) { return !input.status || r.status === input.status; });
      var counts = {};
      res.rows.forEach(function (r) { counts[r.status] = (counts[r.status] || 0) + 1; });
      return Object.assign({ date: date, countsByStatus: counts }, capped(rows, function (r) {
        return {
          name: r.name, code: r.code, department: r.department, status: r.status,
          clockIn: r.clockIn ? String(r.clockIn).slice(0, 5) : null, clockOut: r.clockOut ? String(r.clockOut).slice(0, 5) : null,
          autoClockedOut: r.autoClockedOut || undefined, note: r.note || undefined,
          // Staff on two shifts a day: the second one, when worked.
          secondShift: r.secondShift ? {
            status: r.secondShift.status,
            clockIn: r.secondShift.clockIn ? String(r.secondShift.clockIn).slice(0, 5) : null,
            clockOut: r.secondShift.clockOut ? String(r.secondShift.clockOut).slice(0, 5) : null
          } : undefined
        };
      }, 100));
    }
  },
  {
    name: 'search_products',
    kind: 'read',
    perm: 'inventory.read',
    description: 'Finished goods and store items in Products & inventory: SKU, name, category, unit, stock on hand, reorder level, cost and selling price. Filter by words in the name/SKU/category, or ask for low-stock items only.',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Words to match, e.g. "slats", "PVC elbow", "Plumbing". Empty for all.' },
        low_stock_only: { type: 'boolean', description: 'Only items at or below their reorder level.' }
      },
      additionalProperties: false
    },
    run: async function (ctx, input) {
      var list = await productsService.list(ctx);
      var m = matches(input.query);
      var hits = list.filter(function (p) { return m(p.sku, p.name, p.category) && (!input.low_stock_only || p.lowStock); });
      return capped(hits, function (p) {
        return { sku: p.sku, name: p.name, category: p.category, unit: p.unit, stock: p.currentStock, reorderLevel: p.reorderLevel, lowStock: p.lowStock, costPrice: p.costPrice, sellingPrice: p.sellingPrice };
      });
    }
  },
  {
    name: 'search_customers',
    kind: 'read',
    perm: 'customer.read',
    description: 'Customers (clients) with contact details, category (lead, prospect, active, vip, inactive), account manager, and what has been quoted, invoiced, paid and is outstanding for each.',
    input_schema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Words to match in the name, contact, email or phone. Empty for all.' } },
      additionalProperties: false
    },
    run: async function (ctx, input) {
      var list = await customersService.list(ctx);
      var m = matches(input.query);
      return capped(list.filter(function (c) { return m(c.name, c.contactPerson, c.email, c.phone); }), function (c) {
        return {
          name: c.name, contactPerson: c.contactPerson, phone: c.phone, email: c.email, category: c.category, accountManager: c.managerName,
          quoted: money(c.quotedTotals),
          invoiced: money((c.invoicedTotals || []).map(function (t) { return { currency: t.currency, amount: t.invoiced }; })),
          outstanding: money((c.invoicedTotals || []).map(function (t) { return { currency: t.currency, amount: t.outstanding }; }))
        };
      });
    }
  },
  {
    name: 'list_invoices',
    kind: 'read',
    perm: 'invoice.read',
    description: 'Invoices with customer, amounts, balance due, status and due date. Filter by status or customer name.',
    input_schema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['unpaid', 'partially_paid', 'paid', 'void', 'overdue', 'open'], description: '"open" means anything not fully paid or void; "overdue" means open and past its due date.' },
        customer: { type: 'string', description: 'Words to match in the customer name.' }
      },
      additionalProperties: false
    },
    run: async function (ctx, input) {
      var list = await invoicesService.list(ctx);
      var m = matches(input.customer);
      var hits = list.filter(function (i) {
        if (!m(i.customerName)) return false;
        var open = i.status === 'unpaid' || i.status === 'partially_paid';
        if (input.status === 'open') return open;
        if (input.status === 'overdue') return open && i.overdue;
        return !input.status || i.status === input.status;
      });
      return capped(hits, function (i) {
        return {
          invoiceNo: i.invoiceNo, customer: i.customerName, currency: i.currency, total: i.grandTotal, paid: i.amountPaid,
          balanceDue: i.balanceDue, status: i.status, overdue: i.overdue || undefined, issued: day(i.issuedAt), due: day(i.dueDate)
        };
      });
    }
  },
  {
    name: 'list_quotations',
    kind: 'read',
    perm: 'quotation.read',
    description: 'Quotations with customer, title, total, status (draft, sent, viewed, accepted, rejected, expired) and validity.',
    input_schema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['draft', 'sent', 'viewed', 'accepted', 'rejected', 'expired', 'cancelled'] },
        customer: { type: 'string', description: 'Words to match in the customer name.' }
      },
      additionalProperties: false
    },
    run: async function (ctx, input) {
      var list = await quotationsService.list(ctx);
      var m = matches(input.customer);
      return capped(list.filter(function (q) { return m(q.customerName) && (!input.status || q.status === input.status); }), function (q) {
        return { quoteNo: q.quoteNo, customer: q.customerName, title: q.title, currency: q.currency, total: q.grandTotal, status: q.status, created: day(q.createdAt), validUntil: q.validUntil };
      });
    }
  },
  {
    name: 'search_suppliers',
    kind: 'read',
    perm: 'supplier.read',
    description: 'Suppliers and bamboo farmers: name, phone, town, district, region, materials supplied, quoted price, quality assessment, sourcing status, expected quantity and IOU balance.',
    input_schema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Words to match in the name, phone, town, district, region or materials. Empty for all.' } },
      additionalProperties: false
    },
    run: async function (ctx, input) {
      var list = await suppliersService.list(ctx);
      var m = matches(input.query);
      return capped(list.filter(function (s) { return m(s.name, s.phone, s.town, s.district, s.region, s.materialsSupplied); }), function (s) {
        return {
          name: s.name, phone: s.phone, town: s.town, district: s.district, region: s.region, materials: s.materialsSupplied,
          quotedPrice: s.quotedPrice === null ? undefined : s.quotedPrice + ' per ' + s.priceUnit, assessment: s.assessment || undefined,
          sourcingStatus: s.sourcingStatus || undefined, expectedQty: s.expectedQty === null ? undefined : s.expectedQty,
          iou: s.iouAmount ? s.iouAmount : undefined, status: s.status
        };
      });
    }
  },
  {
    name: 'list_tasks',
    kind: 'read',
    perm: 'task.read',
    description: 'Work orders (WOs) of every type together, or of one: "bpl" (the factory and workshop, WO- numbers), "property_management" (repairs, maintenance and IT, PWO- numbers) and "marketing" (MWO- numbers). Each with its type, number, description, who or where it is for, project manager, team, status, date issued and due date; open ones first, by due date. "mine" (the default) is WOs this person is on the team of or manages, and property jobs they asked for or were given; "all" is every WO they can see. To find one, or check whether it exists already, use scope "all" with query.',
    input_schema: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['all'].concat(Object.keys(WO_TYPE_NAMES)), description: 'Defaults to all.' },
        scope: { type: 'string', enum: ['mine', 'all'] },
        query: { type: 'string', description: 'Words to match in the number, the description, who or where it is for, and the team, e.g. "MWO-0012", "flyer", "Kofi".' },
        status: { type: 'string', enum: WO_STATUSES, description: 'bpl and marketing: discussing, not_started, in_progress, awaiting_material, waiting, under_review, scheduled (marketing), completed, cancelled. property_management: new, scheduled, in_progress, on_hold, completed, cancelled.' },
        overdue_only: { type: 'boolean' }
      },
      additionalProperties: false
    },
    run: async function (ctx, input) {
      var type = V.oneOf(input.type || 'all', ['all'].concat(Object.keys(WO_TYPE_NAMES)), 'Type');
      var scope = input.scope || 'mine';
      var m = matches(input.query);
      var parts = await Promise.all(Object.keys(WO_TYPE_NAMES).filter(function (k) { return type === 'all' || type === k; }).map(async function (k) {
        if (k !== 'property_management') return (await tasksService.list(ctx, { scope: scope, board: k })).map(function (x) { return woRow(k, x); });
        return (await propertyJobs.list(ctx, {})).orders.filter(function (o) { return scope === 'all' || o.mine.given || o.mine.asked; }).map(jobRow);
      }));
      var hits = [].concat.apply([], parts).filter(function (x) {
        if (input.status && x.status !== input.status) return false;
        if (input.overdue_only && !x.overdue) return false;
        return m(x.number, x.title, x.description, x.for, x.location, x.project, (x.team || []).join(' '));
      });
      // Open ones first, the soonest due first; then the finished, newest first.
      function isOpen(x) { return x.status !== 'completed' && x.status !== 'cancelled'; }
      hits.sort(function (a, b) {
        if (isOpen(a) !== isOpen(b)) return isOpen(a) ? -1 : 1;
        return isOpen(a) ? (a.due || a.issued || '').localeCompare(b.due || b.issued || '') : (b.completed || b.issued || '').localeCompare(a.completed || a.issued || '');
      });
      return capped(hits, function (x) { return x; });
    }
  },
  {
    name: 'list_leave_requests',
    kind: 'read',
    description: "Leave requests this person can see — their own, or their team's for managers — with type, dates, days and status. Also returns the leave types that exist.",
    input_schema: {
      type: 'object',
      properties: { status: { type: 'string', enum: ['pending', 'approved', 'rejected', 'cancelled'] } },
      additionalProperties: false
    },
    run: async function (ctx, input) {
      var list = await leaveService.list(ctx, {});
      var types = await leaveService.listTypes();
      var myPool = await require('../services/leavePool.service').poolFor(ctx.employee.id, new Date().getFullYear());
      return Object.assign({
        leaveTypes: types.map(function (x) { return x.name + (x.in_pool && myPool && myPool.inEffect ? ' (from the yearly total)' : ' (' + x.days_per_year + ' days/year' + (x.paid ? '' : ', unpaid') + ')'); }),
        myYearlyLeave: myPool && myPool.inEffect ? { year: myPool.year, total: myPool.total, companyHolidays: myPool.holidays, available: myPool.available, used: myPool.used, pending: myPool.pending, left: myPool.left, owed: myPool.owedOutstanding } : undefined
      },
        capped(list.filter(function (l) { return !input.status || l.status === input.status; }), function (l) {
          return { employee: l.employeeName, type: l.typeName, from: l.startDate, to: l.endDate, days: l.days, status: l.status, reason: l.reason || undefined };
        }));
    }
  },
  {
    name: 'get_approval_queue',
    kind: 'read',
    perm: 'approval.act',
    description: 'Items waiting for this person to approve or reject: leave requests, purchase requests, float top-ups on expense sheets and (older) expense claims.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    run: async function (ctx) {
      var list = await approvalsService.queue(ctx, {});
      return capped(list, function (a) {
        return { type: a.subjectType, requester: a.requesterName, role: a.requesterRole, department: a.department, detail: a.detail, reason: a.reason, since: day(a.createdAt) };
      });
    }
  },
  {
    name: 'list_purchase_requests',
    kind: 'read',
    description: 'Purchase (procurement) requests this person can see: item, quantity, estimated price, priority, status and who asked.',
    input_schema: {
      type: 'object',
      properties: { status: { type: 'string', enum: ['pending', 'approved', 'rejected', 'cancelled'] } },
      additionalProperties: false
    },
    run: async function (ctx, input) {
      var list = await procurementService.list(ctx);
      return capped(list.filter(function (r) { return !input.status || r.status === input.status; }), function (r) {
        return { item: r.item, quantity: r.quantity, estimatedPrice: r.estimatedPrice, priority: r.priority, status: r.status, requester: r.requesterName, department: r.departmentName, requiredBy: r.requiredDate };
      });
    }
  },
  {
    name: 'list_expense_claims',
    kind: 'read',
    description: "Older expense claims this person can see (their own, or everyone's for finance roles): category, amount, status and who claimed. Spending is now kept on expense sheets (list_expense_sheets).",
    input_schema: {
      type: 'object',
      properties: { status: { type: 'string', enum: ['pending', 'approved', 'rejected', 'paid'] } },
      additionalProperties: false
    },
    run: async function (ctx, input) {
      var list = await expensesService.list(ctx);
      return capped(list.filter(function (x) { return !input.status || x.status === input.status; }), function (x) {
        return { category: x.category, amount: x.amount, currency: x.currency || 'GHS', status: x.status, requester: x.requesterName, date: x.date || day(x.createdAt), description: x.description || undefined };
      });
    }
  },

  {
    name: 'list_expense_sheets',
    kind: 'read',
    description: "Officers' expense sheets this person can see (their own, the ones they check, or every sheet for finance): cash in hand (below zero, the company owes the officer), usual float, spent this month and this year, when last checked, lines waiting for a check and top-ups waiting.",
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    run: async function (ctx) {
      var list = await expenseSheetsService.list(ctx);
      return capped(list, function (x) {
        return { officer: x.employee.name, department: x.employee.department || undefined, cashInHand: x.balance, currency: 'GHS', usualFloat: x.floatLimit, spentThisMonth: x.spentThisMonth, spentThisYear: x.spentThisYear, checkedUntil: x.checkedUntil, linesWaitingForCheck: x.uncheckedLines, topupsWaiting: x.pendingTopups, status: x.status };
      });
    }
  },

  // ---- actions ----------------------------------------------------------
  {
    name: 'create_task',
    kind: 'action',
    perm: 'task.manage',
    description: 'Issue a work order (WO) of one of three types and assign it: "bpl" (the factory and workshop, WO- numbers), "property_management" (repairs, maintenance and IT around the company\'s places, PWO- numbers) or "marketing" (design, posts, campaigns and customer follow-up, MWO- numbers). If it is not clear which type the person means, ask.',
    input_schema: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: Object.keys(WO_TYPE_NAMES), description: 'The type of work order. Defaults to bpl.' },
        title: { type: 'string', description: 'What the work order is for, in a few words (up to 100 characters).' },
        description: { type: 'string' },
        due_date: { type: 'string', description: 'YYYY-MM-DD. Defaults to today; for property_management it is the day the job is planned, and without one the job waits to be planned.' },
        priority: { type: 'string', enum: ['low', 'medium', 'high'] },
        assignees: { type: 'array', items: { type: 'string' }, description: 'Names or employee codes of the people to assign. Defaults to the person asking; a property_management job goes to one person at most, and without one is left unassigned.' },
        location: { type: 'string', description: 'property_management only: where the job is (up to 80 characters).' },
        category: { type: 'string', enum: propertyJobs.CATEGORIES, description: 'property_management only: the kind of work. Defaults to other.' }
      },
      required: ['title'],
      additionalProperties: false
    },
    prepare: async function (ctx, input) {
      var type = V.oneOf(input.type || 'bpl', Object.keys(WO_TYPE_NAMES), 'Type');
      var property = type === 'property_management';
      var title = V.text(input.title, 'Title', 100);
      var due = input.due_date ? V.date(input.due_date, 'Due date') : property ? null : todayISO();
      var priority = V.oneOf(input.priority || 'medium', ['low', 'medium', 'high'], 'Priority');
      var people = [];
      for (var i = 0; i < (input.assignees || []).length; i++) people.push(await resolveEmployee(ctx, input.assignees[i]));
      var names = people.map(function (e) { return e.firstName + ' ' + e.lastName; }).join(', ');
      var description = String(input.description || '').slice(0, 2000);
      if (property) {
        if (people.length > 1) fail('invalid', 'A Property Management work order goes to one person. Say which one, or issue one for each.');
        var location = input.location ? V.text(input.location, 'Location', 80) : '';
        var category = V.oneOf(input.category || 'other', propertyJobs.CATEGORIES, 'Category');
        // A job has one text, up to 2000 characters: the title is its first line.
        var what = (title + (description ? '\n' + description : '')).slice(0, 2000);
        return {
          summary: 'Issue Property Management work order "' + title + '"' + (location ? ' at ' + location : '') + ' for ' + (names || 'no one yet') + ', ' +
            (due ? 'planned for ' + due : 'not planned yet') + ' (' + category + ', ' + priority + ' priority).',
          payload: { type: type, title: title, description: what, location: location, category: category, scheduledOn: due, priority: priority, assignedToId: people.length ? people[0].id : null }
        };
      }
      if (input.location || input.category) fail('invalid', 'Location and category are only for Property Management work orders. Put them in the description.');
      return {
        summary: 'Issue ' + WO_TYPE_NAMES[type] + ' work order "' + title + '" for ' + (names || 'you') + ', due ' + due + ' (' + priority + ' priority).',
        payload: { type: type, board: type, title: title, description: description, dueDate: due, priority: priority, assigneeIds: people.map(function (e) { return e.id; }) }
      };
    },
    execute: async function (ctx, p) {
      if (p.type === 'property_management') {
        var job = await propertyJobs.create(ctx, p);
        return { message: 'Work order ' + job.ref + ' issued: ' + p.title + '.' };
      }
      var t = await tasksService.create(ctx, p);
      return { message: 'Work order ' + t.number + ' issued: ' + (t.title || p.title) + '.' };
    }
  },
  {
    name: 'request_leave',
    kind: 'action',
    perm: 'leave.request',
    description: 'Submit a leave request for the person asking. Weekends and public holidays are not counted.',
    input_schema: {
      type: 'object',
      properties: {
        leave_type: { type: 'string', description: 'Name of the leave type, e.g. "Annual". list_leave_requests returns the types that exist.' },
        start_date: { type: 'string', description: 'YYYY-MM-DD' },
        end_date: { type: 'string', description: 'YYYY-MM-DD' },
        reason: { type: 'string' }
      },
      required: ['leave_type', 'start_date', 'end_date'],
      additionalProperties: false
    },
    prepare: async function (ctx, input) {
      var start = V.date(input.start_date, 'Start date');
      var end = V.date(input.end_date, 'End date');
      if (end < start) fail('invalid', 'The end date is before the start date.');
      var types = await leaveService.listTypes();
      var m = matches(input.leave_type);
      var hits = types.filter(function (t) { return m(t.name); });
      if (hits.length !== 1) {
        fail('invalid', (hits.length ? 'Several leave types match' : 'No leave type matches') + ' "' + input.leave_type + '". Types: ' + types.map(function (t) { return t.name; }).join(', ') + '.');
      }
      // The yearly total: say what would be left, or owed, before asking.
      var pv = await require('../services/leavePool.service').previewRequest(ctx, { leaveTypeId: hits[0].id, startDate: start, endDate: end });
      var poolNote = pv.inPool ? (pv.wouldOwe
        ? ' That is more than the leave left (' + Math.max(0, pv.pool.available - pv.pool.used - pv.pool.pending) + ' day(s)): you would owe the company ' + pv.wouldOwe + ' day(s).'
        : ' Leave left after it: ' + (pv.pool.available - pv.pool.used - pv.pool.pending - pv.days) + ' day(s).') : '';
      return {
        summary: 'Request ' + hits[0].name + ' from ' + start + ' to ' + end + ' (' + pv.days + ' working day(s))' + (input.reason ? ' — "' + String(input.reason).slice(0, 120) + '"' : '') + '.' + poolNote,
        payload: { leaveTypeId: hits[0].id, startDate: start, endDate: end, reason: String(input.reason || '').slice(0, 500) }
      };
    },
    execute: async function (ctx, p) {
      var r = await leaveService.requestLeave(ctx, p);
      return { message: 'Leave request submitted for approval (' + r.days + ' working day(s))' + (r.wouldOwe ? '; if approved, ' + r.wouldOwe + ' day(s) will be owed to the company' : '') + '.' };
    }
  },
  {
    name: 'submit_purchase_request',
    kind: 'action',
    perm: 'procurement.request',
    description: 'Raise a purchase request for approval.',
    input_schema: {
      type: 'object',
      properties: {
        item: { type: 'string' },
        quantity: { type: 'number' },
        reason: { type: 'string', description: 'Why it is needed.' },
        estimated_price: { type: 'number', description: 'Estimated total price in GHS, if known.' },
        required_date: { type: 'string', description: 'YYYY-MM-DD' },
        priority: { type: 'string', enum: ['low', 'medium', 'high'] }
      },
      required: ['item', 'quantity', 'reason'],
      additionalProperties: false
    },
    prepare: async function (ctx, input) {
      var item = V.text(input.item, 'Item', 100);
      var reason = V.text(input.reason, 'Reason', 300);
      var qty = Math.max(1, Number(input.quantity) || 1);
      var required = input.required_date ? V.date(input.required_date, 'Required date') : todayISO();
      var priority = V.oneOf(input.priority || 'medium', ['low', 'medium', 'high'], 'Priority');
      var price = Math.max(0, Number(input.estimated_price) || 0);
      return {
        summary: 'Request ' + qty + ' × ' + item + (price ? ' (about GHS ' + price.toFixed(2) + ')' : '') + ', needed by ' + required + ' — "' + reason + '".',
        payload: { item: item, quantity: qty, reason: reason, estimatedPrice: price, requiredDate: required, priority: priority }
      };
    },
    execute: async function (ctx, p) {
      await procurementService.create(ctx, p);
      return { message: 'Purchase request submitted for approval.' };
    }
  },
  {
    name: 'add_customer',
    kind: 'action',
    perm: 'customer.manage',
    description: 'Add a new customer. Check search_customers first so the same customer is not added twice.',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        contact_person: { type: 'string' },
        phone: { type: 'string' },
        email: { type: 'string' },
        address: { type: 'string' },
        category: { type: 'string', enum: ['lead', 'prospect', 'active', 'vip', 'inactive'] }
      },
      required: ['name'],
      additionalProperties: false
    },
    prepare: async function (ctx, input) {
      var name = V.text(input.name, 'Customer name', 100);
      var category = V.oneOf(input.category || 'lead', ['lead', 'prospect', 'active', 'inactive', 'vip'], 'Category');
      var existing = (await customersService.list(ctx)).filter(function (c) { return c.name.trim().toLowerCase() === name.trim().toLowerCase(); });
      if (existing.length) fail('conflict', 'A customer called "' + name + '" already exists.');
      var details = [input.contact_person, input.phone, input.email].filter(Boolean).join(', ');
      return {
        summary: 'Add customer "' + name + '" (' + category + ')' + (details ? ' — ' + details : '') + '.',
        payload: { name: name, category: category, contactPerson: input.contact_person || '', phone: input.phone || '', email: input.email || '', address: input.address || '' }
      };
    },
    execute: async function (ctx, p) {
      var c = await customersService.create(ctx, p);
      return { message: 'Customer added: ' + c.name + '.' };
    }
  },
  {
    name: 'update_product_stock',
    kind: 'action',
    destructive: true, // overwrites the recorded quantity
    perm: 'inventory.manage',
    description: 'Set the stock on hand of one product after a count or correction, recorded in the stock history with the reason.',
    input_schema: {
      type: 'object',
      properties: {
        product: { type: 'string', description: 'SKU (best) or product name.' },
        new_stock: { type: 'number', description: 'The correct quantity on hand now.' },
        reason: { type: 'string', description: 'e.g. "Recount on 24 Sep", "Breakage".' }
      },
      required: ['product', 'new_stock', 'reason'],
      additionalProperties: false
    },
    prepare: async function (ctx, input) {
      var p = await resolveProduct(ctx, input.product);
      var qty = Number(input.new_stock);
      if (!isFinite(qty) || qty < 0) fail('invalid', 'Stock must be 0 or more.');
      var reason = V.text(input.reason, 'Reason', 200);
      return {
        summary: 'Set stock of ' + p.name + ' (' + p.sku + ') from ' + p.currentStock + ' to ' + qty + ' ' + p.unit + ' — "' + reason + '".',
        payload: { productId: p.id, newStock: qty, reason: reason }
      };
    },
    execute: async function (ctx, payload) {
      var cur = (await pool.query('SELECT * FROM products WHERE id = $1', [payload.productId])).rows[0];
      if (!cur) fail('notfound', 'That product no longer exists.');
      // Recorded as a count on today's line of the daily stock sheet, with
      // the change in the stock history (products.service.js).
      await productsService.adjustStock(ctx, cur.id, { mode: 'count', qty: payload.newStock, reason: payload.reason, reference: 'Claude' });
      return { message: 'Stock of ' + cur.name + ' is now ' + payload.newStock + '.' };
    }
  }
];


// Employee IDs for several people at once. Each person is named twice, by
// their current ID and their name, and both must point at the same one
// person; if any line doesn't, nothing is changed.
TOOLS.push({
  name: 'set_employee_ids',
  kind: 'action',
  destructive: true, // replaces the IDs people have now
  perm: 'employee.write',
  description: 'Change the employee ID (code) of one or more people. Look them up with search_employees first. Give each person\'s current ID and full name exactly as the OS shows them, and the new ID. Nothing changes unless every line matches one person.',
  input_schema: {
    type: 'object',
    properties: {
      changes: {
        type: 'array',
        minItems: 1,
        maxItems: 200,
        items: {
          type: 'object',
          properties: {
            current_id: { type: 'string', description: 'Their ID in the OS now, e.g. "BPL-017".' },
            name: { type: 'string', description: 'Their name as the OS shows it, e.g. "Ama Serwaa".' },
            new_id: { type: 'string', description: 'The ID to give them, e.g. "3016".' }
          },
          required: ['current_id', 'name', 'new_id'],
          additionalProperties: false
        }
      }
    },
    required: ['changes'],
    additionalProperties: false
  },
  prepare: async function (ctx, input) {
    var changes = Array.isArray(input.changes) ? input.changes : [];
    if (!changes.length) fail('invalid', 'Give at least one person.');
    if (changes.length > 200) fail('invalid', 'At most 200 people at once.');
    var staff = (await pool.query("SELECT id, code, first_name, last_name FROM employees WHERE status <> 'terminated'")).rows;
    var problems = [], lines = [], payload = [];
    changes.forEach(function (c, i) {
      var where = 'Line ' + (i + 1) + ' (' + (c.current_id || '?') + ', ' + (c.name || '?') + ')';
      var newId;
      try { newId = employeeCodes.normalize(c.new_id); } catch (e) { problems.push(where + ': ' + e.message); return; }
      var cur = String(c.current_id || '').trim().toUpperCase();
      var e = staff.filter(function (s) { return s.code.toUpperCase() === cur; })[0];
      if (!e) { problems.push(where + ': no one in the OS has ID ' + cur + '.'); return; }
      var full = e.first_name + ' ' + e.last_name;
      if (!employeeCodes.same(employeeCodes.words(full), employeeCodes.words(c.name))) {
        problems.push(where + ': ' + cur + ' is ' + full + ', not ' + c.name + '.'); return;
      }
      lines.push(full + ': ' + e.code + ' → ' + newId);
      payload.push({ employeeId: e.id, code: newId });
    });
    if (problems.length) fail('invalid', 'Nothing was changed. ' + problems.join(' '));
    return {
      summary: 'Set ' + payload.length + ' employee ID' + (payload.length === 1 ? '' : 's') + ': ' + lines.join('; ') + '.',
      payload: { changes: payload }
    };
  },
  execute: async function (ctx, payload) {
    // All or nothing; an ID someone else keeps, or given twice, is refused (employeeCodes.apply).
    var r = await employeeCodes.apply(ctx, payload.changes);
    return { message: r.updated + ' employee ID' + (r.updated === 1 ? '' : 's') + ' set' + (r.unchanged ? ', ' + r.unchanged + ' already had theirs' : '') + '.' };
  }
});

// Each person's pay as the payroll sheet's staff file has it (Staf ID,
// Pay Period, Daily Rate, Contribution, Transport Allowance, Comm.
// Allowance, Skills): set through the same code as Employees → Bring in
// staff records (employeeRecords.service.js apply), all or nothing.
var employeeRecords = require('../services/employeeRecords.service');
var PAY_ROW_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string', description: 'Their employee ID (the sheet\'s Staf ID), e.g. "1049".' },
    name: { type: 'string', description: 'Their name as the sheet has it; at least one word must match the OS\'s name for that ID.' },
    pay_cycle: { type: 'string', enum: ['monthly', 'biweekly', 'daily'], description: 'From the sheet\'s Pay Period: "Monthly - 5th" is monthly, "BiWeekly" biweekly, "Daily" daily.' },
    daily_rate: { type: 'number', description: 'The sheet\'s Daily Rate, unrounded (e.g. 107.6307). They are then paid by the day: a monthly salary in the OS is cleared.' },
    ssnit_amount: { type: 'number', description: 'The sheet\'s Contribution: the SSNIT they pay each month (5.5% of their salary for SSNIT); 0 for none.' },
    transport: { type: 'number', description: 'Transport allowance a pay run (0 for none).' },
    comm: { type: 'number', description: 'Communication allowance a pay run.' },
    skill: { type: 'number', description: 'Skill allowance a pay run (0 for none).' }
  },
  required: ['id', 'name'],
  additionalProperties: false
};
TOOLS.push({
  name: 'set_staff_pay',
  kind: 'action',
  destructive: true, // replaces the pay on their records
  perm: 'payroll.manage',
  description: 'Set people\'s pay from the payroll sheet\'s staff file: pay cycle, daily rate (and pay by the day), SSNIT, and the transport, communication and skill allowances. Give each person\'s employee ID and name, and only the values the sheet has. Nothing changes unless every line matches someone in the OS, unless skip_unknown is set, when IDs not in the OS are listed and left out.',
  input_schema: {
    type: 'object',
    properties: {
      people: { type: 'array', minItems: 1, maxItems: 300, items: PAY_ROW_SCHEMA },
      skip_unknown: { type: 'boolean', description: 'Leave out IDs no one in the OS has, instead of changing nothing.' }
    },
    required: ['people'],
    additionalProperties: false
  },
  prepare: async function (ctx, input) {
    var rows = Array.isArray(input.people) ? input.people : [];
    if (!rows.length) fail('invalid', 'Give at least one person.');
    if (rows.length > 300) fail('invalid', 'At most 300 people at once.');
    var settings = (await pool.query('SELECT payroll FROM settings WHERE id = 1')).rows[0].payroll || {};
    var staffRate = Number(settings.ssnitEmployeeRate) || 5.5;
    var staff = (await pool.query("SELECT id, code, first_name, last_name, basic_salary, allowance, pay_cycle FROM employees WHERE status <> 'terminated'")).rows;
    var byCode = {};
    staff.forEach(function (e) { byCode[String(e.code).toUpperCase()] = e; });
    var problems = [], left = [], lines = [], changes = [], seen = {};
    var r2 = function (n) { return Math.round(Number(n) * 100) / 100; };
    rows.forEach(function (x, i) {
      var id = String(x.id || '').trim().toUpperCase();
      var where = 'Line ' + (i + 1) + ' (' + (id || '?') + ', ' + (x.name || '?') + ')';
      var e = byCode[id];
      if (!e) { if (input.skip_unknown) left.push(id + ' ' + (x.name || '')); else problems.push(where + ': no one in the OS has ID ' + id + '.'); return; }
      if (seen[e.id]) { problems.push(where + ': ' + id + ' is on another line too.'); return; }
      seen[e.id] = true;
      var full = e.first_name + ' ' + e.last_name;
      var theirs = employeeCodes.words(full), given = employeeCodes.words(x.name);
      if (!given.some(function (w) { return theirs.indexOf(w) >= 0; })) { problems.push(where + ': ' + id + ' is ' + full + ' in the OS.'); return; }
      var c = { employeeId: e.id }, said = [];
      if (x.pay_cycle) { c.payCycle = x.pay_cycle; if (x.pay_cycle !== e.pay_cycle) said.push(x.pay_cycle); }
      if (x.daily_rate !== undefined && x.daily_rate !== null) {
        if (!(x.daily_rate >= 0)) { problems.push(where + ': the daily rate must be zero or more.'); return; }
        c.dailyRate = Math.round(x.daily_rate * 10000) / 10000;
        if (e.basic_salary != null) { c.payByDay = true; said.push(c.dailyRate + ' a day instead of a monthly salary of ' + r2(Number(e.basic_salary) + Number(e.allowance || 0)).toFixed(2)); }
        else said.push(c.dailyRate + ' a day');
      }
      if (x.ssnit_amount !== undefined && x.ssnit_amount !== null) {
        if (!(x.ssnit_amount >= 0)) { problems.push(where + ': the SSNIT amount must be zero or more.'); return; }
        c.ssnitSalary = r2(x.ssnit_amount / (staffRate / 100));
        said.push(x.ssnit_amount ? 'SSNIT ' + r2(x.ssnit_amount).toFixed(2) : 'no SSNIT');
      }
      [['transport', 'transportAllowance'], ['comm', 'commAllowance'], ['skill', 'skillAllowance']].forEach(function (k) {
        if (x[k[0]] === undefined || x[k[0]] === null) return;
        if (!(x[k[0]] >= 0)) { problems.push(where + ': ' + k[0] + ' must be zero or more.'); return; }
        c[k[1]] = r2(x[k[0]]);
        if (x[k[0]]) said.push(k[0] + ' ' + r2(x[k[0]]).toFixed(2));
      });
      changes.push(c);
      lines.push(full + ' (' + e.code + ')' + (said.length ? ': ' + said.join(', ') : ''));
    });
    if (problems.length) fail('invalid', 'Nothing was changed. ' + problems.join(' '));
    if (!changes.length) fail('invalid', 'No one on the list is in the OS.');
    return {
      summary: 'Set the pay of ' + changes.length + (changes.length === 1 ? ' person' : ' people') + ' from the payroll sheet: ' + lines.join('; ') + '.' +
        (left.length ? ' Not in the OS, left out: ' + left.join(', ') + '.' : ''),
      payload: { changes: changes }
    };
  },
  execute: async function (ctx, payload) {
    var r = await employeeRecords.apply(ctx, payload.changes);
    return { message: r.updated + (r.updated === 1 ? ' person\'s pay set' : ' people\'s pay set') + (r.unchanged ? ', ' + r.unchanged + ' already as the sheet has it' : '') + '.' };
  }
});

// A day of the daily stock sheet, from the Finish Inventory workbook's day
// tab (productImport.service.js previewDayRows / commitDayRows — the same
// reading and matching as Products & inventory → Import).
var STOCK_ROW_SCHEMA = {
  type: 'object',
  properties: {
    item: { type: 'string', description: 'The Item cell, e.g. "001 Bamboo Slats".' },
    category: { type: 'string' },
    variation: { type: 'string', description: 'e.g. "4\' A - pcs".' },
    uom: { type: 'string', description: 'e.g. "25/bundle".' },
    opening: { type: ['number', 'null'] },
    received: { type: ['number', 'null'] },
    transferred: { type: ['number', 'null'] },
    breakage: { type: ['number', 'null'] },
    sold: { type: ['number', 'null'] },
    expected: { type: ['number', 'null'], description: 'Expected Closing.' },
    physical: { type: ['number', 'null'], description: 'Physical Count.' },
    counted: { type: 'boolean', description: 'True when the Physical Count was typed in; false when the cell is the sheet\'s formula copying Expected Closing.' }
  },
  required: ['item'],
  additionalProperties: false
};
var productImport = require('../services/productImport.service');

TOOLS.push({
  name: 'preview_stock_sheet_day',
  kind: 'read',
  perm: 'inventory.manage',
  description: 'Check a day of the daily stock sheet before filling it in from the Finish Inventory workbook\'s day tab: which rows match products in the OS and which would be new, how many were counted, counts that differ from expected, received/transferred/breakage/sold, and whether the day is already on the sheet. Nothing changes.',
  input_schema: {
    type: 'object',
    properties: {
      date: { type: 'string', description: 'The day, YYYY-MM-DD (tab "1" of the October 2026 workbook is 2026-10-01).' },
      rows: { type: 'array', minItems: 1, maxItems: 1500, items: STOCK_ROW_SCHEMA }
    },
    required: ['date', 'rows'],
    additionalProperties: false
  },
  run: async function (ctx, input) {
    var r = await productImport.previewDayRows(ctx, input.date, input.rows);
    r.newProducts = capped(r.newProducts, function (x) { return x; }, 60);
    r.movements = capped(r.movements, function (x) { return x; }, 60);
    r.stockChanges = capped(r.stockChanges, function (x) { return x; }, 60);
    if (r.clashes.length) r.note = 'Some rows land on the same product (clashes): fill_stock_sheet_day would refuse the day until each is its own product.';
    return r;
  }
});

TOOLS.push({
  name: 'fill_stock_sheet_day',
  kind: 'action',
  destructive: true, // replaces that day's lines and sets stock from the count
  perm: 'inventory.manage',
  description: 'Fill in one day of the daily stock sheet from the Finish Inventory workbook\'s day tab — the same as uploading it on Products & inventory → Import: each row becomes that day\'s line (opening, received, transferred, breakage, sold, physical count), stock is set from the count unless a later day is already in the OS, and rows no product matches become new products unless matched. Run preview_stock_sheet_day first. All rows or none.',
  input_schema: {
    type: 'object',
    properties: {
      date: { type: 'string', description: 'The day, YYYY-MM-DD.' },
      rows: { type: 'array', minItems: 1, maxItems: 1500, items: STOCK_ROW_SCHEMA },
      matches: { type: 'object', additionalProperties: { type: 'string' }, description: 'Optional: { line_sku from the preview: SKU of the existing product it is }.' }
    },
    required: ['date', 'rows'],
    additionalProperties: false
  },
  prepare: async function (ctx, input) {
    var r = await productImport.previewDayRows(ctx, input.date, input.rows);
    var matches = input.matches && typeof input.matches === 'object' ? input.matches : {};
    var newOnes = r.newProducts.filter(function (x) { return !matches[x.line_sku]; });
    return {
      summary: 'Fill in the daily stock sheet for ' + r.date + ': ' + r.rows + ' products (' + r.matched + ' in the OS' +
        (newOnes.length ? ', ' + newOnes.length + ' new: ' + newOnes.slice(0, 5).map(function (x) { return x.name; }).join(', ') + (newOnes.length > 5 ? '…' : '') : '') + '), ' +
        r.counted + ' counted, ' + r.differences.length + ' different from expected, ' + r.movements.length + ' with stock moving in or out, ' +
        r.stockChanges.length + ' stock figure(s) changed' +
        (r.alreadyOnSheet ? '; replaces the ' + r.alreadyOnSheet + ' lines already on that day' : '') + '.',
      payload: { date: r.date, rows: input.rows, matches: matches }
    };
  },
  execute: async function (ctx, payload) {
    var c = await productImport.commitDayRows(ctx, payload.date, payload.rows, payload.matches);
    return { message: 'The daily stock sheet for ' + c.date + ' is filled in: ' + c.created + ' product(s) added, ' + c.updated + ' stock figure(s) changed, ' + c.unchanged + ' unchanged.' };
  }
});

// A share of a restaurant's sales as pay (salesShares.service.js): the
// restaurants' menus to pick from, and giving someone a share.
var salesShares = require('../services/salesShares.service');
async function resolveRestaurant(ctx, name) {
  var list = (await salesShares.restaurants(ctx, null)).restaurants;
  var key = String(name || '').trim().toLowerCase();
  var exact = list.filter(function (r) { return r.name.toLowerCase() === key; });
  if (exact.length === 1) return exact[0];
  var m = matches(name);
  var hits = list.filter(function (r) { return m(r.name); });
  if (!hits.length) fail('invalid', 'No restaurant with a till menu matches "' + name + '". Restaurants: ' + list.map(function (r) { return r.name; }).join(', ') + '.');
  if (hits.length > 1) fail('invalid', '"' + name + '" matches ' + hits.map(function (r) { return r.name; }).join(', ') + '. Say which one.');
  return hits[0];
}

TOOLS.push({
  name: 'get_restaurant_menu_sales',
  kind: 'read',
  perm: 'payroll.manage',
  description: 'For paying someone a share of a restaurant\'s sales: without a restaurant, the restaurants with a till menu; with one, its menu categories (how many dishes, some of their names) and what each sold for on some days (dish prices after discounts; default the last monthly pay period). Use it to find which categories are, say, the Japanese food before set_sales_share. Nothing changes.',
  input_schema: {
    type: 'object',
    properties: {
      restaurant: { type: 'string', description: 'The restaurant (company) name, e.g. "Bamboo Garden". Leave out to list them.' },
      from: { type: 'string', description: 'First day, YYYY-MM-DD.' },
      to: { type: 'string', description: 'Last day, YYYY-MM-DD.' }
    },
    additionalProperties: false
  },
  run: async function (ctx, input) {
    if (!input.restaurant) return { restaurants: (await salesShares.restaurants(ctx, null)).restaurants.map(function (r) { return { name: r.name, dishes: r.dishes }; }) };
    var co = await resolveRestaurant(ctx, input.restaurant);
    var per = (await salesShares.periods(pool)).last;
    var from = input.from ? V.date(input.from, 'From') : per.from, to = input.to ? V.date(input.to, 'To') : per.to;
    var menu = (await salesShares.restaurants(ctx, co.id)).menu;
    var sold = await salesShares.salesByCategory(co.id, from, to);
    return {
      restaurant: co.name, from: from, to: to,
      categories: menu.categories.map(function (c) {
        var x = sold[c.name.toLowerCase()] || { sales: 0, sold: 0 };
        return { category: c.name, dishes: c.dishes, onTheMenuNow: c.active, someDishes: menu.dishes.filter(function (d) { return d.category === c.name; }).slice(0, 8).map(function (d) { return d.name; }), sales: x.sales, portionsSold: x.sold };
      })
    };
  }
});

TOOLS.push({
  name: 'set_sales_share',
  kind: 'action',
  perm: 'payroll.manage',
  description: 'Pay someone a share of a restaurant\'s sales on every payslip, e.g. 10% of the Japanese food sold: the menu categories (and/or single dishes) it is of, and the percent. Each pay run pays it for its own dates: the dishes\' prices after discounts, less refunds (no service charge, taxes or tips); taxed like pay, no SSNIT. If they already have a share at that restaurant, it is changed instead of adding another. Shows what it would have come to before anything changes.',
  input_schema: {
    type: 'object',
    properties: {
      employee: { type: 'string', description: 'Their name or employee ID.' },
      restaurant: { type: 'string', description: 'The restaurant (company) name.' },
      percent: { type: 'number', description: 'e.g. 10 for 10%.' },
      categories: { type: 'array', items: { type: 'string' }, description: 'Menu category names exactly as get_restaurant_menu_sales gives them.' },
      dishes: { type: 'array', items: { type: 'string' }, description: 'Single dish names, if not whole categories.' },
      name: { type: 'string', description: 'What it is called on the payslip, e.g. "Japanese food".' },
      counted_from: { type: 'string', description: 'Count sales from this day (YYYY-MM-DD), if not from each run\'s first day.' },
      counted_until: { type: 'string', description: 'Count sales until this day (YYYY-MM-DD), if it ends.' }
    },
    required: ['employee', 'restaurant', 'percent'],
    additionalProperties: false
  },
  prepare: async function (ctx, input) {
    var e = await resolveEmployee(ctx, input.employee);
    var co = await resolveRestaurant(ctx, input.restaurant);
    var menu = (await salesShares.restaurants(ctx, co.id)).menu;
    var cats = [], ids = [], problems = [];
    (input.categories || []).forEach(function (c) {
      var hit = menu.categories.find(function (x) { return x.name.toLowerCase() === String(c).trim().toLowerCase(); });
      if (hit) cats.push(hit.name); else problems.push('no category "' + c + '" on ' + co.name + '\'s menu');
    });
    (input.dishes || []).forEach(function (n) {
      var hit = menu.dishes.filter(function (x) { return x.name.toLowerCase() === String(n).trim().toLowerCase(); });
      if (hit.length === 1) ids.push(hit[0].id); else problems.push(hit.length ? '"' + n + '" is ' + hit.length + ' dishes' : 'no dish "' + n + '" on ' + co.name + '\'s menu');
    });
    if (problems.length) fail('invalid', 'Nothing was changed: ' + problems.join('; ') + '. Categories: ' + menu.categories.map(function (c) { return c.name; }).join(', ') + '.');
    var body = { companyId: co.id, percent: input.percent, categories: cats, menuItemIds: ids, label: input.name || '', startsOn: input.counted_from || null, endsOn: input.counted_until || null, active: true };
    var s = await salesShares.checked(body);
    var mine = (await salesShares.ofEmployee(ctx, e.id)).shares.filter(function (x) { return x.companyId === co.id; });
    if (mine.length > 1) fail('invalid', e.firstName + ' ' + e.lastName + ' has ' + mine.length + ' shares at ' + co.name + ' already: change them on their employee record.');
    if (mine.length) body.id = mine[0].id;
    var pv = await salesShares.preview(ctx, body);
    var what = cats.concat(ids.length ? [ids.length + (ids.length === 1 ? ' dish' : ' dishes')] : []).join(', ');
    var fig = function (p, f) { return p + ' (' + f.from + ' to ' + f.to + '): sales ' + f.base.toFixed(2) + ' → ' + f.amount.toFixed(2); };
    return {
      summary: (mine.length ? 'Change ' + e.firstName + ' ' + e.lastName + '\'s share of ' + co.name + '\'s sales (now ' + mine[0].percent + '% of ' + mine[0].name + ') to ' : 'Pay ' + e.firstName + ' ' + e.lastName + ' (' + e.code + ') ') +
        s.percent + '% of ' + co.name + '\'s sales of ' + what + (s.label ? ' ("' + s.label + '" on the payslip)' : '') + (s.starts_on ? ', counted from ' + s.starts_on : '') + (s.ends_on ? ', until ' + s.ends_on : '') +
        ', on every payslip from the next pay run. ' + fig('Last pay period', pv.lastPeriod) + '; ' + fig('this one so far', pv.thisPeriod) + '.',
      payload: { employeeId: e.id, body: body }
    };
  },
  execute: async function (ctx, payload) {
    var r = await salesShares.save(ctx, payload.employeeId, payload.body);
    var s = r.shares.find(function (x) { return x.companyId === payload.body.companyId; });
    return { message: 'Done: ' + s.percent + '% of ' + s.companyName + '\'s sales of ' + s.name + ' is on their pay from the next pay run.' };
  }
});

// ---- work order routines (woRoutines.service.js) -----------------------------
var WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
function weekdayOf(iso) { return iso ? WEEKDAYS[new Date(iso + 'T12:00:00Z').getUTCDay()] : null; }
async function resolveRoutine(ctx, board, ref) {
  var key = String(ref || '').trim().toUpperCase();
  var hit = (await woRoutines.list(ctx, board)).filter(function (r) { return r.ref.toUpperCase() === key; });
  if (!hit.length) fail('invalid', 'There is no routine ' + ref + ' on the ' + board + ' board.');
  return hit[0];
}

TOOLS.push({
  name: 'list_wo_routines',
  kind: 'read',
  perm: 'task.read',
  description: 'Routines of the work orders (WO) of a board, "bpl" or "marketing": work that comes round every so many days and becomes a work order by itself as its next day comes close. Each with its RT number, name, description, when (a note), every how many days, next day and its weekday, team, project manager, priority, and the work order open from it. Those put away are left out unless asked for.',
  input_schema: {
    type: 'object',
    properties: {
      board: { type: 'string', enum: ['bpl', 'marketing'], description: 'Defaults to bpl.' },
      include_put_away: { type: 'boolean' }
    },
    additionalProperties: false
  },
  run: async function (ctx, input) {
    var list = (await woRoutines.list(ctx, input.board || 'bpl')).filter(function (r) { return input.include_put_away || !r.archived; });
    return capped(list, function (r) {
      return {
        ref: r.ref, name: r.name, description: r.description || undefined, when: r.scheduleNote || undefined, everyDays: r.everyDays,
        nextOn: r.nextOn, nextWeekday: weekdayOf(r.nextOn), team: r.team.map(function (m) { return m.name; }),
        projectManager: r.projectManager ? r.projectManager.name : null, priority: r.priority, requestedFor: r.requestedFor || undefined,
        putAway: r.archived || undefined, openWorkOrder: r.openTask ? r.openTask.number + ' (' + r.openTask.status + ', due ' + r.openTask.dueDate + ')' : undefined
      };
    }, 200);
  }
});

TOOLS.push({
  name: 'save_wo_routine',
  kind: 'action',
  perm: 'task.manage',
  description: 'Add a work order routine to a board ("bpl" or "marketing"), or change one by its RT number: what is to be done, every how many days (7 for weekly), the next day it comes round (YYYY-MM-DD; for a weekly one, the next date on its weekday), its team and project manager. Only what is given is changed. put_away true puts a routine away (no more work orders); false brings it back.',
  input_schema: {
    type: 'object',
    properties: {
      board: { type: 'string', enum: ['bpl', 'marketing'], description: 'Defaults to bpl.' },
      routine: { type: 'string', description: 'The RT number of the routine to change, e.g. RT-004. Leave out to add a new one.' },
      name: { type: 'string', description: 'The work to be done (up to 200 characters).' },
      description: { type: 'string' },
      every_days: { type: 'integer', description: 'Every how many days it comes round, e.g. 7 for every week.' },
      next_on: { type: 'string', description: 'The next day it comes round, YYYY-MM-DD.' },
      when: { type: 'string', description: 'A short note of when, e.g. "Every Monday" (up to 80 characters).' },
      team: { type: 'array', items: { type: 'string' }, description: 'Names or employee codes of the people who do it.' },
      project_manager: { type: 'string', description: 'Name or employee code; an empty string for none.' },
      priority: { type: 'string', enum: ['low', 'medium', 'high'] },
      put_away: { type: 'boolean' }
    },
    additionalProperties: false
  },
  prepare: async function (ctx, input) {
    var board = input.board === 'marketing' ? 'marketing' : 'bpl';
    var was = input.routine ? await resolveRoutine(ctx, board, input.routine) : null;
    if (!was && !input.name) fail('invalid', 'Say what the routine is for (name).');
    var body = { board: board }, said = [];
    if (input.name !== undefined) { body.name = input.name; said.push('"' + String(input.name).trim() + '"'); }
    if (input.description !== undefined) body.description = input.description;
    if (input.every_days !== undefined) { body.everyDays = input.every_days; said.push('every ' + input.every_days + ' days'); }
    if (input.next_on !== undefined) { body.nextOn = V.date(input.next_on, 'Next date'); said.push('next on ' + weekdayOf(body.nextOn) + ' ' + body.nextOn); }
    if (input.when !== undefined) body.scheduleNote = input.when;
    if (input.priority !== undefined) { body.priority = input.priority; said.push(input.priority + ' priority'); }
    if (input.team !== undefined) {
      var people = [];
      for (var i = 0; i < input.team.length; i++) people.push(await resolveEmployee(ctx, input.team[i]));
      body.assigneeIds = people.map(function (e) { return e.id; });
      said.push('team ' + (people.length ? people.map(function (e) { return e.firstName + ' ' + e.lastName; }).join(', ') : 'none'));
    }
    if (input.project_manager !== undefined) {
      var pm = input.project_manager ? await resolveEmployee(ctx, input.project_manager) : null;
      body.projectManagerId = pm ? pm.id : null;
      said.push('project manager ' + (pm ? pm.firstName + ' ' + pm.lastName : 'none'));
    }
    if (input.put_away !== undefined) said.push(input.put_away ? 'put away' : 'brought back');
    var what = (was ? 'Change ' + board + ' routine ' + was.ref + ' "' + was.name + '": ' : 'Add a ' + board + ' routine ') + said.join(', ') + '.';
    return { summary: what, payload: { id: was ? was.id : null, body: body, putAway: input.put_away } };
  },
  execute: async function (ctx, p) {
    var keys = Object.keys(p.body).filter(function (k) { return k !== 'board'; });
    var r = !p.id || keys.length ? await woRoutines.save(ctx, p.id, p.body) : null;
    if (p.putAway !== undefined && p.putAway !== null) r = await woRoutines.archive(ctx, p.id || r.id, !!p.putAway);
    return { message: (p.id ? 'Changed' : 'Added') + ' routine ' + r.ref + ' "' + r.name + '"' + (r.nextOn ? ', next on ' + weekdayOf(r.nextOn) + ' ' + r.nextOn : '') + (r.archived ? ' (put away)' : '') + '.' };
  }
});

var BY_NAME = {};
TOOLS.forEach(function (t) { BY_NAME[t.name] = t; });

// The tools this person may use — the rest are not shown to Claude at all.
function toolsFor(ctx) {
  return TOOLS.filter(function (t) { return !t.perm || ctx.can(t.perm); });
}

function get(name) { return BY_NAME[name] || null; }

module.exports = { TOOLS: TOOLS, toolsFor: toolsFor, get: get, resolveEmployee: resolveEmployee, resolveProduct: resolveProduct };
