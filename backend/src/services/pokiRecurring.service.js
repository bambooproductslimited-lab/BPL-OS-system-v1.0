var { pool, withTransaction } = require('../db/pool');
var { fail } = require('../utils/errors');
var { V } = require('../utils/validate');
var { audit } = require('../utils/audit');
var { buildLineItems, todayISO } = require('../utils/documents');
var poki = require('./poki.service');
var billing = require('./pokiBilling.service');
var { periodWorking } = require('../utils/workings');

// Recurring charges for Poki tenants: the service charge (CAM — common area
// maintenance) and flat utility fees, billed every month, quarter or year
// for as long as the booking runs (migration 0097).
//
// Each charge is billed in advance: on its next date an invoice is raised
// for the period starting that day, due net_days later, and the date moves
// on by one period. The last period is cut at the charge's own end date or
// the booking's, whichever comes first, and charged pro rata by days. When
// several charges of one booking fall due together they go on one invoice.
// A period can only ever be billed once (poki_recurring_charge_runs' key),
// so the daily run, a repeated run and a manual "bill now" can't double up.
//
// Nothing is billed by itself: a recurring invoice only goes out when a
// person bills it from the Rent & utilities page — everything that has come
// due (run()), or one charge's next period, early if need be (bill-now).
// Until then a due charge waits, shown as due.
//
// The service charge (CAM) is different (migration 0204): it runs from the
// 25th of one month to the 25th of the next and is invoiced on the 25th for
// the month just ended. Its next_date is that invoice date; the first period
// runs from the day it starts covering (cycle_from) to the next 25th, by the
// day, as does a last one cut short.

var KINDS = ['cam', 'utility', 'other'];

// The service charge (CAM) and flat utility fees are in cedis, like the
// meter bills, whatever currency the booking's rent is in; anything else
// follows the booking. CURRENCY_SQL gives a charge's currency in a query.
var GHS_KINDS = ['cam', 'utility'];
var CURRENCY_SQL = "CASE WHEN c.kind IN ('cam', 'utility') THEN 'GHS' ELSE COALESCE(b.currency, 'GHS') END";
var FREQUENCIES = { monthly: 1, quarterly: 3, yearly: 12 };
var DEFAULT_TEXT = { cam: 'Service charge (CAM)', utility: 'Utilities (flat fee)', other: 'Recurring charge' };
var MAX_PERIODS_PER_RUN = 12;
var CAM_DAY = 25;

