var { pool } = require('../db/pool');
var { fail } = require('../utils/errors');
var { bplScopeClause } = require('../utils/documents');

// kernel.js: handlers['receipts.list']
// Bamboo Products' receipts only, like the Invoices and Payments pages,
// with the client's contact details and the invoice's total.
async function list(ctx) {
  if (!ctx.can('invoice.read')) fail('forbidden', 'Your role does not allow this action (invoice.read).');
  var res = await pool.query(
    'SELECT r.*, i.invoice_no, i.currency, i.grand_total, i.status AS invoice_status, c.name AS customer_name, c.billing_address, c.address, c.phone AS customer_phone, c.email AS customer_email, ' +
    '  e.first_name, e.last_name FROM receipts r ' +
    'JOIN invoices i ON i.id = r.invoice_id JOIN customers c ON c.id = r.customer_id JOIN employees e ON e.id = r.received_by ' +
    'WHERE ' + bplScopeClause('i') + ' ORDER BY r.date DESC, r.receipt_no DESC'
  );
  return res.rows.map(function (r) {
    return {
      id: r.id, receiptNo: r.receipt_no, paymentId: r.payment_id, invoiceId: r.invoice_id, customerId: r.customer_id,
      date: r.date, amount: Number(r.amount), currency: r.currency, method: r.method, reference: r.reference, balanceAfter: Number(r.balance_after), receivedBy: r.received_by,
      invoiceNo: r.invoice_no, customerName: r.customer_name, customerAddress: r.billing_address || r.address || '',
      customerPhone: r.customer_phone || '', customerEmail: r.customer_email || '',
      invoiceTotal: Number(r.grand_total), invoiceStatus: r.invoice_status,
      receivedByName: r.first_name + ' ' + r.last_name,
      // Its payment reversed as recorded by mistake (payments.service reverse).
      cancelled: r.cancelled_at ? { at: r.cancelled_at, reason: r.cancel_reason || '' } : null
    };
  });
}

// ── refund receipts ─────────────────────────────────────────────────────
// A refund is money going back to a customer or a tenant: a credit note
// with a refund (creditNotes.service). Each has a receipt — the other way
// round from a payment's: paid TO them, with what the invoice charged
// before and after, how it went back and why, and lines to sign for it
// (components/RefundReceiptPreview.jsx). Listed on the Receipts page apart
// from the payments' receipts, so the money received stays as it was.
// Who sees which: Bamboo Products' refunds with invoice.read; Poki's (its
// tenants') with poki.read — each company's books stay its own.
function seesBpl(ctx) { return ctx.can('invoice.read'); }
function seesPoki(ctx) { return ctx.can('poki.read') || ctx.can('poki.manage'); }

var REFUND_SELECT =
  'SELECT n.*, i.invoice_no, i.doc_kind, i.grand_total, i.balance_due, i.company_id AS invoice_company_id, ' +
  "  coalesce(i.company_id, (SELECT id FROM companies WHERE code = 'BPL')) AS company_id, co.name AS company_name, co.code AS company_code, " +
  '  c.name AS customer_name, c.phone AS customer_phone, c.email AS customer_email, c.address AS customer_address, ' +
  '  l.booking_no, u.code AS unit_code, pp.name AS property_name, ' +
  "  pm.method AS refund_method, pm.reference AS refund_reference, pm.date::text AS refund_date, e.first_name || ' ' || e.last_name AS by_name, " +
  // What the invoice charged before this credit note: its total less the credit notes made before it.
  '  i.grand_total - coalesce((SELECT sum(o.amount) FROM credit_notes o WHERE o.invoice_id = n.invoice_id AND (o.created_at, o.id) < (n.created_at, n.id)), 0) AS charged_before ' +
  'FROM credit_notes n JOIN invoices i ON i.id = n.invoice_id JOIN customers c ON c.id = n.customer_id ' +
  "LEFT JOIN companies co ON co.id = coalesce(i.company_id, (SELECT id FROM companies WHERE code = 'BPL')) " +
  'LEFT JOIN poki_bookings l ON l.id = i.poki_booking_id LEFT JOIN poki_units u ON u.id = l.unit_id LEFT JOIN poki_properties pp ON pp.id = u.property_id ' +
  'LEFT JOIN payments pm ON pm.id = n.refund_payment_id LEFT JOIN employees e ON e.id = n.created_by ';

