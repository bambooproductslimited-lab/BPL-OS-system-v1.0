var { pool } = require('../db/pool');
var { fail } = require('../utils/errors');
var { V } = require('../utils/validate');
var { audit } = require('../utils/audit');

// A share of a restaurant's sales as pay (migration 0235), e.g. a sushi
// chef paid 10% of the Japanese food sold each month: one restaurant (a
// company with a till menu), its menu categories and/or single dishes, and
// the percent. payroll.service.js puts it on each of the person's payslips
// for the pay run's dates (from starts_on and until ends_on, migration
// 0236, when the run's dates go beyond them).
//
// What counts: each dish line of a completed sale (not voided) on those
// days, at what it sold for after its own discount and its share of a
// discount on the whole bill; less the lines refunded on those days, the
// same way. The service charge, taxes added on top and tips are not
// counted. A dish counts by its category on the menu as it is now, or by
// being one of the dishes picked; a dish typed in that is not on the menu
// does not count.

function r2(n) { return Math.round(Number(n || 0) * 100) / 100; }
function isoDate(v) {
  if (!v) return null;
  if (v instanceof Date) return new Date(v.getTime() - v.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  return String(v).slice(0, 10);
}
function cleanCategories(list) {
  var seen = {}, out = [];
  (Array.isArray(list) ? list : []).forEach(function (c) {
    c = String(c == null ? '' : c).replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!c || seen[c.toLowerCase()]) return;
    seen[c.toLowerCase()] = true; out.push(c);
  });
  return out;
}

// One share's figures for some days: the sales, the refunds, what the
// percent is taken of, and the amount. from/to: 'YYYY-MM-DD', both kept.
var LINE_NET = 'i.line_total * CASE WHEN t.items > 0 AND o.subtotal < t.items THEN o.subtotal / t.items ELSE 1 END';
var MATCH = '(lower(m.category) = ANY($4::text[]) OR i.menu_item_id = ANY($5::uuid[]))';
async function figure(db, s, from, to) {
  var starts = isoDate(s.starts_on), ends = isoDate(s.ends_on);
  if (starts && starts > from) from = starts;
  if (ends && ends < to) to = ends;
  var cats = (s.categories || []).map(function (c) { return String(c).toLowerCase(); });
  var dishes = s.menu_item_ids || [];
  if (from > to) return { from: from, to: to, sales: 0, refunds: 0, base: 0, amount: 0, sold: 0 };
  var args = [s.company_id, from, to, cats, dishes];
  var sold = (await db.query(
    'SELECT coalesce(sum(' + LINE_NET + '), 0) AS sales, coalesce(sum(i.qty), 0) AS qty FROM restaurant_order_items i ' +
    'JOIN restaurant_orders o ON o.id = i.order_id LEFT JOIN restaurant_menu_items m ON m.id = i.menu_item_id ' +
    'JOIN LATERAL (SELECT sum(x.line_total) AS items FROM restaurant_order_items x WHERE x.order_id = o.id) t ON true ' +
    "WHERE o.company_id = $1 AND o.status = 'completed' AND o.created_at >= $2::date AND o.created_at < $3::date + 1 AND " + MATCH, args)).rows[0];
  var back = (await db.query(
    'SELECT coalesce(sum(' + LINE_NET + ' * ri.qty / nullif(i.qty, 0)), 0) AS refunds FROM restaurant_refund_items ri ' +
    'JOIN restaurant_refunds r ON r.id = ri.refund_id JOIN restaurant_order_items i ON i.id = ri.order_item_id ' +
    'JOIN restaurant_orders o ON o.id = i.order_id LEFT JOIN restaurant_menu_items m ON m.id = i.menu_item_id ' +
    'JOIN LATERAL (SELECT sum(x.line_total) AS items FROM restaurant_order_items x WHERE x.order_id = o.id) t ON true ' +
    'WHERE r.company_id = $1 AND r.created_at >= $2::date AND r.created_at < $3::date + 1 AND ' + MATCH, args)).rows[0];
  var sales = r2(sold.sales), refunds = r2(back.refunds);
  var base = Math.max(0, r2(sales - refunds));
  return { from: from, to: to, sales: sales, refunds: refunds, base: base, amount: r2(base * Number(s.percent) / 100), sold: Number(sold.qty) };
}