function dateOnly(d) { return d ? (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10)) : null; }
function addDays(iso, n) { var d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function days(fromISO, toISO) { return Math.round((new Date(toISO + 'T00:00:00Z') - new Date(fromISO + 'T00:00:00Z')) / 86400000) + 1; }
function round2(n) { return Math.round(n * 100) / 100; }
function minDate(a, b) { return !a ? b : !b ? a : (a < b ? a : b); }
// Whole days from one date up to (not including) another.
function daysBetween(fromISO, toISO) { return Math.round((new Date(toISO + 'T00:00:00Z') - new Date(fromISO + 'T00:00:00Z')) / 86400000); }
function pad2(n) { return (n < 10 ? '0' : '') + n; }
// The cycle day on or after a date (the 25th of its month, or of the next).
function cycleOnOrAfter(iso, day) {
  var y = Number(iso.slice(0, 4)), m = Number(iso.slice(5, 7));
  if (Number(iso.slice(8, 10)) > day) { m += 1; if (m > 12) { m = 1; y += 1; } }
  return y + '-' + pad2(m) + '-' + pad2(day);
}
// The first invoice date of a charge covering from `from`: the next cycle day after it.
function firstCycleDate(from, day) {
  var d = cycleOnOrAfter(from, day);
  return d === from ? poki.addMonths(d, 1) : d;
}

// The period a charge bills from `start`, cut at `limit`, with its amount.
// A charge on a cycle (CAM) bills the period ending on `start` instead — its
// invoice date — from the cycle day before it.
function periodFor(charge, start, limit) {
  if (charge.cycle_day) return cyclePeriod(charge, start, limit);
  var fullEnd = addDays(poki.addMonths(start, FREQUENCIES[charge.frequency]), -1);
  var end = minDate(fullEnd, limit);
  var amount = Number(charge.amount);
  var part = end < fullEnd;
  if (part) amount = round2(amount * days(start, end) / days(start, fullEnd));
  return { start: start, end: end, amount: amount, part: part, daysUsed: days(start, end), daysFull: days(start, fullEnd), nextStart: addDays(fullEnd, 1) };
}
function cyclePeriod(charge, billDate, limit) {
  var months = FREQUENCIES[charge.frequency];
  var fullStart = poki.addMonths(billDate, -months);
  var from = dateOnly(charge.cycle_from) || dateOnly(charge.start_date);
  var start = from && from > fullStart ? from : fullStart;
  var cut = !!(limit && limit < billDate);
  var end = cut ? limit : billDate;
  var daysFull = daysBetween(fullStart, billDate);
  var daysUsed = daysBetween(start, cut ? addDays(limit, 1) : billDate);
  var amount = Number(charge.amount);
  var part = daysUsed < daysFull;
  if (part) amount = round2(amount * daysUsed / daysFull);
  return { start: start, end: end, amount: amount, part: part, daysUsed: daysUsed, daysFull: daysFull, nextStart: poki.addMonths(billDate, months) };
}

var LIST_SQL =
  'SELECT c.*, b.booking_no, b.status AS booking_status, b.start_date AS booking_start, b.end_date AS booking_end, ' + CURRENCY_SQL + ' AS currency, ' +
  '  u.code AS unit_code, pr.name AS property_name, cu.id AS customer_id, cu.name AS tenant_name, cu.phone AS tenant_phone, ' +
  '  (SELECT count(*) FROM poki_recurring_charge_runs r WHERE r.charge_id = c.id)::int AS periods_billed, ' +
  '  (SELECT COALESCE(sum(r.amount), 0) FROM poki_recurring_charge_runs r WHERE r.charge_id = c.id)::float AS billed_total, ' +
  '  lr.period_start AS last_period_start, lr.period_end AS last_period_end, li.id AS last_invoice_id, li.invoice_no AS last_invoice_no, li.status AS last_invoice_status, li.balance_due AS last_balance ' +
  'FROM poki_recurring_charges c JOIN poki_bookings b ON b.id = c.booking_id JOIN poki_units u ON u.id = b.unit_id ' +
  'JOIN poki_properties pr ON pr.id = u.property_id JOIN poki_tenants t ON t.id = b.tenant_id JOIN customers cu ON cu.id = t.customer_id ' +
  'LEFT JOIN LATERAL (SELECT * FROM poki_recurring_charge_runs r WHERE r.charge_id = c.id ORDER BY r.period_start DESC LIMIT 1) lr ON true ' +
  'LEFT JOIN invoices li ON li.id = lr.invoice_id ';

function rowToCharge(r) {
  return {
    id: r.id, bookingId: r.booking_id, bookingNo: r.booking_no, bookingStatus: r.booking_status, bookingEnd: dateOnly(r.booking_end),
    kind: r.kind, description: r.description, amount: Number(r.amount), currency: r.currency || 'GHS', frequency: r.frequency,
    startDate: dateOnly(r.start_date), endDate: dateOnly(r.end_date), nextDate: dateOnly(r.next_date), netDays: r.net_days, status: r.status,
    cycleDay: r.cycle_day || null, coveredFrom: dateOnly(r.cycle_from),
    unitCode: r.unit_code, propertyName: r.property_name, customerId: r.customer_id, tenantName: r.tenant_name, tenantPhone: r.tenant_phone || '',
    periodsBilled: r.periods_billed, billedTotal: Number(r.billed_total),
    lastPeriod: r.last_period_start ? { start: dateOnly(r.last_period_start), end: dateOnly(r.last_period_end) } : null,
    lastInvoice: r.last_invoice_id ? { id: r.last_invoice_id, invoiceNo: r.last_invoice_no, status: r.last_invoice_status, balanceDue: Number(r.last_balance) } : null,
    createdAt: r.created_at
  };
}

async function list(ctx) {
  poki.canRead(ctx);
  var res = await pool.query(LIST_SQL + 'ORDER BY (c.status = \'active\') DESC, c.next_date, cu.name');
  return res.rows.map(rowToCharge);
}
async function getOne(id) {
  var r = (await pool.query(LIST_SQL + 'WHERE c.id = $1', [id])).rows[0];
  if (!r) fail('notfound', 'Recurring charge not found.');
  return rowToCharge(r);
}

async function create(ctx, p) {
  poki.canManage(ctx);
  var booking = (await pool.query('SELECT * FROM poki_bookings WHERE id = $1', [p.bookingId])).rows[0];
  if (!booking) fail('invalid', 'Choose a booking.');
  if (['draft', 'active'].indexOf(booking.status) < 0) fail('conflict', 'That booking has ended, so there is nothing left to charge.');
  var kind = V.oneOf(p.kind || 'cam', KINDS, 'Kind');
  var frequency = V.oneOf(p.frequency || 'monthly', Object.keys(FREQUENCIES), 'How often');
  var description = p.description && String(p.description).trim() ? V.text(p.description, 'Description', 120) : DEFAULT_TEXT[kind];
  var amount = Number(p.amount);
  if (!isFinite(amount) || amount <= 0) fail('invalid', 'The amount must be more than zero.');
  var bookingStart = dateOnly(booking.start_date), bookingEnd = dateOnly(booking.end_date);
  var start = p.startDate ? V.date(p.startDate, 'First invoice date') : (todayISO() > bookingStart ? todayISO() : bookingStart);
  if (start > bookingEnd) fail('invalid', 'The first invoice date is after the booking ends (' + bookingEnd + ').');
  var end = p.endDate ? V.date(p.endDate, 'Last date') : null;
  if (end && end < start) fail('invalid', 'The last date must be after the first invoice date.');
  var netDays = p.netDays === undefined || p.netDays === '' ? 14 : Number(p.netDays);
  if (!Number.isInteger(netDays) || netDays < 0 || netDays > 90) fail('invalid', 'Days to pay must be a whole number from 0 to 90.');

  // CAM covers from `start` and is invoiced on the 25th after it.
  var cycleDay = kind === 'cam' ? CAM_DAY : null;
  var next = cycleDay ? firstCycleDate(start, cycleDay) : start;
  var row = (await pool.query(
    'INSERT INTO poki_recurring_charges (booking_id, kind, description, amount, frequency, start_date, end_date, next_date, net_days, created_by, cycle_day, cycle_from) ' +
    'VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id',
    [booking.id, kind, description, amount, frequency, start, end, next, netDays, ctx.employee ? ctx.employee.id : null, cycleDay, cycleDay ? start : null])).rows[0];
  await audit(pool, ctx, 'poki.recurring.create', 'poki_recurring_charge', row.id,
    'Set up ' + description + ' of ' + amount + ' ' + frequency + ' on booking ' + booking.booking_no + (cycleDay ? ', from ' + start + ', invoiced on the ' + cycleDay + 'th from ' + next : ', first invoice ' + start) + '.');
  return getOne(row.id);
}

// Amount, wording, days to pay, how often, the last date and the next
// invoice date can change; periods already billed stay as they were.
async function update(ctx, id, p) {
  poki.canManage(ctx);
  var c = (await pool.query('SELECT * FROM poki_recurring_charges WHERE id = $1', [id])).rows[0];
  if (!c) fail('notfound', 'Recurring charge not found.');
  if (c.status === 'ended') fail('conflict', 'This charge has ended. Set up a new one instead.');
  var amount = p.amount === undefined ? Number(c.amount) : Number(p.amount);
  if (!isFinite(amount) || amount <= 0) fail('invalid', 'The amount must be more than zero.');
  var description = p.description === undefined ? c.description : V.text(p.description, 'Description', 120);
  var frequency = p.frequency === undefined ? c.frequency : V.oneOf(p.frequency, Object.keys(FREQUENCIES), 'How often');
  var netDays = p.netDays === undefined ? c.net_days : Number(p.netDays);
  if (!Number.isInteger(netDays) || netDays < 0 || netDays > 90) fail('invalid', 'Days to pay must be a whole number from 0 to 90.');
  var next = p.nextDate === undefined ? dateOnly(c.next_date) : V.date(p.nextDate, 'Next invoice date');
  if (c.cycle_day && p.nextDate !== undefined) next = cycleOnOrAfter(next, c.cycle_day);
  var lastRun = (await pool.query('SELECT max(period_end) AS e FROM poki_recurring_charge_runs WHERE charge_id = $1', [id])).rows[0].e;
  if (lastRun && next <= dateOnly(lastRun)) fail('invalid', 'The next invoice date must be after the period already billed (to ' + dateOnly(lastRun) + ').');
  var end = p.endDate === undefined ? dateOnly(c.end_date) : (p.endDate ? V.date(p.endDate, 'Last date') : null);
  if (end && end < dateOnly(c.start_date)) fail('invalid', 'The last date must be after the first invoice date.');
  await pool.query('UPDATE poki_recurring_charges SET amount = $2, description = $3, frequency = $4, net_days = $5, next_date = $6, end_date = $7, updated_at = now() WHERE id = $1',
    [id, amount, description, frequency, netDays, next, end]);
  await audit(pool, ctx, 'poki.recurring.update', 'poki_recurring_charge', id, 'Changed ' + description + ': ' + amount + ' ' + frequency + ', next invoice ' + next + '.');
  return getOne(id);
}

// Pause stops billing; resuming skips the periods that passed while paused
// (they were not meant to be charged) and carries on from the next one.
// Ending is for good.
async function setStatus(ctx, id, status) {
  poki.canManage(ctx);
  status = V.oneOf(status, ['active', 'paused', 'ended'], 'Status');
  var c = (await pool.query('SELECT * FROM poki_recurring_charges WHERE id = $1', [id])).rows[0];
  if (!c) fail('notfound', 'Recurring charge not found.');
  if (c.status === 'ended' && status !== 'ended') fail('conflict', 'This charge has ended. Set up a new one instead.');
  var next = dateOnly(c.next_date);
  if (status === 'active' && c.status === 'paused') {
    var today = todayISO();
    var guard = 0;
    while (next < today && guard++ < 600) next = poki.addMonths(next, FREQUENCIES[c.frequency]);
  }
  await pool.query('UPDATE poki_recurring_charges SET status = $2, next_date = $3, updated_at = now() WHERE id = $1', [id, status, next]);
  await audit(pool, ctx, 'poki.recurring.' + status, 'poki_recurring_charge', id,
    (status === 'active' ? 'Resumed ' : status === 'paused' ? 'Paused ' : 'Ended ') + c.description + (status === 'active' ? ', next invoice ' + next : '') + '.');
  return getOne(id);
}

// Only a charge never billed can be deleted; one that has been is ended.
async function remove(ctx, id) {
  poki.canManage(ctx);
  var c = (await pool.query('SELECT * FROM poki_recurring_charges WHERE id = $1', [id])).rows[0];
  if (!c) fail('notfound', 'Recurring charge not found.');
  var billed = (await pool.query('SELECT 1 FROM poki_recurring_charge_runs WHERE charge_id = $1 LIMIT 1', [id])).rows[0];
  if (billed) fail('conflict', 'This charge has already been invoiced. End it instead, so its history stays.');
  await pool.query('DELETE FROM poki_recurring_charges WHERE id = $1', [id]);
  await audit(pool, ctx, 'poki.recurring.delete', 'poki_recurring_charge', id, 'Deleted ' + c.description + ' before it was ever billed.');
  return { ok: true };
}

// The periods of a charge to bill now: everything that has come due by
// asOf, or — early — just its next one, even if its date hasn't come. Cut at
// the charge's own end date or the booking's.
function periodsToBill(c, asOf, early) {
  var limit = minDate(dateOnly(c.end_date), dateOnly(c.booking_end));
  var next = dateOnly(c.next_date);
  var until = early ? next : asOf;
  var periods = [];
  // A period starts on its date; one on a cycle started a cycle before it.
  var startOf = function (d) { return c.cycle_day ? poki.addMonths(d, -FREQUENCIES[c.frequency]) : d; };
  while (next <= until && startOf(next) <= limit && periods.length < MAX_PERIODS_PER_RUN) {
    var per = periodFor(c, next, limit);
    periods.push(per);
    next = per.nextStart;
  }
  return { periods: periods, next: next, limit: limit, ended: startOf(next) > limit };
}

// Moves the charge's next date past what is being billed; past its last
// date it ends. True when it ended.
async function moveOn(client, c, plan) {
  if (plan.ended) {
    await client.query("UPDATE poki_recurring_charges SET status = 'ended', next_date = $2, updated_at = now() WHERE id = $1", [c.id, plan.next]);
    return true;
  }
  if (plan.periods.length) await client.query('UPDATE poki_recurring_charges SET next_date = $2, updated_at = now() WHERE id = $1', [c.id, plan.next]);
  return false;
}

// Claims each period (a period already billed is skipped) and returns its
// invoice lines; attachRuns() then points the claims at the invoice.
async function claimPeriods(client, ctx, ch, periods) {
  var lines = [], claimed = [];
  for (var pi = 0; pi < periods.length; pi++) {
    var pd = periods[pi];
    var got = (await client.query(
      'INSERT INTO poki_recurring_charge_runs (charge_id, period_start, period_end, amount, billed_by) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING charge_id',
      [ch.id, pd.start, pd.end, pd.amount, ctx.employee ? ctx.employee.id : null])).rows[0];
    if (!got) continue;
    claimed.push({ chargeId: ch.id, start: pd.start });
    lines.push({
      description: ch.description + ' — ' + ch.unit_code,
      notes: periodWorking(ch, pd, ch.currency),
      qty: 1, unitPrice: pd.amount, kind: ch.kind, netDays: ch.net_days, start: pd.start, end: pd.end
    });
  }
  return { lines: lines, claimed: claimed };
}
async function attachRuns(client, claimed, invoiceId) {
  for (var k = 0; k < claimed.length; k++) {
    await client.query('UPDATE poki_recurring_charge_runs SET invoice_id = $1 WHERE charge_id = $2 AND period_start = $3', [invoiceId, claimed[k].chargeId, claimed[k].start]);
  }
}

var DUE_SQL =
  'SELECT c.*, b.booking_no, b.status AS booking_status, b.end_date AS booking_end, ' + CURRENCY_SQL + ' AS currency, u.code AS unit_code, pr.name AS property_name, ' +
  '  t.customer_id, cu.name AS tenant_name ' +
  'FROM poki_recurring_charges c JOIN poki_bookings b ON b.id = c.booking_id JOIN poki_units u ON u.id = b.unit_id ' +
  'JOIN poki_properties pr ON pr.id = u.property_id JOIN poki_tenants t ON t.id = b.tenant_id JOIN customers cu ON cu.id = t.customer_id ';

// What a tenant's active charges would add to an invoice raised today,
// for "put this month's CAM on the same invoice" when billing meter
// readings. A charge that has come due bills what is due; one that hasn't
// offers its next period, early.
async function offerFor(bookingIds, asOf) {
  if (!bookingIds.length) return {};
  asOf = asOf || todayISO();
  var rows = (await pool.query(DUE_SQL + "WHERE c.booking_id = ANY($1::uuid[]) AND c.status = 'active' AND b.status = 'active' ORDER BY c.next_date, c.kind", [bookingIds])).rows;
  var out = {};
  rows.forEach(function (c) {
    var due = dateOnly(c.next_date) <= asOf;
    var plan = periodsToBill(c, asOf, !due);
    if (!plan.periods.length) return;
    (out[c.booking_id] = out[c.booking_id] || []).push({
      id: c.id, kind: c.kind, description: c.description, frequency: c.frequency, due: due, nextDate: dateOnly(c.next_date), currency: c.currency || 'GHS',
      periods: plan.periods.map(function (pd) { return { start: pd.start, end: pd.end, amount: pd.amount, part: pd.part }; }),
      amount: round2(plan.periods.reduce(function (t, pd) { return t + pd.amount; }, 0))
    });
  });
  return out;
}

// Bills the chosen charges of one booking inside someone else's invoice
// (the meter-readings bill): same periods as offerFor(), claimed so "Bill
// what is due" can't bill them again. Returns the lines and the claims.
async function billAlong(client, ctx, bookingId, chargeIds, asOf) {
  asOf = asOf || todayISO();
  var rows = (await client.query(DUE_SQL + "WHERE c.id = ANY($1::uuid[]) AND c.booking_id = $2 AND c.status = 'active' AND b.status = 'active' ORDER BY c.next_date FOR UPDATE OF c", [chargeIds, bookingId])).rows;
  if (rows.length !== chargeIds.length) fail('conflict', 'One of those recurring charges has changed — billed, paused or ended. Reload and try again.');
  var lines = [], claimed = [];
  for (var i = 0; i < rows.length; i++) {
    var c = rows[i];
    var plan = periodsToBill(c, asOf, dateOnly(c.next_date) > asOf);
    await moveOn(client, c, plan);
    var got = await claimPeriods(client, ctx, c, plan.periods);
    lines = lines.concat(got.lines);
    claimed = claimed.concat(got.claimed);
  }
  return { lines: lines, claimed: claimed };
}

// A bill cancelled (voided): the recurring periods on it are billable
// again — their claims go, and each charge's next date steps back to the
// first of them (an ended charge whose booking still runs picks up again).
async function release(client, invoiceId) {
  var runs = (await client.query(
    'DELETE FROM poki_recurring_charge_runs r USING poki_recurring_charges c WHERE r.invoice_id = $1 AND c.id = r.charge_id RETURNING r.charge_id, r.period_start, r.period_end, c.cycle_day', [invoiceId])).rows;
  var first = {};
  // A CAM's next date is the invoice date of its first period freed: the 25th it ends on.
  runs.forEach(function (r) {
    var d = r.cycle_day ? cycleOnOrAfter(dateOnly(r.period_end), r.cycle_day) : dateOnly(r.period_start);
    if (!first[r.charge_id] || d < first[r.charge_id]) first[r.charge_id] = d;
  });
  var ids = Object.keys(first);
  for (var i = 0; i < ids.length; i++) {
    await client.query(
      "UPDATE poki_recurring_charges c SET next_date = LEAST(c.next_date, $2::date), " +
      "  status = CASE WHEN c.status = 'ended' AND (SELECT status FROM poki_bookings WHERE id = c.booking_id) = 'active' THEN 'active' ELSE c.status END, updated_at = now() " +
      'WHERE c.id = $1', [ids[i], first[ids[i]]]);
  }
  return runs.length;
}

// Raises the invoices that have come due. opts.asOf (default today) is the
// billing date; opts.chargeId bills that one charge's next period now, even
// if its date hasn't come yet. Always a person's doing (ctx required).
async function run(ctx, opts) {
  opts = opts || {};
  if (!ctx) fail('forbidden', 'Recurring charges are billed by a person, never automatically.');
  poki.canManage(ctx);
  var asOf = opts.asOf ? V.date(opts.asOf, 'Date') : todayISO();
  var companyId = await poki.pokiCompanyId();
  var instructions = await billing.pokiPaymentInstructions();

  return withTransaction(async function (client) {
    var args = [asOf];
    var where = "c.status = 'active' AND c.next_date <= $1";
    if (opts.chargeId) { args = [opts.chargeId]; where = "c.id = $1 AND c.status = 'active'"; }
    var due = (await client.query(
      DUE_SQL + 'WHERE ' + where + ' ORDER BY b.id, c.next_date FOR UPDATE OF c', args)).rows;
    if (opts.chargeId && !due.length) fail('conflict', 'That charge is paused or has ended, so there is nothing to bill.');

    var byBooking = {};
    var ended = 0;
    for (var i = 0; i < due.length; i++) {
      var c = due[i];
      if (c.booking_status !== 'active') {
        // A booking that ended stops its charges; a draft one waits.
        if (['expired', 'terminated', 'renewed', 'moved'].indexOf(c.booking_status) >= 0) {
          await client.query("UPDATE poki_recurring_charges SET status = 'ended', updated_at = now() WHERE id = $1", [c.id]);
          ended++;
        }
        continue;
      }
      var plan = periodsToBill(c, asOf, !!opts.chargeId);
      // One invoice per booking and currency: a USD booking's CAM (GHS)
      // and a USD 'other' charge can't share a total.
      var key = c.booking_id + '|' + c.currency;
      if (plan.periods.length) (byBooking[key] = byBooking[key] || []).push({ charge: c, periods: plan.periods, next: plan.next });
      if (await moveOn(client, c, plan)) ended++;
    }

    var out = [];
    var bookingIds = Object.keys(byBooking);
    for (var bi = 0; bi < bookingIds.length; bi++) {
      var group = byBooking[bookingIds[bi]];
      var first = group[0].charge;
      var lines = [];
      var claimed = [];
      for (var gi = 0; gi < group.length; gi++) {
        var got = await claimPeriods(client, ctx, group[gi].charge, group[gi].periods);
        lines = lines.concat(got.lines);
        claimed = claimed.concat(got.claimed);
      }
      if (!lines.length) continue;
      var kinds = lines.map(function (l) { return l.kind; }).filter(function (k, i2, a) { return a.indexOf(k) === i2; });
      var docKind = kinds.length === 1 ? kinds[0] : 'other';
      var netDays = Math.min.apply(null, lines.map(function (l) { return l.netDays; }));
      var starts = group.map(function (g) { return g.periods.map(function (p2) { return p2.start; }); }).flat().sort();
      var ends = group.map(function (g) { return g.periods.map(function (p2) { return p2.end; }); }).flat().sort();
      var inv = await billing.insertPokiInvoice(client, {
        customerId: first.customer_id, companyId: companyId, docKind: docKind, bookingId: first.booking_id,
        periodStart: starts[0], periodEnd: ends[ends.length - 1],
        items: buildLineItems(lines.map(function (l) { return { description: l.description, notes: l.notes, qty: l.qty, unitPrice: l.unitPrice }; })),
        issuedAt: todayISO(), dueDate: addDays(todayISO(), netDays), currency: first.currency || 'GHS', instructions: instructions,
        notes: 'Recurring charges for ' + first.property_name + ' · ' + first.unit_code + ' (booking ' + first.booking_no + ').'
      });
      await attachRuns(client, claimed, inv.id);
      out.push({ invoiceId: inv.id, invoiceNo: inv.invoice_no, tenantName: first.tenant_name, bookingNo: first.booking_no, amount: Number(inv.grand_total), currency: inv.currency, lines: lines.length });
    }
    if (out.length || ended) {
      await audit(client, ctx, 'poki.recurring.bill', 'poki_recurring_charge', opts.chargeId || 'run',
        'Recurring charges billed: ' + out.length + ' invoice(s)' + (out.length ? ' (' + out.map(function (o) { return o.invoiceNo; }).join(', ') + ')' : '') + (ended ? '; ' + ended + ' charge(s) ended' : '') + '.');
    }
    return { invoices: out, ended: ended };
  });
}

// ── the service charge (CAM) of empty units ────────────────────────────
//
// A unit nobody was booked into for a whole CAM period (the 25th of one
// month to the 25th of the next) has its service charge billed to Poki
// itself (migration 0227, pokiBilling.ownCustomerId), so the cost is
// recorded as one Poki carries. Nothing goes out by itself: someone picks
// the month and the units, and the amount (it starts at the last service
// charge that unit had). Each unit's period is billed once
// (poki_empty_unit_charges); voiding or deleting its invoice frees it.

var BOOKED = "('active', 'expired', 'terminated', 'renewed', 'moved')";
function camPeriodOf(month) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(month || ''))) fail('invalid', 'Choose a month, like 2026-11.');
  var billDate = month + '-' + pad2(CAM_DAY);
  return { billDate: billDate, start: poki.addMonths(billDate, -1), end: billDate };
}

