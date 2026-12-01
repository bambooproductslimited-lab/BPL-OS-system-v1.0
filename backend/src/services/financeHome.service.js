var { pool } = require('../db/pool');

// Finance home (GET /api/finance-home; frontend FinanceHomePage.jsx): what is
// waiting in Finance today, in plain words, so whoever opens Finance knows
// where to start — bills overdue or due this week and those to approve,
// spending float top-ups and lines not checked, salary advances to decide
// or pay, pay runs not approved or not paid (and this month's not started
// near its end), bank statement lines not matched, tax returns due or late,
// leases and contracts near their notice date, and customers' invoices
// overdue. Each comes only to someone who may see that area, by the same
// permission as its screen; one that cannot be read is left out, and never
// stops the rest. Each item says what it is (kind) and its figures; the
// screen puts it in words, in the reader's language.

function can(ctx, perms) { return [].concat(perms).some(function (p) { return ctx.can(p); }); }
function round2(n) { return Math.round(Number(n || 0) * 100) / 100; }

var AREAS = [
  // [key, permission(s), reader]
  ['bills', 'bill.read', async function (ctx) {
    var s = (await require('./bills.service').list(ctx, {})).summary;
    var out = [];
    if (s.overdue.n) out.push({ kind: 'billsOverdue', tone: 'bad', n: s.overdue.n, amount: s.overdue.amount, link: '/bills' });
    if (s.week.n) out.push({ kind: 'billsWeek', tone: 'warn', n: s.week.n, amount: s.week.amount, link: '/bills' });
    if (s.toApprove.n && ctx.can('bill.approve')) out.push({ kind: 'billsApprove', tone: 'warn', n: s.toApprove.n, amount: s.toApprove.amount, link: '/bills' });
    return out;
  }],
  ['expenses', ['expensesheet.manage', 'expensesheet.read.all'], async function (ctx) {
    var sheets = await require('./expenseSheets.service').list(ctx);
    var topups = sheets.reduce(function (t, s) { return t + (s.pendingTopups || 0); }, 0);
    var unchecked = sheets.reduce(function (t, s) { return t + (s.uncheckedLines || 0); }, 0);
    var out = [];
    if (topups) out.push({ kind: 'topups', tone: 'warn', n: topups, link: '/expensesheets' });
    if (unchecked) out.push({ kind: 'unchecked', tone: 'info', n: unchecked, link: '/expensesheets' });
    return out;
  }],
  ['advances', 'advance.manage', async function (ctx) {
    var s = (await require('./advances.service').list(ctx, {})).summary;
    var out = [];
    if (s.asked.n) out.push({ kind: 'advancesAsked', tone: 'warn', n: s.asked.n, amount: s.asked.amount, link: '/advances' });
    if (s.toPay.n) out.push({ kind: 'advancesToPay', tone: 'info', n: s.toPay.n, amount: s.toPay.amount, link: '/advances' });
    return out;
  }],
  ['payroll', 'payroll.read', async function () {
    var r = (await pool.query(
      "SELECT count(*) FILTER (WHERE status = 'draft')::int AS draft, count(*) FILTER (WHERE status = 'approved')::int AS approved, " +
      "count(*) FILTER (WHERE date_trunc('month', period_end) = date_trunc('month', CURRENT_DATE))::int AS this_month, " +
      "to_char(CURRENT_DATE, 'YYYY-MM-DD') AS today, extract(day FROM CURRENT_DATE)::int AS day FROM pay_runs")).rows[0];
    var out = [];
    if (r.draft) out.push({ kind: 'payrollDraft', tone: 'warn', n: r.draft, link: '/payroll' });
    if (r.approved) out.push({ kind: 'payrollApproved', tone: 'warn', n: r.approved, link: '/payroll' });
    if (!r.this_month && r.day >= 20) out.push({ kind: 'payrollNotStarted', tone: 'info', n: 1, month: r.today.slice(0, 7), link: '/payroll' });
    return out;
  }],
  ['bank', 'bank.manage', async function (ctx) {
    var s = (await require('./bank.service').overview(ctx)).summary;
    return s.open ? [{ kind: 'bankOpen', tone: 'info', n: s.open, link: '/bank' }] : [];
  }],
  ['returns', 'returns.manage', async function () {
    var due = await require('./returns.service').dueSoon();
    var late = due.filter(function (x) { return x.state === 'overdue'; });
    var out = [];
    if (late.length) out.push({ kind: 'returnsLate', tone: 'bad', n: late.length, name: late[0].name, company: late[0].company, link: '/returns' });
    var soon = due.length - late.length;
    if (soon) out.push({ kind: 'returnsDue', tone: 'warn', n: soon, link: '/returns' });
    return out;
  }],
  ['agreements', 'agreement.manage', async function () {
    var rows = await require('./agreements.service').dueSoon();
    return rows.length ? [{ kind: 'agreements', tone: 'warn', n: rows.length, link: '/agreements' }] : [];
  }],
  ['owed', ['invoice.read', 'poki.read'], async function () {
    var rows = (await pool.query(
      "SELECT currency, count(*)::int AS n, coalesce(sum(balance_due), 0) AS amount FROM invoices i " +
      "WHERE i.status NOT IN ('paid', 'void', 'draft') AND i.balance_due > 0 AND i.due_date < CURRENT_DATE " +
      "AND i.customer_id IS DISTINCT FROM (SELECT own_customer_id FROM companies co WHERE co.id = i.company_id) GROUP BY currency ORDER BY amount DESC")).rows;
    var n = rows.reduce(function (t, r) { return t + r.n; }, 0);
    return n ? [{ kind: 'owed', tone: 'bad', n: n, amounts: rows.map(function (r) { return { currency: r.currency, amount: round2(r.amount) }; }), link: '/reminders' }] : [];
  }]
];

// Finance home is for whoever may open some part of Finance (the menu's
// Finance home permissions); anyone else is refused, as on every screen.
var ANY = ['report.read', 'payroll.read', 'bill.read', 'expense.request', 'expensesheet.read.all', 'expensesheet.manage', 'bank.manage', 'returns.manage', 'advance.manage', 'agreement.manage', 'invoice.read'];

async function home(ctx) {
  if (!can(ctx, ANY)) require('../utils/errors').fail('forbidden', 'Your role does not allow this action (Finance).');
  var items = [], skipped = [];
  for (var i = 0; i < AREAS.length; i++) {
    var a = AREAS[i];
    if (!can(ctx, a[1])) continue;
    try {
      (await a[2](ctx)).forEach(function (x) { items.push(Object.assign({ area: a[0] }, x)); });
    } catch (e) {
      skipped.push(a[0]);
    }
  }
  var rank = { bad: 0, warn: 1, info: 2 };
  items.sort(function (x, y) { return rank[x.tone] - rank[y.tone]; });
  return { items: items, skipped: skipped };
}

module.exports = { home: home };