function shapeRefund(r, pokiId) {
  var before = Number(r.charged_before);
  return {
    id: r.id, creditNo: r.credit_no, currency: r.currency,
    date: r.refund_date ? r.refund_date.slice(0, 10) : new Date(r.created_at).toISOString().slice(0, 10),
    company: { id: r.company_id, code: r.company_code || null, name: r.company_name || '', poki: r.company_id === pokiId },
    customerName: r.customer_name, customerPhone: r.customer_phone || '', customerEmail: r.customer_email || '', customerAddress: r.customer_address || '',
    tenantName: r.customer_name, tenantPhone: r.customer_phone || '', tenantEmail: r.customer_email || '', tenantAddress: r.customer_address || '',
    bookingNo: r.booking_no || null, unitCode: r.unit_code || null, propertyName: r.property_name || null,
    invoiceId: r.invoice_id, invoiceNo: r.invoice_no, docKind: r.doc_kind,
    chargedBefore: before, taken: Number(r.amount), chargedAfter: Math.round((before - Number(r.amount)) * 100) / 100,
    refunded: Number(r.refund_amount), method: r.refund_method || null, reference: r.refund_reference || '',
    reason: r.reason || '', paidByName: r.by_name || '', balanceNow: Number(r.balance_due)
  };
}

// GET /receipts/refunds — every refund the viewer may see, newest first.
async function refunds(ctx) {
  var bpl = seesBpl(ctx), pk = seesPoki(ctx);
  if (!bpl && !pk) fail('forbidden', 'Your role does not allow this action (invoice.read).');
  var pokiId = await require('./poki.service').pokiCompanyIdOrNone();
  var where = [];
  if (bpl) where.push(bplScopeClause('i'));
  if (pk && pokiId) where.push('i.company_id = $1');
  var rows = (await pool.query(REFUND_SELECT + 'WHERE n.refund_amount > 0 AND (' + where.join(' OR ') + ') ORDER BY coalesce(pm.date, n.created_at::date) DESC, n.credit_no DESC',
    pk && pokiId ? [pokiId] : [])).rows;
  return rows.map(function (r) { return shapeRefund(r, pokiId); });
}

// One customer's refunds (a Poki tenant's, for their file), newest first —
// only for whoever may see that company.
async function refundsOfCustomer(ctx, customerId, companyId) {
  var pokiId = await require('./poki.service').pokiCompanyIdOrNone();
  var isPoki = companyId === pokiId;
  if (isPoki ? !seesPoki(ctx) : !seesBpl(ctx)) fail('forbidden', 'Your role does not allow this action (' + (isPoki ? 'poki.read' : 'invoice.read') + ').');
  var rows = (await pool.query(REFUND_SELECT + 'WHERE n.refund_amount > 0 AND n.customer_id = $1 AND ' + (isPoki ? 'i.company_id = $2' : bplScopeClause('i')) +
    ' ORDER BY coalesce(pm.date, n.created_at::date) DESC, n.credit_no DESC', isPoki ? [customerId, pokiId] : [customerId])).rows;
  return rows.map(function (r) { return shapeRefund(r, pokiId); });
}

// GET /receipts/refunds/:id — one refund receipt, with the letterhead of
// the company that billed them (Poki's for a tenant). The viewer must see
// that company (above); only: Poki's (pokiOnly) for the Poki route.
async function refundReceipt(ctx, id, pokiOnly) {
  if (!/^[0-9a-f-]{36}$/i.test(String(id))) fail('notfound', 'Refund not found.');
  var pokiId = await require('./poki.service').pokiCompanyIdOrNone();
  var r = (await pool.query(REFUND_SELECT + 'WHERE n.id = $1', [id])).rows[0];
  if (!r || (pokiOnly && r.company_id !== pokiId)) fail('notfound', 'Refund not found.');
  var isPoki = r.company_id === pokiId;
  if (isPoki ? !seesPoki(ctx) : !seesBpl(ctx)) fail('forbidden', 'Your role does not allow this action (' + (isPoki ? 'poki.read' : 'invoice.read') + ').');
  var out = shapeRefund(r, pokiId);
  out.company = Object.assign(out.company, await require('./pokiInvoices.service').letterhead(r.company_id));
  return out;
}

module.exports = { list: list, refunds: refunds, refundReceipt: refundReceipt, refundsOfCustomer: refundsOfCustomer };