// GET /poki/empty-units/cam?month=YYYY-MM — the units empty for that
// month's CAM period, with what they'd be charged and whether it's billed.
async function emptyUnits(ctx, month) {
  poki.canRead(ctx);
  var companyId = await poki.pokiCompanyId();
  var per = camPeriodOf(month || todayISO().slice(0, 7));
  var rows = (await pool.query(
    'SELECT u.id, u.code, u.name, pr.name AS property_name, ' +
    '  (SELECT max(COALESCE(b.terminated_on, b.end_date)) FROM poki_bookings b WHERE b.unit_id = u.id AND b.status IN ' + BOOKED + ' AND b.start_date < $2) AS empty_since, ' +
    "  (SELECT c.amount FROM poki_recurring_charges c JOIN poki_bookings b ON b.id = c.booking_id WHERE b.unit_id = u.id AND c.kind = 'cam' ORDER BY c.created_at DESC LIMIT 1) AS last_cam, " +
    "  (SELECT json_build_object('id', i.id, 'invoiceNo', i.invoice_no, 'amount', e.amount, 'status', i.status) FROM poki_empty_unit_charges e JOIN invoices i ON i.id = e.invoice_id " +
    "     WHERE e.unit_id = u.id AND e.kind = 'cam' AND e.period_end = $3) AS billed " +
    'FROM poki_units u JOIN poki_properties pr ON pr.id = u.property_id ' +
    "WHERE pr.company_id = $1 AND pr.status = 'active' AND u.active " +
    '  AND NOT EXISTS (SELECT 1 FROM poki_bookings b WHERE b.unit_id = u.id AND b.status IN ' + BOOKED +
    '    AND b.start_date < $3 AND COALESCE(b.terminated_on, b.end_date) > $2) ' +
    'ORDER BY pr.name, u.code', [companyId, per.start, per.end])).rows;
  return {
    month: per.billDate.slice(0, 7), billDate: per.billDate, periodStart: per.start, periodEnd: per.end,
    units: rows.map(function (r) {
      return {
        unitId: r.id, unitCode: r.code, unitName: r.name || '', propertyName: r.property_name,
        emptySince: r.empty_since ? dateOnly(r.empty_since) : null,
        amount: r.billed ? Number(r.billed.amount) : r.last_cam === null || r.last_cam === undefined ? null : Number(r.last_cam),
        billed: r.billed ? { invoiceId: r.billed.id, invoiceNo: r.billed.invoiceNo } : null
      };
    })
  };
}

