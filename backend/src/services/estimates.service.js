var { pool, withTransaction } = require('../db/pool');
var { fail } = require('../utils/errors');
var { V } = require('../utils/validate');
var { audit } = require('../utils/audit');
var { buildLineItems, computeDocTotals, nextDocNumber, addDays, todayISO, insertLineItems, loadLineItems, resolveCurrency, buildPaymentSchedule, bplScopeClause, docTaxOf } = require('../utils/documents');
var documents = require('../utils/documents');

async function rowToEstimate(db, r, extra) {
  var items = await loadLineItems(db, 'estimate', r.id);
  return Object.assign({
    id: r.id, estimateNo: r.estimate_no, title: r.title || '', customerId: r.customer_id, items: items, currency: r.currency,
    subtotal: Number(r.subtotal), discountTotal: Number(r.discount_total), taxTotal: Number(r.tax_total), grandTotal: Number(r.grand_total),
    status: r.status, createdBy: r.created_by, createdAt: r.created_at, validUntil: r.valid_until,
    internalNotes: r.internal_notes, clientNotes: r.client_notes, terms: r.terms,
    clientAnswer: r.client_answer || null, clientAnsweredAt: r.client_answered_at || null, viewedAt: r.viewed_at || null,
    source: r.source || 'manual', squareNo: r.external_id && r.external_id.indexOf('square-estimate:') === 0 ? r.external_id.slice(16) : null,
    discount: { value: Number(r.discount_value), type: r.discount_type }, taxRate: Number(r.tax_rate), taxComponents: r.tax_components || [], paymentSchedule: r.payment_schedule || [],
    payMethods: r.pay_methods || null
  }, extra || {});
}

// kernel.js: handlers['estimates.list']
async function list(ctx) {
  if (!ctx.can('quotation.read')) fail('forbidden', 'Your role does not allow this action (quotation.read).');
  // Alongside each estimate: who it is for and how to reach them, who made
  // it, and the quotation made from it (the latest, if it was made twice).
  var res = await pool.query(
    'SELECT es.*, c.name AS customer_name, c.phone AS customer_phone, c.email AS customer_email, c.category AS customer_category, ' +
    "  e.first_name || ' ' || e.last_name AS created_by_name, " +
    '  q.id AS quote_id, q.quote_no, q.status AS quote_status ' +
    'FROM estimates es JOIN customers c ON c.id = es.customer_id ' +
    'LEFT JOIN employees e ON e.id = es.created_by ' +
    'LEFT JOIN LATERAL (SELECT id, quote_no, status FROM quotations WHERE from_estimate_id = es.id ORDER BY created_at DESC LIMIT 1) q ON true ' +
    'WHERE ' + bplScopeClause('es') + ' ORDER BY es.created_at DESC');
  var out = [];
  for (var i = 0; i < res.rows.length; i++) {
    var r = res.rows[i];
    out.push(await rowToEstimate(pool, r, {
      customerName: r.customer_name, customerPhone: r.customer_phone || '', customerEmail: r.customer_email || '', customerCategory: r.customer_category,
      createdByName: r.created_by_name || '',
      quotation: r.quote_id ? { id: r.quote_id, quoteNo: r.quote_no, status: r.quote_status } : null
    }));
  }
  return out;
}

// kernel.js: handlers['estimates.create']
async function create(ctx, p) {
  if (!ctx.can('quotation.manage')) fail('forbidden', 'Your role does not allow this action (quotation.manage).');
  var custRes = await pool.query('SELECT * FROM customers WHERE id = $1', [p.customerId]);
  var cust = custRes.rows[0];
  if (!cust) fail('invalid', 'Choose a customer.');
  var items = buildLineItems(p.items);
  documents.titleOf(p);
  var tax = docTaxOf(p);
  var totals = computeDocTotals(items, p.discount, tax.rate);

  var settingsRes = await pool.query('SELECT commercial FROM settings WHERE id = 1');
  var commercial = settingsRes.rows[0].commercial;
  var validUntil = V.date(p.validUntil || addDays(todayISO(), commercial.templates.validityDays), 'Valid until');
  var currency = resolveCurrency(commercial, p.currency, cust.preferred_currency);

  var docDiscountValue = Number((p.discount && p.discount.value) || 0);
  var docDiscountType = (p.discount && p.discount.type === 'percent') ? 'percent' : 'fixed';
  var docTaxRate = tax.rate;
  var paymentSchedule = buildPaymentSchedule(p.paymentSchedule, totals.grandTotal);

  var newId = await withTransaction(async function (client) {
    var estimateNo = await nextDocNumber(client, 'estimate');
    var res = await client.query(
      "INSERT INTO estimates (estimate_no, customer_id, subtotal, discount_total, tax_total, grand_total, status, created_by, valid_until, internal_notes, client_notes, terms, currency, discount_value, discount_type, tax_rate, payment_schedule, tax_components) " +
      "VALUES ($1,$2,$3,$4,$5,$6,'draft',$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING *",
      [estimateNo, cust.id, totals.subtotal, totals.discountTotal, totals.taxTotal, totals.grandTotal, ctx.employee.id, validUntil, (p.internalNotes || '').trim(), (p.clientNotes || '').trim(), p.terms || commercial.templates.termsAndConditions, currency, docDiscountValue, docDiscountType, docTaxRate, JSON.stringify(paymentSchedule), JSON.stringify(tax.components)]
    );
    var es = res.rows[0];
    await documents.savePayMethods(client, 'estimates', es.id, p);
    await documents.saveTitle(client, 'estimates', es.id, p);
    await insertLineItems(client, 'estimate', es.id, items);
    await audit(client, ctx, 'estimate.create', 'estimate', es.id, 'Created ' + es.estimate_no + ' for ' + cust.name + ' (' + currency + ' ' + totals.grandTotal.toLocaleString() + ').');
    return es.id;
  });

  var final = await pool.query('SELECT * FROM estimates WHERE id = $1', [newId]);
  return rowToEstimate(pool, final.rows[0]);
}

