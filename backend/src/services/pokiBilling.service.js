var { pool, withTransaction } = require('../db/pool');
var { fail } = require('../utils/errors');
var { V } = require('../utils/validate');
var { audit } = require('../utils/audit');
var { buildLineItems, computeDocTotals, nextDocNumber, todayISO, insertLineItems } = require('../utils/documents');
var poki = require('./poki.service');
var W = require('../utils/workings');

// Poki's billing: rent runs, utility bills, maintenance recharges and booking
// agreements.
//
// Every document this produces is an ordinary row in `invoices`, tagged with
// company_id = Poki and doc_kind = rent|utility|deposit|maintenance
// (migration 0056). That's deliberate: payments, receipts, share links, the
// printable preview and the arrears maths all already exist there and are in
// production use. A rent invoice is not a different KIND of thing from a
// sales invoice — it's the same thing with a period and a booking attached.
//
// Empty units (migration 0227): a unit with nobody in it is billed to Poki
// itself — its meter readings, its share of a shared building bill and its
// service charge (CAM) — on Poki's own customer record (ownCustomerId), so
// the cost is recorded as one Poki carries. Such a bill names its unit
// (invoices.poki_unit_id) and stays out of what tenants owe (arrears).

var addMonths = poki.addMonths;

function num(v, fallback) {
  var n = Number(v);
  return isFinite(n) ? n : (fallback || 0);
}
function money(n) { return Math.round(Number(n) * 100) / 100; }
function addDays(iso, n) {
  var d = new Date(String(iso).slice(0, 10) + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function daysInclusive(fromISO, toISO) {
  return Math.round(
    (new Date(toISO + 'T00:00:00Z').getTime() - new Date(fromISO + 'T00:00:00Z').getTime()) / 86400000
  ) + 1;
}


// Utility charges are the only thing still invoiced after the fact — rent is
// paid up front with the booking — so they get a plain net term from the day
// they are raised rather than a day-of-month tied to the booking. The
// booking's payment_day went away with the recurring model; there is no
// longer a "rent day" for a utility bill to align to.
var UTILITY_NET_DAYS = 14;

// Utilities are billed in cedis, whatever currency the booking is in: the
// meter rates and the ECG / Ghana Water bills behind them are in GHS. (A
// USD booking's meter bill once went out as "USD 519.84" for GHS 519.84.)
var UTILITY_CURRENCY = 'GHS';

function dueDateFor(issuedISO, netDays) {
  var days = Number(netDays);
  return addDays(String(issuedISO).slice(0, 10), days > 0 ? days : UTILITY_NET_DAYS);
}

async function commercialSettings() {
  var res = await pool.query('SELECT commercial FROM settings WHERE id = 1');
  return res.rows[0].commercial;
}

// Poki bills under its own letterhead and bank details; falls back to the
// group's commercial settings where the company row hasn't been filled in.
async function pokiPaymentInstructions() {
  var companyId = await poki.pokiCompanyId();
  var res = await pool.query('SELECT payment_details, invoice_footer FROM companies WHERE id = $1', [companyId]);
  var row = res.rows[0] || {};
  if (row.payment_details && row.payment_details.instructions) return row.payment_details.instructions;
  var commercial = await commercialSettings();
  return commercial.paymentDetails.instructions || '';
}

// Shared invoice writer for every Poki document kind. Mirrors
// invoices.service.js's createManual, with the rent-specific columns set.
async function insertPokiInvoice(client, opts) {
  var totals = computeDocTotals(opts.items, null, 0);
  var invoiceNo = await nextDocNumber(client, 'invoice');
  var res = await client.query(
    'INSERT INTO invoices (invoice_no, customer_id, company_id, doc_kind, poki_booking_id, period_start, period_end, ' +
    'subtotal, discount_total, tax_total, grand_total, amount_paid, balance_due, status, issued_at, due_date, ' +
    'bank_instructions, currency, notes, terms, poki_unit_id, poki_master_bill_id) ' +
    "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,0,$11,'unpaid',$12,$13,$14,$15,$16,$17,$18,$19) RETURNING *",
    [
      invoiceNo, opts.customerId, opts.companyId, opts.docKind, opts.bookingId || null,
      opts.periodStart || null, opts.periodEnd || null,
      totals.subtotal, totals.discountTotal, totals.taxTotal, totals.grandTotal,
      opts.issuedAt || todayISO(), opts.dueDate, opts.instructions || '', opts.currency || 'GHS',
      opts.notes || '', opts.terms || '', opts.unitId || null, opts.masterBillId || null
    ]
  );
  await insertLineItems(client, 'invoice', res.rows[0].id, opts.items);
  return res.rows[0];
}

// Poki's own customer record, for bills of empty units: made the first time,
// named after the company, and kept on the company (own_customer_id).
async function ownCustomerId(client) {
  var db = client || pool;
  var companyId = await poki.pokiCompanyId(db);
  var co = (await db.query('SELECT c.name, c.own_customer_id, cu.id AS live FROM companies c LEFT JOIN customers cu ON cu.id = c.own_customer_id WHERE c.id = $1' + (client ? ' FOR UPDATE OF c' : ''), [companyId])).rows[0];
  if (co.live) return co.live;
  if (!client) return withTransaction(function (c) { return ownCustomerId(c); });
  var made = (await db.query(
    "INSERT INTO customers (name, category, status, notes, preferred_currency) VALUES ($1, 'active', 'active', $2, 'GHS') RETURNING id",
    [co.name, 'Poki\'s own account: bills for empty units (their utilities, shared building bills and service charge) are raised to it, as costs Poki carries.'])).rows[0].id;
  await db.query('UPDATE companies SET own_customer_id = $2 WHERE id = $1', [companyId, made]);
  return made;
}
// The own customer's id if there is one yet (no record made), for reading.
async function ownCustomerIdIfAny() {
  var r = (await pool.query('SELECT own_customer_id FROM companies WHERE code = $1', ['PKI'])).rows[0];
  return r ? r.own_customer_id : null;
}

// ── rent ────────────────────────────────────────────────────────────────

// Which active bookings are due to be billed as at a given date. A booking is
// due when its next_invoice_on has arrived (or passed) and that period
// still starts within the booking term — so a booking doesn't keep generating
// invoices past its own end date.
// The rent run used to live here: a sweep that walked every active lease,
// raised whichever periodic rent invoice had come due, pro-rated a final
// part-period and advanced next_invoice_on. Rent does not recur any more —
// a booking is paid for up front, and its single invoice is raised when the
// booking is made (poki.service.js) — so there is nothing periodic left to
// sweep. Utilities below still are periodic, and still are.

function rowToMeter(r) {
  return {
    id: r.id, unitId: r.unit_id, unitCode: r.unit_code, propertyName: r.property_name,
    utilityType: r.utility_type, meterNumber: r.meter_number, measureUnit: r.measure_unit,
    rate: Number(r.rate), active: r.active, notes: r.notes,
    lastReading: r.last_reading != null ? Number(r.last_reading) : 0,
    lastReadOn: r.last_read_on || null
  };
}

var METER_SELECT =
  'SELECT m.*, u.code AS unit_code, p.name AS property_name, ' +
  '  (SELECT current_reading FROM poki_meter_readings r WHERE r.meter_id = m.id ORDER BY r.period_end DESC LIMIT 1) AS last_reading, ' +
  '  (SELECT period_end FROM poki_meter_readings r WHERE r.meter_id = m.id ORDER BY r.period_end DESC LIMIT 1) AS last_read_on ' +
  'FROM poki_meters m JOIN poki_units u ON u.id = m.unit_id JOIN poki_properties p ON p.id = u.property_id ';

async function listMeters(ctx, filters) {
  poki.canRead(ctx);
  var companyId = await poki.pokiCompanyId();
  var params = [companyId];
  var sql = METER_SELECT + 'WHERE p.company_id = $1';
  if (filters && filters.unitId) {
    params.push(filters.unitId);
    sql += ' AND m.unit_id = $' + params.length;
  }
  sql += ' ORDER BY p.name, u.code, m.utility_type';
  var res = await pool.query(sql, params);
  return res.rows.map(rowToMeter);
}

async function createMeter(ctx, p) {
  poki.canManage(ctx);
  var unit = await pool.query('SELECT id FROM poki_units WHERE id = $1', [p.unitId]);
  if (!unit.rows[0]) fail('invalid', 'Choose a unit.');
  var res = await pool.query(
    'INSERT INTO poki_meters (unit_id, utility_type, meter_number, measure_unit, rate, notes) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
    [
      p.unitId,
      V.oneOf(p.utilityType || 'electricity', ['electricity', 'water', 'gas', 'other'], 'Utility type'),
      (p.meterNumber || '').trim(), (p.measureUnit || 'kWh').trim(), num(p.rate), (p.notes || '').trim()
    ]
  );
  await audit(pool, ctx, 'poki.meter.create', 'poki_meter', res.rows[0].id, 'Added a utility meter.');
  var full = await pool.query(METER_SELECT + 'WHERE m.id = $1', [res.rows[0].id]);
  return rowToMeter(full.rows[0]);
}

async function updateMeter(ctx, id, p) {
  poki.canManage(ctx);
  var cur = await pool.query('SELECT * FROM poki_meters WHERE id = $1', [id]);
  if (!cur.rows[0]) fail('notfound', 'Meter not found.');
  var m = cur.rows[0];
  await pool.query(
    'UPDATE poki_meters SET utility_type = $1, meter_number = $2, measure_unit = $3, rate = $4, active = $5, notes = $6, updated_at = now() WHERE id = $7',
    [
      p.utilityType !== undefined ? V.oneOf(p.utilityType, ['electricity', 'water', 'gas', 'other'], 'Utility type') : m.utility_type,
      p.meterNumber !== undefined ? (p.meterNumber || '').trim() : m.meter_number,
      p.measureUnit !== undefined ? (p.measureUnit || '').trim() : m.measure_unit,
      p.rate !== undefined ? num(p.rate) : m.rate,
      p.active !== undefined ? !!p.active : m.active,
      p.notes !== undefined ? (p.notes || '').trim() : m.notes,
      id
    ]
  );
  var full = await pool.query(METER_SELECT + 'WHERE m.id = $1', [id]);
  return rowToMeter(full.rows[0]);
}

function rowToReading(r) {
  return {
    id: r.id, meterId: r.meter_id, unitCode: r.unit_code, propertyName: r.property_name,
    utilityType: r.utility_type, measureUnit: r.measure_unit,
    periodStart: r.period_start, periodEnd: r.period_end,
    previousReading: Number(r.previous_reading), currentReading: Number(r.current_reading),
    consumption: Number(r.consumption), rate: Number(r.rate), amount: Number(r.amount),
    invoiceId: r.invoice_id, invoiceNo: r.invoice_no || null, readOn: r.read_on, notes: r.notes,
    hasPhoto: !!(r.photo && r.photo.key), photoAt: r.photo && r.photo.at ? r.photo.at : null
  };
}

async function listReadings(ctx, filters) {
  poki.canRead(ctx);
  var companyId = await poki.pokiCompanyId();
  var params = [companyId];
  var sql =
    'SELECT r.*, m.utility_type, m.measure_unit, u.code AS unit_code, p.name AS property_name, i.invoice_no ' +
    'FROM poki_meter_readings r JOIN poki_meters m ON m.id = r.meter_id ' +
    'JOIN poki_units u ON u.id = m.unit_id JOIN poki_properties p ON p.id = u.property_id ' +
    'LEFT JOIN invoices i ON i.id = r.invoice_id WHERE p.company_id = $1';
  if (filters && filters.unbilledOnly) sql += ' AND r.invoice_id IS NULL';
  if (filters && filters.meterId) {
    params.push(filters.meterId);
    sql += ' AND r.meter_id = $' + params.length;
  }
  sql += ' ORDER BY r.period_end DESC, p.name, u.code';
  var res = await pool.query(sql, params);
  return res.rows.map(rowToReading);
}

// Consumption and amount are computed and stored, not derived on read: the
// tariff can change, and a reading already taken must keep the cost it was
// taken at (same snapshot principle as line-item pricing).
async function recordReading(ctx, p) {
  poki.canManage(ctx);
  var meter = await pool.query(METER_SELECT + 'WHERE m.id = $1', [p.meterId]);
  if (!meter.rows[0]) fail('invalid', 'Choose a meter.');
  var m = meter.rows[0];

  var periodStart = V.date(p.periodStart, 'Period start');
  var periodEnd = V.date(p.periodEnd, 'Period end');
  if (periodEnd < periodStart) fail('invalid', 'The period end cannot be before the period start.');

  var previous = p.previousReading !== undefined ? num(p.previousReading) : Number(m.last_reading || 0);
  var current = num(p.currentReading);
  if (current < previous) {
    fail('invalid', 'The current reading (' + current + ') is lower than the previous one (' + previous +
      '). Check the reading, or record a meter replacement first.');
  }
  var consumption = money(current - previous);
  var rate = p.rate !== undefined ? num(p.rate) : Number(m.rate);
  var amount = money(consumption * rate);
  var photo = p.photo ? await meterPhoto(p.photo, m, periodEnd) : null;

  var res = await pool.query(
    'INSERT INTO poki_meter_readings (meter_id, period_start, period_end, previous_reading, current_reading, consumption, rate, amount, read_on, read_by, notes, photo) ' +
    'VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id',
    [p.meterId, periodStart, periodEnd, previous, current, consumption, rate, amount,
      p.readOn || todayISO(), ctx.employee ? ctx.employee.id : null, (p.notes || '').trim(), photo ? JSON.stringify(photo) : null]
  );
  await audit(pool, ctx, 'poki.reading.record', 'poki_meter_reading', res.rows[0].id,
    'Recorded ' + m.utility_type + ' reading for ' + m.unit_code + ': ' + consumption + ' ' + m.measure_unit + '.');

  var full = await pool.query(
    'SELECT r.*, m.utility_type, m.measure_unit, u.code AS unit_code, p.name AS property_name, NULL AS invoice_no ' +
    'FROM poki_meter_readings r JOIN poki_meters m ON m.id = r.meter_id ' +
    'JOIN poki_units u ON u.id = m.unit_id JOIN poki_properties p ON p.id = u.property_id WHERE r.id = $1',
    [res.rows[0].id]
  );
  return rowToReading(full.rows[0]);
}

// The photo of the meter taken with a reading (sent as a data URL, shrunk
// by the browser first): kept in the file store as the proof of the figure.
async function meterPhoto(dataUrl, m, periodEnd) {
  var name = 'meter-' + String(m.unit_code || 'unit').replace(/[^A-Za-z0-9-]+/g, '-') + '-' + m.utility_type + '-' + periodEnd;
  var ph = await require('./restaurantCashOffice.service').photoFrom(dataUrl, name);
  return { key: ph.key, type: ph.type, at: new Date().toISOString() };
}

// PUT /api/poki/readings/:id/photo { photo } — a photo added to a reading
// afterwards, or a better one; { photo: null } takes it off. A billed
// reading can take one too: the photo backs the figure, it changes no money.
async function setReadingPhoto(ctx, id, p) {
  poki.canManage(ctx);
  var companyId = await poki.pokiCompanyId();
  var r = (await pool.query(
    'SELECT r.id, r.period_end, r.photo, m.utility_type, u.code AS unit_code FROM poki_meter_readings r JOIN poki_meters m ON m.id = r.meter_id ' +
    'JOIN poki_units u ON u.id = m.unit_id JOIN poki_properties pr ON pr.id = u.property_id WHERE r.id = $1 AND pr.company_id = $2', [id, companyId])).rows[0];
  if (!r) fail('notfound', 'Reading not found.');
  var photo = p && p.photo ? await meterPhoto(p.photo, r, r.period_end) : null;
  await pool.query('UPDATE poki_meter_readings SET photo = $1 WHERE id = $2', [photo ? JSON.stringify(photo) : null, id]);
  await audit(pool, ctx, photo ? 'poki.reading.photo' : 'poki.reading.photo_remove', 'poki_meter_reading', id,
    (photo ? (r.photo ? 'Replaced' : 'Added') + ' the meter photo on the ' : 'Took the meter photo off the ') + r.utility_type + ' reading for ' + r.unit_code + '.');
  var rows = await listReadings(ctx, {});
  return rows.find(function (x) { return x.id === id; });
}

// GET /api/poki/readings/:id/photo — the meter photo, for staff who can see
// the property billing.
async function readingPhoto(ctx, id) {
  poki.canRead(ctx);
  var companyId = await poki.pokiCompanyId();
  var r = (await pool.query(
    'SELECT r.photo, r.period_end, m.utility_type, u.code AS unit_code FROM poki_meter_readings r JOIN poki_meters m ON m.id = r.meter_id ' +
    'JOIN poki_units u ON u.id = m.unit_id JOIN poki_properties pr ON pr.id = u.property_id WHERE r.id = $1 AND pr.company_id = $2', [id, companyId])).rows[0];
  if (!r || !r.photo || !r.photo.key) fail('notfound', 'No photo on this reading.');
  return { key: r.photo.key, name: 'meter-' + r.unit_code + '-' + r.utility_type + (r.photo.type === 'image/png' ? '.png' : r.photo.type === 'image/webp' ? '.webp' : '.jpg') };
}

// A reading entered by mistake: deleted, as long as it hasn't been billed
// (cancel its bill first — voiding the invoice puts its readings back).
// The meter's last reading is worked out from what is left.
async function deleteReading(ctx, id) {
  poki.canManage(ctx);
  var companyId = await poki.pokiCompanyId();
  var r = (await pool.query(
    'SELECT r.*, m.utility_type, u.code AS unit_code, i.invoice_no, i.status AS invoice_status FROM poki_meter_readings r JOIN poki_meters m ON m.id = r.meter_id ' +
    'JOIN poki_units u ON u.id = m.unit_id JOIN poki_properties p ON p.id = u.property_id LEFT JOIN invoices i ON i.id = r.invoice_id ' +
    'WHERE r.id = $1 AND p.company_id = $2', [id, companyId])).rows[0];
  if (!r) fail('notfound', 'Reading not found.');
  // On a bill that has since been voided, it isn't billed any more.
  if (r.invoice_id && r.invoice_status !== 'void') fail('conflict', 'This reading is on invoice ' + r.invoice_no + '. Void that invoice first; its readings then go back to not billed.');
  await pool.query("DELETE FROM poki_meter_readings r WHERE r.id = $1 AND (r.invoice_id IS NULL OR (SELECT status FROM invoices WHERE id = r.invoice_id) = 'void')", [id]);
  await audit(pool, ctx, 'poki.reading.delete', 'poki_meter_reading', id,
    'Deleted the ' + r.utility_type + ' reading for ' + r.unit_code + ' (' + Number(r.previous_reading) + ' to ' + Number(r.current_reading) + ').');
  return { ok: true };
}

// A bill cancelled (voided): its readings go back to not billed, so they
// can be billed again or deleted.
async function releaseReadings(client, invoiceId) {
  return (await client.query('UPDATE poki_meter_readings SET invoice_id = NULL WHERE invoice_id = $1', [invoiceId])).rowCount;
}

// The ticked readings with who they'd bill: the tenant of the unit's active
// booking; on an empty unit, Poki itself (its own account), so the usage
// is recorded as a cost Poki carries rather than left out.
var READINGS_TO_BILL =
  'SELECT r.*, m.utility_type, m.measure_unit, m.meter_number, u.code AS unit_code, u.id AS unit_id, pr.name AS property_name, ' +
  '       l.id AS booking_id, l.booking_no, l.currency, c.id AS customer_id, c.name AS tenant_name, c.phone AS tenant_phone, c.email AS tenant_email ' +
  'FROM poki_meter_readings r ' +
  'JOIN poki_meters m ON m.id = r.meter_id ' +
  'JOIN poki_units u ON u.id = m.unit_id ' +
  'JOIN poki_properties pr ON pr.id = u.property_id ' +
  "LEFT JOIN poki_bookings l ON l.unit_id = u.id AND l.status = 'active' " +
  'LEFT JOIN poki_tenants t ON t.id = l.tenant_id ' +
  'LEFT JOIN customers c ON c.id = t.customer_id ' +
  'WHERE r.id = ANY($1::uuid[]) AND r.invoice_id IS NULL AND pr.company_id = $2 ';

// One group per tenant's booking, and one per empty unit ('unit:<id>').
function groupByBooking(rows) {
  var byBooking = {}, order = [], skipped = [];
  rows.forEach(function (r) {
    var key = r.booking_id || 'unit:' + r.unit_id;
    if (!byBooking[key]) { byBooking[key] = []; order.push(key); }
    byBooking[key].push(r);
  });
  return { byBooking: byBooking, order: order, skipped: skipped };
}
function isEmptyGroup(key) { return String(key).indexOf('unit:') === 0; }

function readingLine(r) {
  return {
    description: r.utility_type.charAt(0).toUpperCase() + r.utility_type.slice(1) + ' — ' + r.unit_code,
    notes: W.meterWorking(r, UTILITY_CURRENCY),
    qty: Number(r.consumption), unit: r.measure_unit, unitPrice: Number(r.rate)
  };
}
function dateOnly(d) { return d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10); }

// Before billing: one invoice per tenant, what goes on it, and the
// tenant's recurring charges (the month's CAM…) that could go on the same
// invoice. Nothing is written.
async function previewReadingsBill(ctx, p) {
  poki.canManage(ctx);
  var companyId = await poki.pokiCompanyId();
  var ids = (p && Array.isArray(p.readingIds)) ? p.readingIds : [];
  if (!ids.length) fail('invalid', 'Select at least one reading to bill.');
  var rows = (await pool.query(READINGS_TO_BILL + 'ORDER BY u.code, m.utility_type', [ids, companyId])).rows;
  if (!rows.length) fail('conflict', 'Those readings have already been billed, or no longer exist.');
  var g = groupByBooking(rows);
  var offers = await require('./pokiRecurring.service').offerFor(g.order.filter(function (k) { return !isEmptyGroup(k); }));
  var pokiName = (await pool.query('SELECT name FROM companies WHERE code = $1', ['PKI'])).rows[0].name;
  return {
    groups: g.order.map(function (bid) {
      var rs = g.byBooking[bid], first = rs[0], empty = isEmptyGroup(bid);
      return {
        bookingId: empty ? null : bid, emptyUnit: empty, unitId: first.unit_id,
        bookingNo: first.booking_no, tenantName: empty ? pokiName : first.tenant_name, phone: empty ? '' : first.tenant_phone || '', email: empty ? '' : first.tenant_email || '',
        propertyName: first.property_name, unitCode: first.unit_code, currency: UTILITY_CURRENCY,
        readings: rs.map(function (r) {
          return { id: r.id, utilityType: r.utility_type, unitCode: r.unit_code, consumption: Number(r.consumption), measureUnit: r.measure_unit,
            periodStart: dateOnly(r.period_start), periodEnd: dateOnly(r.period_end), amount: Number(r.amount) };
        }),
        // CAM and flat utility fees are in GHS; an 'other' charge of a
        // USD booking is in USD and can't share the cedi utility bill.
        charges: (offers[bid] || []).filter(function (c) { return c.currency === UTILITY_CURRENCY; }),
        chargesInOtherCurrency: (offers[bid] || []).filter(function (c) { return c.currency !== UTILITY_CURRENCY; }).map(function (c) { return { description: c.description, currency: c.currency }; })
      };
    }),
    skippedUnits: g.skipped
  };
}

// Bills the ticked readings, one invoice per tenant (booking). chargeIds:
// the tenant's recurring charges (CAM, flat fees) to put on the same
// invoice — what has come due, or the next period early — so a tenant gets
// one bill for the month instead of two.
async function billReadings(ctx, p) {
  poki.canManage(ctx);
  var companyId = await poki.pokiCompanyId();
  var ids = (p && Array.isArray(p.readingIds)) ? p.readingIds : [];
  if (!ids.length) fail('invalid', 'Select at least one reading to bill.');
  var chargeIds = (p && Array.isArray(p.chargeIds)) ? p.chargeIds.filter(Boolean) : [];
  var recurring = require('./pokiRecurring.service');

  var instructions = await pokiPaymentInstructions();

  var result = await withTransaction(async function (client) {
    var res = await client.query(READINGS_TO_BILL + 'ORDER BY u.code, m.utility_type FOR UPDATE OF r', [ids, companyId]);
    if (!res.rows.length) fail('conflict', 'Those readings have already been billed, or no longer exist.');
    var g = groupByBooking(res.rows);

    var chargeBooking = {};
    if (chargeIds.length) {
      var chargeCurrency = {};
      (await client.query('SELECT c.id, c.booking_id, ' + recurring.CURRENCY_SQL + ' AS currency FROM poki_recurring_charges c JOIN poki_bookings b ON b.id = c.booking_id WHERE c.id = ANY($1::uuid[])', [chargeIds])).rows
        .forEach(function (c) { chargeBooking[c.id] = c.booking_id; chargeCurrency[c.id] = c.currency || 'GHS'; });
      chargeIds.forEach(function (id) {
        if (!chargeBooking[id] || !g.byBooking[chargeBooking[id]]) fail('invalid', 'A recurring charge can only go on its own tenant\'s invoice. Reload and try again.');
        if (chargeCurrency[id] !== UTILITY_CURRENCY) fail('invalid', 'That recurring charge is in ' + chargeCurrency[id] + ', and utilities are billed in ' + UTILITY_CURRENCY + '. Bill it on its own invoice.');
      });
    }

    var out = [];
    var own = g.order.some(isEmptyGroup) ? await ownCustomerId(client) : null;
    for (var i = 0; i < g.order.length; i++) {
      var bid = g.order[i];
      var rows = g.byBooking[bid];
      var first = rows[0];
      var empty = isEmptyGroup(bid);
      var items = rows.map(readingLine);
      var starts = rows.map(function (r) { return dateOnly(r.period_start); });
      var ends = rows.map(function (r) { return dateOnly(r.period_end); });
      var netDays = UTILITY_NET_DAYS;
      var kinds = ['utility'];

      var mine = chargeIds.filter(function (id) { return chargeBooking[id] === bid; });
      var along = mine.length ? await recurring.billAlong(client, ctx, bid, mine) : { lines: [], claimed: [] };
      along.lines.forEach(function (l) {
        items.push({ description: l.description, notes: l.notes, qty: l.qty, unitPrice: l.unitPrice });
        starts.push(l.start); ends.push(l.end);
        netDays = Math.min(netDays, l.netDays);
        if (kinds.indexOf(l.kind) < 0) kinds.push(l.kind);
      });
      starts.sort(); ends.sort();

      var inv = await insertPokiInvoice(client, {
        customerId: empty ? own : first.customer_id, companyId: companyId, docKind: kinds.length === 1 ? 'utility' : 'other', bookingId: empty ? null : bid,
        unitId: first.unit_id, periodStart: starts[0], periodEnd: ends[ends.length - 1],
        items: buildLineItems(items), dueDate: dueDateFor(todayISO(), netDays),
        currency: UTILITY_CURRENCY, instructions: instructions,
        notes: (along.lines.length ? 'Utilities and charges for ' : 'Utility charges for ') + first.property_name + ' · ' + first.unit_code +
          (empty ? ' (empty unit: a cost Poki carries).' : '.')
      });
      for (var j = 0; j < rows.length; j++) {
        await client.query('UPDATE poki_meter_readings SET invoice_id = $1 WHERE id = $2', [inv.id, rows[j].id]);
      }
      await recurring.attachRuns(client, along.claimed, inv.id);
      out.push({ invoiceId: inv.id, invoiceNo: inv.invoice_no, tenantName: empty ? null : first.tenant_name, emptyUnit: empty, unitCode: first.unit_code, amount: Number(inv.grand_total), currency: inv.currency, lines: items.length, charges: along.lines.length });
    }
    await audit(client, ctx, 'poki.utility.bill', 'invoice', out[0].invoiceId, 'Billed utilities: ' + out.length + ' invoice(s)' +
      (chargeIds.length ? ', with ' + chargeIds.length + ' recurring charge(s) on the same invoice' : '') + '.');
    return { invoices: out, skippedUnits: g.skipped };
  });

  return { created: result.invoices.length, invoices: result.invoices, skippedUnits: result.skippedUnits };
}

// ── utilities: master bills (apportioned mode) ──────────────────────────

async function listMasterBills(ctx) {
  poki.canRead(ctx);
  var companyId = await poki.pokiCompanyId();
  var res = await pool.query(
    'SELECT b.*, p.name AS property_name FROM poki_master_bills b JOIN poki_properties p ON p.id = b.property_id ' +
    'WHERE p.company_id = $1 ORDER BY b.period_end DESC',
    [companyId]
  );
  return res.rows.map(function (r) {
    return {
      id: r.id, propertyId: r.property_id, propertyName: r.property_name, utilityType: r.utility_type,
      periodStart: r.period_start, periodEnd: r.period_end, totalAmount: Number(r.total_amount),
      splitMethod: r.split_method, reference: r.reference, billedAt: r.billed_at, notes: r.notes
    };
  });
}

async function createMasterBill(ctx, p) {
  poki.canManage(ctx);
  var companyId = await poki.pokiCompanyId();
  var prop = await pool.query('SELECT id FROM poki_properties WHERE id = $1 AND company_id = $2', [p.propertyId, companyId]);
  if (!prop.rows[0]) fail('invalid', 'Choose a property.');
  var periodStart = V.date(p.periodStart, 'Period start');
  var periodEnd = V.date(p.periodEnd, 'Period end');
  if (periodEnd < periodStart) fail('invalid', 'The period end cannot be before the period start.');
  var res = await pool.query(
    'INSERT INTO poki_master_bills (property_id, utility_type, period_start, period_end, total_amount, split_method, reference, notes) ' +
    'VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id',
    [
      p.propertyId,
      V.oneOf(p.utilityType || 'electricity', ['electricity', 'water', 'gas', 'other'], 'Utility type'),
      periodStart, periodEnd, num(p.totalAmount),
      V.oneOf(p.splitMethod || 'share', ['share', 'equal', 'sqm'], 'Split method'),
      (p.reference || '').trim(), (p.notes || '').trim()
    ]
  );
  await audit(pool, ctx, 'poki.masterBill.create', 'poki_master_bill', res.rows[0].id, 'Recorded a master utility bill.');
  var all = await listMasterBills(ctx);
  return all.find(function (b) { return b.id === res.rows[0].id; });
}

// Works out each apportioned unit's share of a master bill. Exposed
// separately from billing it so the split can be reviewed before anything
// is charged to a tenant — apportioned utilities are the most commonly
// disputed line on a Ghanaian tenancy bill.
async function masterBillSplit(ctx, id) {
  poki.canRead(ctx);
  var bill = await pool.query(
    'SELECT b.*, p.name AS property_name FROM poki_master_bills b JOIN poki_properties p ON p.id = b.property_id WHERE b.id = $1',
    [id]
  );
  if (!bill.rows[0]) fail('notfound', 'Master bill not found.');
  var b = bill.rows[0];

  var units = await pool.query(
    'SELECT u.id, u.code, u.apportion_share, u.size_sqm, l.id AS booking_id, l.currency, ' +
    '       c.id AS customer_id, c.name AS tenant_name, ' +
    "       (SELECT json_build_object('id', i.id, 'invoiceNo', i.invoice_no) FROM invoices i WHERE i.poki_master_bill_id = $2 AND i.poki_unit_id = u.id AND i.status <> 'void' LIMIT 1) AS invoice " +
    'FROM poki_units u ' +
    "LEFT JOIN poki_bookings l ON l.unit_id = u.id AND l.status = 'active' " +
    'LEFT JOIN poki_tenants t ON t.id = l.tenant_id ' +
    'LEFT JOIN customers c ON c.id = t.customer_id ' +
    "WHERE u.property_id = $1 AND u.active AND u.utility_mode = 'apportioned' ORDER BY u.code",
    [b.property_id, id]
  );
  if (!units.rows.length) {
    return { billId: id, propertyName: b.property_name, totalAmount: Number(b.total_amount), splitMethod: b.split_method, lines: [], note: 'No units in this property are set to apportioned utilities.' };
  }

  var total = Number(b.total_amount);
  var weights = units.rows.map(function (u) {
    if (b.split_method === 'equal') return 1;
    if (b.split_method === 'sqm') return Number(u.size_sqm) || 0;
    return Number(u.apportion_share) || 0;
  });
  var weightSum = weights.reduce(function (s, w) { return s + w; }, 0);

  var lines = units.rows.map(function (u, i) {
    // With no usable weights (shares all zero, or no floor areas recorded)
    // fall back to an equal split rather than billing everyone nothing.
    var share = weightSum > 0 ? weights[i] / weightSum : 1 / units.rows.length;
    return {
      unitId: u.id, unitCode: u.code, bookingId: u.booking_id, customerId: u.customer_id,
      tenantName: u.tenant_name, currency: UTILITY_CURRENCY,
      weight: weights[i], sharePercent: Math.round(share * 1000) / 10, amount: money(total * share),
      // An empty unit's share is billed to Poki itself.
      billable: true, emptyUnit: !u.booking_id, invoice: u.invoice || null
    };
  });

  return {
    billId: id, propertyName: b.property_name, utilityType: b.utility_type,
    periodStart: b.period_start, periodEnd: b.period_end,
    totalAmount: total, splitMethod: b.split_method, billedAt: b.billed_at,
    weightBasisMissing: weightSum <= 0,
    lines: lines
  };
}

async function billMasterBill(ctx, id) {
  poki.canManage(ctx);
  var companyId = await poki.pokiCompanyId();
  var split = await masterBillSplit(ctx, id);
  // Each unit once: a unit whose invoice was voided or deleted is charged again; the others aren't.
  var billable = split.lines.filter(function (l) { return l.billable && l.amount > 0 && !l.invoice; });
  if (!billable.length) fail('conflict', split.lines.length ? 'Every unit\'s share of this bill is already charged.' : 'No units in this property are set to apportioned utilities.');

  var instructions = await pokiPaymentInstructions();

  var created = await withTransaction(async function (client) {
    var out = [];
    var own = billable.some(function (l) { return l.emptyUnit; }) ? await ownCustomerId(client) : null;
    for (var i = 0; i < billable.length; i++) {
      var line = billable[i];
      var items = buildLineItems([{
        description: split.utilityType.charAt(0).toUpperCase() + split.utilityType.slice(1) +
          ' (shared) — ' + line.unitCode,
        notes: W.day(split.periodStart) + ' – ' + W.day(split.periodEnd) + ' · ' + split.propertyName + ' building bill\n' +
               W.cash(split.totalAmount, line.currency) + ' × ' + line.sharePercent + '% (' +
               (split.splitMethod === 'equal' ? 'split equally' : split.splitMethod === 'sqm' ? 'by floor area' : 'unit share') +
               ') = ' + W.cash(line.amount, line.currency),
        qty: 1, unit: 'each', unitPrice: line.amount
      }]);
      var inv = await insertPokiInvoice(client, {
        customerId: line.emptyUnit ? own : line.customerId, companyId: companyId, docKind: 'utility', bookingId: line.bookingId,
        unitId: line.unitId, masterBillId: id,
        periodStart: String(split.periodStart).slice(0, 10), periodEnd: String(split.periodEnd).slice(0, 10),
        items: items, dueDate: dueDateFor(todayISO(), UTILITY_NET_DAYS), currency: line.currency,
        instructions: instructions,
        notes: 'Shared utility charge for ' + split.propertyName + ' · ' + line.unitCode + (line.emptyUnit ? ' (empty unit: a cost Poki carries).' : '.')
      });
      out.push({ invoiceId: inv.id, invoiceNo: inv.invoice_no, tenantName: line.emptyUnit ? null : line.tenantName, emptyUnit: line.emptyUnit, unitCode: line.unitCode, amount: Number(inv.grand_total) });
    }
    await client.query('UPDATE poki_master_bills SET billed_at = now() WHERE id = $1', [id]);
    await audit(client, ctx, 'poki.masterBill.bill', 'poki_master_bill', id,
      'Apportioned master bill across ' + out.length + ' unit(s)' + (out.some(function (o) { return o.emptyUnit; }) ? ', empty ones to Poki' : '') + '.');
    return out;
  });

  return { created: created.length, invoices: created };
}

// ── arrears ─────────────────────────────────────────────────────────────

// Who owes what, worst first. Reads straight off the invoices raised
// against bookings, so it can never disagree with the invoice list.
async function arrears(ctx) {
  poki.canRead(ctx);
  var companyId = await poki.pokiCompanyId();
  var today = todayISO();
  var res = await pool.query(
    'SELECT i.id, i.invoice_no, i.doc_kind, i.issued_at, i.due_date, i.currency, ' +
    '       i.grand_total, i.amount_paid, i.balance_due, i.status, ' +
    '       c.name AS tenant_name, c.phone AS tenant_phone, c.email AS tenant_email, i.customer_id, l.booking_no, u.code AS unit_code, p.name AS property_name, ' +
    '       GREATEST(0, ($2::date - i.due_date))::int AS days_overdue ' +
    'FROM invoices i ' +
    'JOIN customers c ON c.id = i.customer_id ' +
    'LEFT JOIN poki_bookings l ON l.id = i.poki_booking_id ' +
    'LEFT JOIN poki_units u ON u.id = l.unit_id ' +
    'LEFT JOIN poki_properties p ON p.id = u.property_id ' +
    "WHERE i.company_id = $1 AND i.status NOT IN ('paid', 'void') AND i.balance_due > 0 " +
    // Poki's own bills (empty units) are costs it carries, not arrears.
    'AND i.customer_id IS DISTINCT FROM (SELECT own_customer_id FROM companies WHERE id = $1) ' +
    'ORDER BY days_overdue DESC, i.balance_due DESC',
    [companyId, today]
  );
  var rows = res.rows.map(function (r) {
    return {
      invoiceId: r.id, invoiceNo: r.invoice_no, docKind: r.doc_kind, tenantName: r.tenant_name,
      tenantPhone: r.tenant_phone || null, tenantEmail: r.tenant_email || null, customerId: r.customer_id,
      bookingNo: r.booking_no, unitCode: r.unit_code, propertyName: r.property_name,
      issuedAt: r.issued_at, dueDate: r.due_date, currency: r.currency,
      grandTotal: Number(r.grand_total), amountPaid: Number(r.amount_paid), balanceDue: Number(r.balance_due),
      daysOverdue: r.days_overdue, status: r.status
    };
  });
  return {
    totalOutstanding: money(rows.reduce(function (s, r) { return s + r.balanceDue; }, 0)),
    totalOverdue: money(rows.filter(function (r) { return r.daysOverdue > 0; }).reduce(function (s, r) { return s + r.balanceDue; }, 0)),
    rows: rows
  };
}

// Poki's own invoice list. The group's /invoices endpoint deliberately
// excludes these (see bplScopeClause), so Poki needs its own view — same
// rows, same table, opposite side of the same filter.
async function listInvoices(ctx, filters) {
  poki.canRead(ctx);
  var companyId = await poki.pokiCompanyId();
  var params = [companyId];
  var sql =
    'SELECT i.*, c.name AS customer_name, l.booking_no, u.code AS unit_code, p.name AS property_name, ' +
    '  (i.customer_id = co.own_customer_id) AS own_account, ' +
    "  (SELECT count(*)::int FROM payments pa WHERE pa.invoice_id = i.id) AS payment_rows " +
    'FROM invoices i ' +
    'JOIN customers c ON c.id = i.customer_id JOIN companies co ON co.id = i.company_id ' +
    'LEFT JOIN poki_bookings l ON l.id = i.poki_booking_id ' +
    'LEFT JOIN poki_units u ON u.id = COALESCE(l.unit_id, i.poki_unit_id) ' +
    'LEFT JOIN poki_properties p ON p.id = u.property_id ' +
    'WHERE i.company_id = $1';
  if (filters && filters.docKind) {
    params.push(filters.docKind);
    sql += ' AND i.doc_kind = $' + params.length;
  }
  if (filters && filters.bookingId) {
    params.push(filters.bookingId);
    sql += ' AND i.poki_booking_id = $' + params.length;
  }
  // One unit's bills: through its bookings, or raised on the unit itself.
  if (filters && filters.unitId) {
    params.push(filters.unitId);
    sql += ' AND COALESCE(l.unit_id, i.poki_unit_id) = $' + params.length;
  }
  sql += ' ORDER BY i.issued_at DESC, i.invoice_no DESC';
  var res = await pool.query(sql, params);
  var today = todayISO();
  var invoicesService = require('./invoices.service');
  var out = [];
  for (var i = 0; i < res.rows.length; i++) {
    var r = res.rows[i];
    out.push(await invoicesService.rowToInvoice(pool, r, {
      customerName: r.customer_name, bookingNo: r.booking_no, unitCode: r.unit_code, propertyName: r.property_name,
      docKind: r.doc_kind, periodStart: r.period_start, periodEnd: r.period_end,
      overdue: r.status !== 'paid' && r.status !== 'void' && r.due_date && String(r.due_date).slice(0, 10) < today,
      // A bill of an empty unit, to Poki itself; whether it may be deleted (no payment ever recorded).
      ownAccount: !!r.own_account, emptyUnit: !!r.own_account && !r.poki_booking_id, unitId: r.poki_unit_id || null,
      paymentRows: r.payment_rows
    }));
  }
  return out;
}

// ── maintenance ─────────────────────────────────────────────────────────

function rowToRequest(r) {
  return {
    id: r.id, unitId: r.unit_id, unitCode: r.unit_code, propertyName: r.property_name,
    bookingId: r.booking_id, tenantName: r.tenant_name || null,
    title: r.title, description: r.description, category: r.category, priority: r.priority, status: r.status,
    reportedOn: r.reported_on, reportedBy: r.reported_by, assignedTo: r.assigned_to,
    assignedToName: r.assigned_to_name || null,
    cost: Number(r.cost), chargeToTenant: r.charge_to_tenant,
    resolvedOn: r.resolved_on, resolutionNotes: r.resolution_notes,
    tenantPhone: r.tenant_phone || null, tenantEmail: r.tenant_email || null, currency: r.booking_currency || 'GHS',
    chargeInvoiceId: r.charge_invoice_id || null, chargeInvoiceNo: r.charge_invoice_no || null,
    chargeInvoiceStatus: r.charge_invoice_status || null, createdAt: r.created_at || null
  };
}

var REQUEST_SELECT =
  'SELECT m.*, u.code AS unit_code, p.name AS property_name, c.name AS tenant_name, c.phone AS tenant_phone, c.email AS tenant_email, ' +
  "       l.currency AS booking_currency, ci.invoice_no AS charge_invoice_no, ci.status AS charge_invoice_status, " +
  "       (e.first_name || ' ' || e.last_name) AS assigned_to_name " +
  'FROM poki_maintenance_requests m ' +
  'JOIN poki_units u ON u.id = m.unit_id ' +
  'JOIN poki_properties p ON p.id = u.property_id ' +
  'LEFT JOIN poki_bookings l ON l.id = m.booking_id ' +
  'LEFT JOIN poki_tenants t ON t.id = l.tenant_id ' +
  'LEFT JOIN customers c ON c.id = t.customer_id ' +
  'LEFT JOIN employees e ON e.id = m.assigned_to ' +
  'LEFT JOIN invoices ci ON ci.id = m.charge_invoice_id ';

async function listRequests(ctx, filters) {
  poki.canRead(ctx);
  var companyId = await poki.pokiCompanyId();
  var params = [companyId];
  var sql = REQUEST_SELECT + 'WHERE p.company_id = $1';
  if (filters && filters.status) {
    params.push(filters.status);
    sql += ' AND m.status = $' + params.length;
  }
  if (filters && filters.unitId) {
    params.push(filters.unitId);
    sql += ' AND m.unit_id = $' + params.length;
  }
  sql += " ORDER BY CASE m.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, m.reported_on DESC";
  var res = await pool.query(sql, params);
  return res.rows.map(rowToRequest);
}

async function createRequest(ctx, p) {
  poki.canManage(ctx);
  var unit = await pool.query('SELECT id FROM poki_units WHERE id = $1', [p.unitId]);
  if (!unit.rows[0]) fail('invalid', 'Choose a unit.');
  // Attach the unit's current booking automatically so the request is tied to
  // whoever actually occupies it, without the reporter having to know.
  var booking = await pool.query("SELECT id FROM poki_bookings WHERE unit_id = $1 AND status = 'active'", [p.unitId]);
  var res = await pool.query(
    'INSERT INTO poki_maintenance_requests (unit_id, booking_id, title, description, category, priority, reported_on, reported_by, assigned_to, charge_to_tenant) ' +
    'VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id',
    [
      p.unitId, booking.rows[0] ? booking.rows[0].id : null,
      V.text(p.title, 'Title', 160), (p.description || '').trim(), (p.category || 'general').trim(),
      V.oneOf(p.priority || 'normal', ['low', 'normal', 'high', 'urgent'], 'Priority'),
      p.reportedOn || todayISO(), (p.reportedBy || '').trim(), p.assignedTo || null, !!p.chargeToTenant
    ]
  );
  await audit(pool, ctx, 'poki.maintenance.create', 'poki_maintenance_request', res.rows[0].id, 'Logged a maintenance request.');
  var full = await pool.query(REQUEST_SELECT + 'WHERE m.id = $1', [res.rows[0].id]);
  return rowToRequest(full.rows[0]);
}

async function updateRequest(ctx, id, p) {
  poki.canManage(ctx);
  var cur = await pool.query('SELECT * FROM poki_maintenance_requests WHERE id = $1', [id]);
  if (!cur.rows[0]) fail('notfound', 'Maintenance request not found.');
  var m = cur.rows[0];
  var status = p.status !== undefined
    ? V.oneOf(p.status, ['open', 'in_progress', 'resolved', 'closed', 'cancelled'], 'Status')
    : m.status;
  var resolvedOn = m.resolved_on;
  if ((status === 'resolved' || status === 'closed') && !resolvedOn) resolvedOn = p.resolvedOn || todayISO();
  if (status !== 'resolved' && status !== 'closed') resolvedOn = null;

  await pool.query(
    'UPDATE poki_maintenance_requests SET title = $1, description = $2, category = $3, priority = $4, status = $5, ' +
    'assigned_to = $6, cost = $7, charge_to_tenant = $8, resolved_on = $9, resolution_notes = $10, updated_at = now() WHERE id = $11',
    [
      p.title !== undefined ? V.text(p.title, 'Title', 160) : m.title,
      p.description !== undefined ? (p.description || '').trim() : m.description,
      p.category !== undefined ? (p.category || '').trim() : m.category,
      p.priority !== undefined ? V.oneOf(p.priority, ['low', 'normal', 'high', 'urgent'], 'Priority') : m.priority,
      status,
      p.assignedTo !== undefined ? (p.assignedTo || null) : m.assigned_to,
      p.cost !== undefined ? num(p.cost) : m.cost,
      p.chargeToTenant !== undefined ? !!p.chargeToTenant : m.charge_to_tenant,
      resolvedOn,
      p.resolutionNotes !== undefined ? (p.resolutionNotes || '').trim() : m.resolution_notes,
      id
    ]
  );
  var full = await pool.query(REQUEST_SELECT + 'WHERE m.id = $1', [id]);
  return rowToRequest(full.rows[0]);
}

// Recharges a repair the tenant is liable for (a broken window, say) as its
// own invoice, rather than folding it into rent where it would be invisible
// on the next statement.
async function chargeRequestToTenant(ctx, id) {
  poki.canManage(ctx);
  var companyId = await poki.pokiCompanyId();
  var res = await pool.query(REQUEST_SELECT + 'WHERE m.id = $1', [id]);
  if (!res.rows[0]) fail('notfound', 'Maintenance request not found.');
  var m = res.rows[0];
  if (!m.booking_id) fail('conflict', 'This request is not attached to a booking, so there is no tenant to charge.');
  if (Number(m.cost) <= 0) fail('invalid', 'Record the repair cost before charging it to the tenant.');
  // once only: a repair already recharged on an invoice that still stands
  // is not charged again (voiding that invoice frees it to be charged anew)
  if (m.charge_invoice_id && m.charge_invoice_status !== 'void') {
    fail('conflict', 'This repair was already charged to the tenant on ' + m.charge_invoice_no + '.');
  }

  var booking = await pool.query(
    'SELECT l.*, c.id AS customer_id FROM poki_bookings l JOIN poki_tenants t ON t.id = l.tenant_id ' +
    'JOIN customers c ON c.id = t.customer_id WHERE l.id = $1',
    [m.booking_id]
  );
  var l = booking.rows[0];
  var instructions = await pokiPaymentInstructions();

  var inv = await withTransaction(async function (client) {
    var created = await insertPokiInvoice(client, {
      customerId: l.customer_id, companyId: companyId, docKind: 'maintenance', bookingId: l.id,
      items: buildLineItems([{
        description: 'Repair recharge — ' + m.unit_code + ': ' + m.title,
        notes: m.resolution_notes || m.description || '',
        qty: 1, unit: 'each', unitPrice: Number(m.cost)
      }]),
      dueDate: dueDateFor(todayISO(), UTILITY_NET_DAYS), currency: l.currency, instructions: instructions,
      notes: 'Maintenance recharge for ' + m.property_name + ' · ' + m.unit_code + '.'
    });
    await client.query('UPDATE poki_maintenance_requests SET charge_to_tenant = true, charge_invoice_id = $2, updated_at = now() WHERE id = $1', [id, created.id]);
    await audit(client, ctx, 'poki.maintenance.charge', 'invoice', created.id,
      'Charged repair "' + m.title + '" to tenant as ' + created.invoice_no + '.');
    return created;
  });

  return { invoiceId: inv.id, invoiceNo: inv.invoice_no, amount: Number(inv.grand_total) };
}

// ── booking agreements ────────────────────────────────────────────────────

var DEFAULT_TEMPLATE_BODY = [
  'TENANCY AGREEMENT',
  '',
  'This Agreement is made on {{today}} between:',
  '',
  'LANDLORD: {{landlord_name}}, of {{landlord_address}} ("the Landlord");',
  '',
  'and',
  '',
  'TENANT: {{tenant_name}}{{tenant_id_clause}}, of {{tenant_address}} ("the Tenant").',
  '',
  '1. PREMISES',
  'The Landlord lets to the Tenant the premises known as {{unit_description}} at {{property_name}}, {{property_address}} ("the Premises").',
  '',
  '2. TERM',
  'The tenancy runs from {{start_date}} to {{end_date}}.',
  '',
  '3. RENT',
  'The Tenant shall pay rent of {{currency}} {{rent_total}} for the whole term of {{duration}}, in full and in cleared funds before taking occupation.',
  '',
  '4. SECURITY DEPOSIT',
  'The Tenant has paid a security deposit of {{currency}} {{deposit_amount}}, refundable at the end of the tenancy less any deductions for damage beyond fair wear and tear, unpaid rent, or unpaid utility charges.',
  '',
  '5. UTILITIES',
  '{{utility_clause}}',
  '',
  '6. USE OF PREMISES',
  'The Tenant shall use the Premises for {{permitted_use}} only, and shall not sublet or assign without the Landlord\'s prior written consent.',
  '',
  '7. REPAIRS AND MAINTENANCE',
  'The Landlord shall keep the structure and exterior in good repair. The Tenant shall keep the interior in good and tenantable condition and shall be responsible for the cost of repairing damage caused by the Tenant, their household or visitors.',
  '',
  '8. TERMINATION',
  'Either party may terminate this Agreement by giving one (1) month\'s written notice. The Landlord may terminate immediately where rent remains unpaid for thirty (30) days or where the Tenant is in material breach of this Agreement.',
  '',
  '9. GOVERNING LAW',
  'This Agreement is governed by the laws of the Republic of Ghana.',
  '',
  'SIGNED by the parties:',
  '',
  'Landlord: ______________________    Date: ____________',
  '',
  'Tenant: ________________________    Date: ____________',
  '',
  'Witness: _______________________    Date: ____________'
].join('\n');


async function listTemplates(ctx) {
  poki.canRead(ctx);
  var companyId = await poki.pokiCompanyId();
  var res = await pool.query('SELECT * FROM poki_agreement_templates WHERE company_id = $1 ORDER BY is_default DESC, name', [companyId]);
  return res.rows.map(function (r) {
    return { id: r.id, name: r.name, unitType: r.unit_type, body: r.body, isDefault: r.is_default, active: r.active };
  });
}

// Seeds the built-in Ghana tenancy template on first use so there is always
// something to generate from, rather than an empty screen.
async function ensureDefaultTemplate(ctx) {
  var companyId = await poki.pokiCompanyId();
  var existing = await pool.query('SELECT id FROM poki_agreement_templates WHERE company_id = $1 LIMIT 1', [companyId]);
  if (existing.rows[0]) return;
  await pool.query(
    'INSERT INTO poki_agreement_templates (company_id, name, unit_type, body, is_default) VALUES ($1,$2,$3,$4,true)',
    [companyId, 'Standard tenancy agreement', 'any', DEFAULT_TEMPLATE_BODY]
  );
}

async function saveTemplate(ctx, id, p) {
  poki.canManage(ctx);
  var companyId = await poki.pokiCompanyId();
  if (id) {
    var cur = await pool.query('SELECT * FROM poki_agreement_templates WHERE id = $1', [id]);
    if (!cur.rows[0]) fail('notfound', 'Template not found.');
    await pool.query(
      'UPDATE poki_agreement_templates SET name = $1, unit_type = $2, body = $3, is_default = $4, active = $5, updated_at = now() WHERE id = $6',
      [
        p.name !== undefined ? V.text(p.name, 'Template name', 120) : cur.rows[0].name,
        p.unitType !== undefined ? (p.unitType || 'any') : cur.rows[0].unit_type,
        p.body !== undefined ? String(p.body) : cur.rows[0].body,
        p.isDefault !== undefined ? !!p.isDefault : cur.rows[0].is_default,
        p.active !== undefined ? !!p.active : cur.rows[0].active,
        id
      ]
    );
    if (p.isDefault) {
      await pool.query('UPDATE poki_agreement_templates SET is_default = false WHERE company_id = $1 AND id <> $2', [companyId, id]);
    }
    return { ok: true, id: id };
  }
  var res = await pool.query(
    'INSERT INTO poki_agreement_templates (company_id, name, unit_type, body, is_default) VALUES ($1,$2,$3,$4,$5) RETURNING id',
    [companyId, V.text(p.name, 'Template name', 120), (p.unitType || 'any'), String(p.body || DEFAULT_TEMPLATE_BODY), !!p.isDefault]
  );
  if (p.isDefault) {
    await pool.query('UPDATE poki_agreement_templates SET is_default = false WHERE company_id = $1 AND id <> $2', [companyId, res.rows[0].id]);
  }
  return { ok: true, id: res.rows[0].id };
}

function fillPlaceholders(body, values) {
  return String(body).replace(/\{\{(\w+)\}\}/g, function (match, key) {
    return Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : match;
  });
}

// Generates the agreement text for a booking and stores it ON the booking, so
// editing the template afterwards never rewrites an agreement already
// generated (and possibly signed) under the old wording.
async function generateAgreement(ctx, bookingId, p) {
  poki.canManage(ctx);
  await ensureDefaultTemplate(ctx);
  var companyId = await poki.pokiCompanyId();

  var res = await pool.query(
    'SELECT l.*, u.code AS unit_code, u.name AS unit_name, u.unit_type, u.utility_mode, u.fixed_utility_amount, ' +
    '       pr.name AS property_name, pr.address AS property_address, ' +
    '       c.name AS tenant_name, c.address AS tenant_address, t.id_type, t.id_number ' +
    'FROM poki_bookings l ' +
    'JOIN poki_units u ON u.id = l.unit_id ' +
    'JOIN poki_properties pr ON pr.id = u.property_id ' +
    'JOIN poki_tenants t ON t.id = l.tenant_id ' +
    'JOIN customers c ON c.id = t.customer_id WHERE l.id = $1',
    [bookingId]
  );
  if (!res.rows[0]) fail('notfound', 'Booking not found.');
  var l = res.rows[0];

  var company = await pool.query('SELECT name, legal_name, address FROM companies WHERE id = $1', [companyId]);
  var landlord = company.rows[0] || {};

  var tpl;
  if (p && p.templateId) {
    tpl = await pool.query('SELECT * FROM poki_agreement_templates WHERE id = $1', [p.templateId]);
  } else {
    // Prefer a template written for this unit type, else the default.
    tpl = await pool.query(
      'SELECT * FROM poki_agreement_templates WHERE company_id = $1 AND active AND (unit_type = $2 OR unit_type = $3) ' +
      'ORDER BY (unit_type = $2) DESC, is_default DESC LIMIT 1',
      [companyId, l.unit_type, 'any']
    );
  }
  if (!tpl.rows[0]) fail('notfound', 'No agreement template is available.');

  var utilityClause;
  if (l.utility_mode === 'metered') {
    utilityClause = 'Electricity and water consumed at the Premises are separately metered and shall be billed to the Tenant on consumption, payable with the rent.';
  } else if (l.utility_mode === 'fixed') {
    utilityClause = 'The Tenant shall pay a fixed utility charge of ' + l.currency + ' ' +
      Number(l.fixed_utility_amount).toLocaleString() + ' per rental period in addition to the rent.';
  } else if (l.utility_mode === 'apportioned') {
    utilityClause = 'Utilities are supplied through the building\'s master accounts, and the Tenant shall pay their apportioned share of each bill as invoiced by the Landlord.';
  } else {
    utilityClause = 'The Tenant shall register and pay for their own electricity and water accounts directly with the relevant utility providers.';
  }

  var values = {
    today: todayISO(),
    landlord_name: landlord.legal_name || landlord.name || 'Poki',
    landlord_address: landlord.address || '',
    tenant_name: l.tenant_name,
    tenant_id_clause: l.id_number ? ' (' + (l.id_type || 'ID') + ' No. ' + l.id_number + ')' : '',
    tenant_address: l.tenant_address || '',
    unit_description: (l.unit_name ? l.unit_name + ' (' + l.unit_code + ')' : l.unit_code) + ', a ' + l.unit_type,
    property_name: l.property_name,
    property_address: l.property_address || '',
    start_date: String(l.start_date).slice(0, 10),
    end_date: String(l.end_date).slice(0, 10),
    currency: l.currency,
    rent_total: Number(l.rent_total).toLocaleString(),
    duration: poki.describeDuration(l.duration_months, l.duration_days),
    monthly_rate: Number(l.monthly_rate).toLocaleString(),
    daily_rate: Number(l.daily_rate).toLocaleString(),
    deposit_amount: Number(l.deposit_amount).toLocaleString(),
    utility_clause: utilityClause,
    permitted_use: (p && p.permittedUse) || (l.unit_type === 'apartment' || l.unit_type === 'room' ? 'residential purposes' : 'lawful business purposes')
  };

  var body = fillPlaceholders(tpl.rows[0].body, values);

  await pool.query(
    'UPDATE poki_bookings SET agreement_body = $1, agreement_generated_at = now(), updated_at = now() WHERE id = $2',
    [body, bookingId]
  );
  await audit(pool, ctx, 'poki.booking.agreement', 'poki_booking', bookingId, 'Generated the tenancy agreement for ' + l.booking_no + '.');
  return { bookingId: bookingId, bookingNo: l.booking_no, body: body, generatedAt: new Date().toISOString() };
}

// Lets an agreement be hand-edited after generation (a negotiated clause,
// a correction) without regenerating and losing the change.
async function saveAgreement(ctx, bookingId, body) {
  poki.canManage(ctx);
  var booking = await pool.query('SELECT booking_no FROM poki_bookings WHERE id = $1', [bookingId]);
  if (!booking.rows[0]) fail('notfound', 'Booking not found.');
  await pool.query(
    'UPDATE poki_bookings SET agreement_body = $1, agreement_generated_at = now(), updated_at = now() WHERE id = $2',
    [String(body || ''), bookingId]
  );
  await audit(pool, ctx, 'poki.booking.agreementEdit', 'poki_booking', bookingId, 'Edited the tenancy agreement for ' + booking.rows[0].booking_no + '.');
  return { ok: true };
}

module.exports = {
  ownCustomerId: ownCustomerId, ownCustomerIdIfAny: ownCustomerIdIfAny,
  listMeters: listMeters, createMeter: createMeter, updateMeter: updateMeter,
  listReadings: listReadings, recordReading: recordReading, setReadingPhoto: setReadingPhoto, readingPhoto: readingPhoto, billReadings: billReadings, previewReadingsBill: previewReadingsBill, deleteReading: deleteReading, releaseReadings: releaseReadings,
  listMasterBills: listMasterBills, createMasterBill: createMasterBill, masterBillSplit: masterBillSplit, billMasterBill: billMasterBill,
  arrears: arrears, listInvoices: listInvoices,
  listRequests: listRequests, createRequest: createRequest, updateRequest: updateRequest, chargeRequestToTenant: chargeRequestToTenant,
  listTemplates: listTemplates, saveTemplate: saveTemplate, ensureDefaultTemplate: ensureDefaultTemplate,
  generateAgreement: generateAgreement, saveAgreement: saveAgreement,
  dueDateFor: dueDateFor,
  // Shared with pokiInvoices.service.js so a manually raised charge is
  // built exactly like an automatic one.
  insertPokiInvoice: insertPokiInvoice, pokiPaymentInstructions: pokiPaymentInstructions
};