// POST /poki/empty-units/cam { month, units: [{ unitId, amount }] } — one
// invoice per unit, to Poki itself.
async function billEmptyUnits(ctx, body) {
  poki.canManage(ctx);
  body = body || {};
  var per = camPeriodOf(body.month);
  var asked = Array.isArray(body.units) ? body.units : [];
  if (!asked.length) fail('invalid', 'Tick the empty units to bill.');
  var empty = await emptyUnits(ctx, per.billDate.slice(0, 7));
  var byId = {};
  empty.units.forEach(function (u) { byId[u.unitId] = u; });
  var chosen = asked.map(function (a) {
    var u = byId[a && a.unitId];
    if (!u) fail('conflict', 'One of those units had someone booked in it for that period, or is not a Poki unit. Reload and try again.');
    if (u.billed) fail('conflict', u.unitCode + '\'s service charge for that period is already on ' + u.billed.invoiceNo + '.');
    var amount = round2(Number(a.amount));
    if (!(amount > 0) || amount > 1e7) fail('invalid', 'Give ' + u.unitCode + '\'s service charge (more than 0).');
    return { unit: u, amount: amount };
  });
  var instructions = await billing.pokiPaymentInstructions();
  var companyId = await poki.pokiCompanyId();
  var out = await withTransaction(async function (client) {
    var own = await billing.ownCustomerId(client);
    var made = [];
    for (var i = 0; i < chosen.length; i++) {
      var c = chosen[i], u = c.unit;
      var inv = await billing.insertPokiInvoice(client, {
        customerId: own, companyId: companyId, docKind: 'cam', unitId: u.unitId, periodStart: per.start, periodEnd: per.end,
        items: buildLineItems([{
          description: DEFAULT_TEXT.cam + ' — ' + u.unitCode + ' (empty unit)',
          notes: per.start + ' – ' + per.end + ' · ' + u.propertyName + '\nNobody was booked into the unit for this period: a cost Poki carries.',
          qty: 1, unit: 'each', unitPrice: c.amount
        }]),
        issuedAt: todayISO(), dueDate: billing.dueDateFor(todayISO(), 14), currency: 'GHS', instructions: instructions,
        notes: 'Service charge (CAM) for ' + u.propertyName + ' · ' + u.unitCode + ', an empty unit: a cost Poki carries.'
      });
      try {
        await client.query('INSERT INTO poki_empty_unit_charges (unit_id, kind, period_start, period_end, amount, invoice_id) VALUES ($1, \'cam\', $2, $3, $4, $5)',
          [u.unitId, per.start, per.end, c.amount, inv.id]);
      } catch (e) {
        if (e.code === '23505') fail('conflict', u.unitCode + '\'s service charge for that period was billed a moment ago. Reload to see it.');
        throw e;
      }
      made.push({ invoiceId: inv.id, invoiceNo: inv.invoice_no, unitCode: u.unitCode, amount: Number(inv.grand_total) });
    }
    await audit(client, ctx, 'poki.cam.empty_units', 'invoice', made[0].invoiceId, 'Billed the service charge (CAM) of ' + made.length + ' empty unit(s) for ' +
      per.start + ' – ' + per.end + ' to Poki: ' + made.map(function (m) { return m.unitCode + ' ' + m.invoiceNo; }).join(', ') + '.');
    return made;
  });
  return { created: out.length, invoices: out, periodStart: per.start, periodEnd: per.end };
}

module.exports = { emptyUnits: emptyUnits, billEmptyUnits: billEmptyUnits, CAM_DAY: CAM_DAY, cycleOnOrAfter: cycleOnOrAfter, GHS_KINDS: GHS_KINDS, CURRENCY_SQL: CURRENCY_SQL, list: list, create: create, update: update, setStatus: setStatus, remove: remove, run: run, periodFor: periodFor,
  offerFor: offerFor, billAlong: billAlong, attachRuns: attachRuns, release: release };