// kernel.js: handlers['estimates.setStatus']
async function setStatus(ctx, id, status) {
  if (!ctx.can('quotation.manage')) fail('forbidden', 'Your role does not allow this action (quotation.manage).');
  // "converted" is only ever set by making a quotation from the estimate,
  // and an estimate already turned into a quotation stays that way.
  status = V.oneOf(status, ['draft', 'finalized', 'archived'], 'Status');
  var cur = await pool.query('SELECT status FROM estimates WHERE id = $1', [id]);
  if (!cur.rows[0]) fail('notfound', 'Estimate not found.');
  if (cur.rows[0].status === 'converted') fail('conflict', 'This estimate has already been made into a quotation.');
  var res = await pool.query('UPDATE estimates SET status = $1 WHERE id = $2 RETURNING *', [status, id]);
  var es = res.rows[0];
  await audit(pool, ctx, 'estimate.status', 'estimate', es.id, 'Set ' + es.estimate_no + ' to ' + status + '.');
  return rowToEstimate(pool, es);
}

// POST /:id/revive { validUntil } — an estimate past its valid-until date
// with a new one: its customer can answer it again, and the link they
// already have works again (shares.service reopenLinks). One already made
// into a quotation is revived there.
async function revive(ctx, id, p) {
  if (!ctx.can('quotation.manage')) fail('forbidden', 'Your role does not allow this action (quotation.manage).');
  p = p || {};
  var es = (await pool.query('SELECT * FROM estimates WHERE id = $1', [id])).rows[0];
  if (!es) fail('notfound', 'Estimate not found.');
  if (es.status === 'converted') {
    var q = (await pool.query('SELECT quote_no FROM quotations WHERE from_estimate_id = $1 ORDER BY created_at DESC LIMIT 1', [id])).rows[0];
    fail('conflict', 'This estimate was made into ' + (q ? 'quotation ' + q.quote_no : 'a quotation') + ': revive that quotation instead.');
  }
  var t = todayISO();
  var was = es.valid_until ? String(es.valid_until).slice(0, 10) : null;
  var until = V.date(p.validUntil, 'The new valid-until date');
  if (until < t) fail('invalid', 'The new valid-until date must be today or later.');
  return withTransaction(async function (client) {
    var r = (await client.query('UPDATE estimates SET valid_until = $2 WHERE id = $1 RETURNING *', [id, until])).rows[0];
    var links = await require('./shares.service').reopenLinks(client, 'estimate', id, until);
    await audit(client, ctx, 'estimate.revive', 'estimate', id, 'Revived ' + r.estimate_no + (was ? ' (it ran out ' + was + ')' : '') + ': valid until ' + until +
      (links.links ? '; the customer\'s link opens again' : '') + '.');
    return rowToEstimate(client, r, { reopenedLinks: links.links });
  });
}