var SELECT = 'SELECT s.*, c.name AS company_name, ' +
  '(SELECT coalesce(json_agg(json_build_object(\'id\', m.id, \'name\', m.name, \'category\', m.category) ORDER BY m.name), \'[]\') FROM restaurant_menu_items m WHERE m.id = ANY(s.menu_item_ids)) AS dishes ' +
  'FROM pay_sales_shares s JOIN companies c ON c.id = s.company_id ';

function rowToShare(r) {
  return {
    id: r.id, employeeId: r.employee_id, companyId: r.company_id, companyName: r.company_name, label: r.label || '',
    percent: Number(r.percent), categories: r.categories || [], dishes: r.dishes || [], menuItemIds: r.menu_item_ids || [],
    startsOn: isoDate(r.starts_on), endsOn: isoDate(r.ends_on),
    active: !!r.active, createdAt: r.created_at, updatedAt: r.updated_at
  };
}
// What a share is called on a payslip: its name, else what it counts.
function shareName(s) {
  if (s.label) return s.label;
  var what = (s.categories || []).concat((s.dishes || []).map(function (d) { return d.name; }));
  return what.slice(0, 3).join(', ') + (what.length > 3 ? '…' : '');
}

// On a payslip (payroll.service.js slipFigures): every active share the
// person has, for the run's dates. lines: how each was worked out, kept on
// the payslip.
async function forSlip(db, employeeId, from, to) {
  var rows = (await db.query(SELECT + 'WHERE s.employee_id = $1 AND s.active ORDER BY s.created_at', [employeeId])).rows;
  var lines = [], amount = 0;
  for (var i = 0; i < rows.length; i++) {
    var s = rowToShare(rows[i]);
    // Not counted on these days at all (it starts after, or ended before): not on this payslip.
    if ((s.startsOn && s.startsOn > to) || (s.endsOn && s.endsOn < from)) continue;
    var f = await figure(db, rows[i], from, to);
    lines.push({ id: s.id, name: shareName(s), companyName: s.companyName, percent: s.percent, categories: s.categories, dishes: s.dishes.map(function (d) { return d.name; }),
      from: f.from, to: f.to, sales: f.sales, refunds: f.refunds, base: f.base, amount: f.amount });
    amount += f.amount;
  }
  return { amount: r2(amount), lines: lines };
}

// From the day it is counted from, until the day it ends (or today, if
// that is sooner): null for a share with no first day.
function today() { return new Date().toISOString().slice(0, 10); }
async function wholeRange(db, s) {
  var from = isoDate(s.starts_on);
  if (!from) return null;
  var to = isoDate(s.ends_on);
  if (!to || to > today()) to = today();
  if (from > to) return { from: from, to: from, sales: 0, refunds: 0, base: 0, amount: 0, sold: 0, notYet: true };
  return figure(db, s, from, to);
}

// The monthly pay periods (settings.payroll.periodStartDay: the 27th, or
// the 1st): the one today is in, so far, and the one before.
function periodsAround(startDay, today) {
  var d = new Date(today + 'T00:00:00Z');
  var y = d.getUTCFullYear(), m = d.getUTCMonth();
  if (d.getUTCDate() < startDay) m -= 1;
  var start = new Date(Date.UTC(y, m, startDay));
  var nextStart = new Date(Date.UTC(y, m + 1, startDay));
  var prevStart = new Date(Date.UTC(y, m - 1, startDay));
  var iso = function (x) { return x.toISOString().slice(0, 10); };
  var dayBefore = function (x) { return iso(new Date(x.getTime() - 86400000)); };
  return {
    current: { from: iso(start), to: today, end: dayBefore(nextStart) },
    last: { from: iso(prevStart), to: dayBefore(start) }
  };
}
async function periods(db) {
  var p = ((await db.query('SELECT payroll FROM settings WHERE id = 1')).rows[0] || {}).payroll || {};
  var day = Math.round(Number(p.periodStartDay));
  return periodsAround(day >= 1 && day <= 28 ? day : 1, new Date().toISOString().slice(0, 10));
}

async function employeeOf(employeeId) {
  var e = (await pool.query('SELECT id, first_name, last_name FROM employees WHERE id::text = $1', [String(employeeId || '')])).rows[0];
  if (!e) fail('notfound', 'Employee not found.');
  return e;
}