// kernel.js: handlers['estimates.update']
async function update(ctx, id, p) {
  if (!ctx.can('quotation.manage')) fail('forbidden', 'Your role does not allow this action (quotation.manage).');
  var existingRes = await pool.query('SELECT * FROM estimates WHERE id = $1', [id]);
  var existing = existingRes.rows[0];
  if (!existing) fail('notfound', 'Estimate not found.');
  if (existing.status !== 'draft') fail('conflict', 'Only a draft estimate can be edited.');

  var custRes = await pool.query('SELECT * FROM customers WHERE id = $1', [p.customerId]);
  if (!custRes.rows[0]) fail('invalid', 'Choose a customer.');
  var items = buildLineItems(p.items);
  documents.titleOf(p);
  var tax = docTaxOf(p);
  var totals = computeDocTotals(items, p.discount, tax.rate);
  var validUntil = p.validUntil ? V.date(p.validUntil, 'Valid until') : existing.valid_until;
  var settingsRes2 = await pool.query('SELECT commercial FROM settings WHERE id = 1');
  var currency = p.currency !== undefined ? resolveCurrency(settingsRes2.rows[0].commercial, p.currency, custRes.rows[0].preferred_currency) : existing.currency;

  var docDiscountValue = Number((p.discount && p.discount.value) || 0);
  var docDiscountType = (p.discount && p.discount.type === 'percent') ? 'percent' : 'fixed';
  var docTaxRate = tax.rate;
  var paymentSchedule = buildPaymentSchedule(p.paymentSchedule, totals.grandTotal);

  await withTransaction(async function (client) {
    await client.query(
      'UPDATE estimates SET customer_id = $1, subtotal = $2, discount_total = $3, tax_total = $4, grand_total = $5, valid_until = $6, internal_notes = $7, client_notes = $8, currency = $9, discount_value = $10, discount_type = $11, tax_rate = $12, payment_schedule = $13, tax_components = $15 WHERE id = $14',
      [p.customerId, totals.subtotal, totals.discountTotal, totals.taxTotal, totals.grandTotal, validUntil, (p.internalNotes || '').trim(), (p.clientNotes || '').trim(), currency, docDiscountValue, docDiscountType, docTaxRate, JSON.stringify(paymentSchedule), id, JSON.stringify(tax.components)]
    );
    await documents.savePayMethods(client, 'estimates', id, p);
    await documents.saveTitle(client, 'estimates', id, p);
    await client.query('DELETE FROM document_line_items WHERE document_type = $1 AND document_id = $2', ['estimate', id]);
    await insertLineItems(client, 'estimate', id, items);
    await audit(client, ctx, 'estimate.update', 'estimate', id, 'Updated ' + existing.estimate_no + '.');
  });

  var final = await pool.query('SELECT * FROM estimates WHERE id = $1', [id]);
  return rowToEstimate(pool, final.rows[0]);
}

// kernel.js: handlers['estimates.delete']
async function remove(ctx, id) {
  if (!ctx.can('quotation.manage')) fail('forbidden', 'Your role does not allow this action (quotation.manage).');
  var res = await pool.query('SELECT * FROM estimates WHERE id = $1', [id]);
  var es = res.rows[0];
  if (!es) fail('notfound', 'Estimate not found.');
  if (es.status === 'converted') fail('conflict', 'Cannot delete an estimate that has already been converted to a quotation.');
  await withTransaction(async function (client) {
    // Its lines go with it (they point at it by id only, no foreign key).
    await client.query("DELETE FROM document_line_items WHERE document_type = 'estimate' AND document_id = $1", [id]);
    await client.query('DELETE FROM estimates WHERE id = $1', [id]);
    await audit(client, ctx, 'estimate.delete', 'estimate', id, 'Deleted estimate ' + es.estimate_no + '.');
  });
  return true;
}

// kernel.js: handlers['estimates.convertToQuotation']
async function convertToQuotation(ctx, id) {
  if (!ctx.can('quotation.manage')) fail('forbidden', 'Your role does not allow this action (quotation.manage).');
  var res = await pool.query('SELECT * FROM estimates WHERE id = $1', [id]);
  var es = res.rows[0];
  if (!es) fail('notfound', 'Estimate not found.');
  if (es.status === 'converted') fail('conflict', 'This estimate has already been converted.');
  if (es.status === 'archived') fail('conflict', 'Bring this estimate back before making a quotation from it.');

  var custRes = await pool.query('SELECT name FROM customers WHERE id = $1', [es.customer_id]);
  var items = await loadLineItems(pool, 'estimate', es.id);

  var newQuoteId = await withTransaction(async function (client) {
    var quoteNo = await nextDocNumber(client, 'quotation');
    var insertRes = await client.query(
      "INSERT INTO quotations (quote_no, customer_id, title, subtotal, discount_total, tax_total, grand_total, status, created_by, valid_until, notes, terms, from_estimate_id, currency, discount_value, discount_type, tax_rate, payment_schedule, tax_components) " +
      "VALUES ($1,$2,$3,$4,$5,$6,$7,'draft',$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING *",
      [quoteNo, es.customer_id, es.title || 'Quotation for ' + (custRes.rows[0] ? custRes.rows[0].name : ''), es.subtotal, es.discount_total, es.tax_total, es.grand_total, ctx.employee.id, es.valid_until, es.client_notes, es.terms, es.id, es.currency, es.discount_value, es.discount_type, es.tax_rate, JSON.stringify(es.payment_schedule || []), JSON.stringify(es.tax_components || [])]
    );
    var q = insertRes.rows[0];
    if (es.pay_methods) await documents.savePayMethods(client, 'quotations', q.id, { payMethods: es.pay_methods });
    await insertLineItems(client, 'quotation', q.id, items);
    await client.query("UPDATE estimates SET status = 'converted' WHERE id = $1", [es.id]);
    await audit(client, ctx, 'estimate.convert', 'estimate', es.id, 'Converted ' + es.estimate_no + ' to quotation ' + q.quote_no + '.');
    return q.id;
  });

  var quotationsService = require('./quotations.service');
  var final = await pool.query('SELECT * FROM quotations WHERE id = $1', [newQuoteId]);
  return quotationsService.rowToQuotation(pool, final.rows[0]);
}

module.exports = { list: list, create: create, setStatus: setStatus, update: update, remove: remove, convertToQuotation: convertToQuotation, revive: revive };