// A person's shares, each with this pay period so far and the last one.
async function ofEmployee(ctx, employeeId) {
  if (!ctx.can('payroll.read')) fail('forbidden', 'Your role does not allow this action (payroll.read).');
  var e = await employeeOf(employeeId);
  var rows = (await pool.query(SELECT + 'WHERE s.employee_id = $1 ORDER BY s.created_at', [e.id])).rows;
  var per = await periods(pool);
  var out = [];
  for (var i = 0; i < rows.length; i++) {
    out.push(Object.assign(rowToShare(rows[i]), {
      name: shareName(rowToShare(rows[i])),
      thisPeriod: await figure(pool, rows[i], per.current.from, per.current.to),
      lastPeriod: await figure(pool, rows[i], per.last.from, per.last.to),
      range: await wholeRange(pool, rows[i]),
      ended: !!(rows[i].ends_on && isoDate(rows[i].ends_on) < today())
    }));
  }
  return { shares: out, periods: per };
}

// The restaurants a share can be of (companies with a till menu), and one
// restaurant's menu: its categories (with how many dishes) and dishes.
async function restaurants(ctx, companyId) {
  if (!ctx.can('payroll.manage')) fail('forbidden', 'Your role does not allow this action (payroll.manage).');
  var list = (await pool.query(
    'SELECT c.id, c.name, count(m.id)::int AS dishes FROM companies c JOIN restaurant_menu_items m ON m.company_id = c.id GROUP BY c.id, c.name ORDER BY c.name')).rows
    .map(function (r) { return { id: r.id, name: r.name, dishes: r.dishes }; });
  var menu = null;
  if (companyId) {
    var co = list.find(function (r) { return r.id === companyId; });
    if (!co) fail('invalid', 'That restaurant has no menu on the till.');
    var dishes = (await pool.query('SELECT id, name, category, price, active FROM restaurant_menu_items WHERE company_id = $1 ORDER BY lower(category), lower(name)', [companyId])).rows;
    var cats = {};
    dishes.forEach(function (d) {
      var k = d.category || 'General';
      if (!cats[k]) cats[k] = { name: k, dishes: 0, active: 0 };
      cats[k].dishes++; if (d.active) cats[k].active++;
    });
    menu = {
      categories: Object.keys(cats).map(function (k) { return cats[k]; }),
      dishes: dishes.map(function (d) { return { id: d.id, name: d.name, category: d.category || 'General', price: Number(d.price), active: !!d.active }; })
    };
  }
  return { restaurants: list, menu: menu };
}

// What a share would have come to, before it is saved: this pay period so
// far and the last one.
async function preview(ctx, p) {
  if (!ctx.can('payroll.manage')) fail('forbidden', 'Your role does not allow this action (payroll.manage).');
  var s = await checked(p);
  var per = await periods(pool);
  return { thisPeriod: await figure(pool, s, per.current.from, per.current.to), lastPeriod: await figure(pool, s, per.last.from, per.last.to), range: await wholeRange(pool, s), periods: per };
}

async function checked(p) {
  p = p || {};
  if (!p.companyId) fail('invalid', 'Pick the restaurant.');
  var co = (await pool.query('SELECT c.id, c.name FROM companies c WHERE c.id::text = $1 AND EXISTS (SELECT 1 FROM restaurant_menu_items m WHERE m.company_id = c.id)', [String(p.companyId)])).rows[0];
  if (!co) fail('invalid', 'That restaurant has no menu on the till.');
  var percent = Number(p.percent);
  if (!(percent > 0) || percent > 100) fail('invalid', 'The share must be a percent above 0 and up to 100.');
  var categories = cleanCategories(p.categories);
  var ids = Array.from(new Set((Array.isArray(p.menuItemIds) ? p.menuItemIds : []).map(String)));
  if (ids.length) {
    var found = (await pool.query('SELECT id FROM restaurant_menu_items WHERE company_id = $1 AND id::text = ANY($2::text[])', [co.id, ids])).rows.map(function (r) { return r.id; });
    if (found.length !== ids.length) fail('invalid', 'Some of the dishes picked are not on ' + co.name + '\'s menu.');
    ids = found;
  }
  if (!categories.length && !ids.length) fail('invalid', 'Pick the menu categories or dishes whose sales it is a share of.');
  if (p.startsOn && p.endsOn && String(p.endsOn) < String(p.startsOn)) fail('invalid', 'The last day counted is before the first.');
  return {
    company_id: co.id, company_name: co.name, percent: Math.round(percent * 100) / 100, categories: categories, menu_item_ids: ids,
    label: String(p.label == null ? '' : p.label).replace(/\s+/g, ' ').trim().slice(0, 60),
    starts_on: p.startsOn ? V.date(p.startsOn, 'Counted from') : null,
    ends_on: p.endsOn ? V.date(p.endsOn, 'Counted until') : null,
    active: p.active === undefined ? true : !!p.active
  };
}

// Add a share to a person, or change one (p.id).
async function save(ctx, employeeId, p) {
  if (!ctx.can('payroll.manage')) fail('forbidden', 'Your role does not allow this action (payroll.manage).');
  var e = await employeeOf(employeeId);
  var s = await checked(p);
  var row;
  if (p && p.id) {
    row = (await pool.query(
      'UPDATE pay_sales_shares SET company_id = $3, percent = $4, categories = $5, menu_item_ids = $6, label = $7, starts_on = $8, active = $9, ends_on = $10, updated_at = now() WHERE id::text = $1 AND employee_id = $2 RETURNING id',
      [String(p.id), e.id, s.company_id, s.percent, s.categories, s.menu_item_ids, s.label, s.starts_on, s.active, s.ends_on])).rows[0];
    if (!row) fail('notfound', 'That share of sales was not found.');
  } else {
    row = (await pool.query(
      'INSERT INTO pay_sales_shares (employee_id, company_id, percent, categories, menu_item_ids, label, starts_on, active, created_by, ends_on) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id',
      [e.id, s.company_id, s.percent, s.categories, s.menu_item_ids, s.label, s.starts_on, s.active, ctx.employee ? ctx.employee.id : null, s.ends_on])).rows[0];
  }
  var what = s.categories.concat(s.menu_item_ids.length ? [s.menu_item_ids.length + (s.menu_item_ids.length === 1 ? ' dish' : ' dishes')] : []).join(', ');
  await audit(pool, ctx, 'payroll.salesShare', 'employee', e.id,
    (p && p.id ? 'Changed' : 'Gave') + ' ' + e.first_name + ' ' + e.last_name + ' ' + s.percent + '% of ' + s.company_name + '\'s sales of ' + what +
    (s.label ? ' (' + s.label + ')' : '') + (s.starts_on ? ', counted from ' + s.starts_on : '') + (s.ends_on ? ', until ' + s.ends_on : '') + (s.active ? '' : ', paused') + '.');
  return ofEmployee(ctx, e.id);
}

async function remove(ctx, employeeId, id) {
  if (!ctx.can('payroll.manage')) fail('forbidden', 'Your role does not allow this action (payroll.manage).');
  var e = await employeeOf(employeeId);
  var gone = (await pool.query('DELETE FROM pay_sales_shares WHERE id::text = $1 AND employee_id = $2 RETURNING percent, label, categories', [String(id || ''), e.id])).rows[0];
  if (!gone) fail('notfound', 'That share of sales was not found.');
  await audit(pool, ctx, 'payroll.salesShare', 'employee', e.id,
    'Took away ' + e.first_name + ' ' + e.last_name + '\'s ' + Number(gone.percent) + '% share of sales' + (gone.label ? ' (' + gone.label + ')' : ' of ' + (gone.categories || []).join(', ')) + '. Payslips already made keep it.');
  return ofEmployee(ctx, e.id);
}

// A restaurant's menu categories with what each sold for (the same way a
// share counts it) on some days: for picking what a share is of.
async function salesByCategory(companyId, from, to) {
  var rows = (await pool.query(
    'SELECT coalesce(m.category, \'General\') AS category, coalesce(sum(' + LINE_NET + '), 0) AS sales, coalesce(sum(i.qty), 0) AS qty FROM restaurant_order_items i ' +
    'JOIN restaurant_orders o ON o.id = i.order_id JOIN restaurant_menu_items m ON m.id = i.menu_item_id ' +
    'JOIN LATERAL (SELECT sum(x.line_total) AS items FROM restaurant_order_items x WHERE x.order_id = o.id) t ON true ' +
    "WHERE o.company_id = $1 AND o.status = 'completed' AND o.created_at >= $2::date AND o.created_at < $3::date + 1 GROUP BY 1", [companyId, from, to])).rows;
  var by = {};
  rows.forEach(function (r) { by[String(r.category).toLowerCase()] = { sales: r2(r.sales), sold: Number(r.qty) }; });
  return by;
}

module.exports = {
  salesByCategory: salesByCategory, periods: periods,
  figure: figure, forSlip: forSlip, ofEmployee: ofEmployee, restaurants: restaurants, preview: preview, save: save, remove: remove,
  periodsAround: periodsAround, shareName: shareName, checked: checked
};
