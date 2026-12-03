var { pool } = require('../db/pool');
var { fail } = require('../utils/errors');
var { V } = require('../utils/validate');
var { buildLineItems, todayISO, addDays } = require('../utils/documents');
var poki = require('./poki.service');
var billing = require('./pokiBilling.service');
var invoicesService = require('./invoices.service');
var sharesService = require('./shares.service');

// Acting on a Poki invoice: preview, payment, void, share, and the one-off
// charges the automatic paths (rent run, meters, maintenance) don't cover.
//
// Rent and utility invoices are rows in the shared `invoices` table, so the
// payment, receipt and share-link machinery already built for Bamboo
// Products applies to them unchanged — recording a payment has to write a
// payment row, a receipt, and recompute the balance and status, and there
// should be exactly one implementation of that.
//
// The catch is permissions. Those services gate on invoice.manage, which is
// Bamboo Products' permission and which Poki's managers deliberately do not
// hold — granting it would hand them BPL's invoices too, defeating the
// company separation the whole module rests on. So each function here
// proves two things first (the caller holds poki.manage, AND the invoice
// actually belongs to Poki) and only then delegates through a context with
// that one permission added. See elevate() below.

// Every caller must pass through this. Checking company_id is what stops a
// Poki manager reaching a Bamboo Products invoice by passing its id to a
// /poki/ endpoint.
async function assertPokiInvoice(id) {
  var companyId = await poki.pokiCompanyId();
  var res = await pool.query('SELECT * FROM invoices WHERE id = $1', [id]);
  var inv = res.rows[0];
  if (!inv) fail('notfound', 'Invoice not found.');
  if (inv.company_id !== companyId) fail('notfound', 'Invoice not found.');
  return inv;
}

// A context that can do exactly one extra thing, used only after
// assertPokiInvoice has confirmed the target. Object.create keeps the real
// employee on the prototype chain, so audit entries still name the person
// who acted rather than an anonymous elevated principal.
function elevate(ctx) {
  var e = Object.create(ctx);
  e.can = function (perm) {
    if (perm === 'invoice.manage' || perm === 'invoice.read') return true;
    return ctx.can(perm);
  };
  return e;
}

// The only way to obtain an elevated context. Fusing the two checks with
// the elevation means a future endpoint physically cannot delegate without
// first proving both that the caller may manage Poki and that the invoice
// is Poki's — the previous shape left that to each call site remembering,
// which is the kind of discipline that holds until the day it doesn't.
async function actingOnPokiInvoice(ctx, id, fn) {
  poki.canManage(ctx);
  var inv = await assertPokiInvoice(id);
  return fn(elevate(ctx), inv);
}

// The letterhead of the company that issued the document. Poki heads its
// paperwork with its own wordmark and the office behind it, not the group's
// logo — a tenant's invoice has to say who is charging them.
async function letterhead(companyId) {
  var res = await pool.query(
    'SELECT name, legal_name, letterhead_subtitle, address, ghana_post_gps, phone, email, tax_id, invoice_footer ' +
    'FROM companies WHERE id = $1',
    [companyId]
  );
  var c = res.rows[0] || {};
  return {
    name: c.legal_name || c.name || '',
    subtitle: c.letterhead_subtitle || '',
    address: c.address || '',
    ghanaPostGps: c.ghana_post_gps || '',
    phone: c.phone || '',
    email: c.email || '',
    taxId: c.tax_id || '',
    invoiceFooter: c.invoice_footer || ''
  };
}

async function get(ctx, id) {
  poki.canRead(ctx);
  var inv = await assertPokiInvoice(id);
  var extra = await pool.query(
    'SELECT c.name AS customer_name, c.email, c.phone, c.address, l.booking_no, ' +
    '       u.code AS unit_code, p.name AS property_name ' +
    'FROM invoices i ' +
    'JOIN customers c ON c.id = i.customer_id ' +
    'LEFT JOIN poki_bookings l ON l.id = i.poki_booking_id ' +
    'LEFT JOIN poki_units u ON u.id = l.unit_id ' +
    'LEFT JOIN poki_properties p ON p.id = u.property_id ' +
    'WHERE i.id = $1',
    [id]
  );
  var x = extra.rows[0] || {};

  // The printable invoice has to be headed by the company that issued it.
  // Poki bills its own tenants under its own name and address, and an
  // invoice going out under "Bamboo Products Limited" would undo the whole
  // point of keeping the two businesses' books apart.
  return invoicesService.rowToInvoice(pool, inv, {
    company: await letterhead(inv.company_id),
    customerName: x.customer_name, customerEmail: x.email, customerPhone: x.phone, customerAddress: x.address,
    bookingNo: x.booking_no, unitCode: x.unit_code, propertyName: x.property_name,
    docKind: inv.doc_kind, periodStart: inv.period_start, periodEnd: inv.period_end
  });
}

async function recordPayment(ctx, id, p) {
  var result = await actingOnPokiInvoice(ctx, id, function (e) {
    return invoicesService.recordPayment(e, id, p);
  });

  // A booking's invoice carries its deposit as a line, so paying that
  // invoice IS handing over the deposit. Without this the deposit ledger and
  // the invoice would disagree — the invoice settled, the booking still
  // showing nothing held, and the end-of-tenancy refund calculated against
  // zero. Only on full settlement: a part payment cannot be assumed to have
  // covered the deposit line rather than the rent.
  // Only the booking's own (rent) invoice carries the deposit — a utility
  // bill settled says nothing about it — and only once every rent invoice
  // of the booking is settled.
  var inv = await pool.query(
    "SELECT poki_booking_id, balance_due, doc_kind, " +
    "  (SELECT count(*)::int FROM invoices o WHERE o.poki_booking_id = i.poki_booking_id AND o.doc_kind = 'rent' AND o.status <> 'void' AND o.balance_due > 0) AS open_rent " +
    'FROM invoices i WHERE id = $1', [id]);
  var row = inv.rows[0];
  if (row && row.poki_booking_id && row.doc_kind === 'rent' && Number(row.balance_due) <= 0 && row.open_rent === 0) {
    await pool.query(
      'UPDATE poki_bookings SET deposit_held = deposit_amount, updated_at = now() ' +
      'WHERE id = $1 AND deposit_held < deposit_amount', [row.poki_booking_id]);
  }
  return result;
}

// Voiding a bill raised from meter readings or recurring charges puts
// them back to not billed (invoices.service voidInvoice does it, for every
// void), so a bill raised by mistake can be raised again properly.
// reason (optional): why, kept in the audit log (the clean-up of old bills).
async function voidInvoice(ctx, id, reason) {
  return actingOnPokiInvoice(ctx, id, function (e) {
    return invoicesService.voidInvoice(e, id, reason);
  });
}

// Deleting a bill raised by mistake (DELETE /poki/invoices/:id): a utility,
// service charge (CAM), repair or other charge that nothing was ever paid
// or credited on — rent and deposit invoices follow their booking, and a
// bill with money on it keeps its record (void it). What it billed goes back
// to not billed, as voiding does: its meter readings, its recurring periods
// (the CAM falls due again), an empty unit's period, its unit's share of a
// shared building bill, a repair's charge. The number is not used again;
// the audit log keeps what it was.
var DELETABLE_KINDS = ['utility', 'cam', 'other', 'maintenance'];
async function remove(ctx, id) {
  poki.canManage(ctx);
  var inv = await assertPokiInvoice(id);
  if (DELETABLE_KINDS.indexOf(inv.doc_kind) < 0) fail('conflict', 'A ' + (inv.doc_kind === 'deposit' ? 'deposit' : 'rent') + ' invoice follows its booking: void it instead, or change the booking.');
  var { withTransaction } = require('../db/pool');
  var { audit } = require('../utils/audit');
  return withTransaction(async function (client) {
    var cur = (await client.query('SELECT * FROM invoices WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!cur) fail('notfound', 'Invoice not found.');
    if ((await client.query('SELECT 1 FROM payments WHERE invoice_id = $1 LIMIT 1', [id])).rows[0]) {
      fail('conflict', 'A payment is recorded on ' + cur.invoice_no + ', so it is kept for the record. Void it instead.');
    }
    if ((await client.query('SELECT 1 FROM credit_notes WHERE invoice_id = $1 LIMIT 1', [id])).rows[0]) {
      fail('conflict', cur.invoice_no + ' has a credit note, so it is kept for the record. Void it instead.');
    }
    var released = {
      readings: (await client.query('UPDATE poki_meter_readings SET invoice_id = NULL WHERE invoice_id = $1', [id])).rowCount,
      periods: await require('./pokiRecurring.service').release(client, id),
      shared: (await client.query('UPDATE poki_master_bills SET billed_at = NULL WHERE id = $1', [cur.poki_master_bill_id])).rowCount,
      emptyUnit: (await client.query('DELETE FROM poki_empty_unit_charges WHERE invoice_id = $1', [id])).rowCount
    };
    await client.query("DELETE FROM document_shares WHERE document_type = 'invoice' AND document_id = $1", [id]);
    await client.query("DELETE FROM document_line_items WHERE document_type = 'invoice' AND document_id = $1", [id]);
    await client.query('DELETE FROM invoices WHERE id = $1', [id]);
    await audit(client, ctx, 'poki.invoice.delete', 'invoice', id, 'Deleted ' + cur.invoice_no + ' (' + cur.doc_kind + ', ' + cur.currency + ' ' + Number(cur.grand_total).toFixed(2) +
      (cur.period_start ? ', ' + String(cur.period_start instanceof Date ? cur.period_start.toISOString() : cur.period_start).slice(0, 10) + ' – ' + String(cur.period_end instanceof Date ? cur.period_end.toISOString() : cur.period_end).slice(0, 10) : '') +
      '), raised by mistake' + (released.readings || released.periods || released.shared || released.emptyUnit
        ? ': ' + [released.readings ? released.readings + ' reading(s)' : '', released.periods ? released.periods + ' recurring period(s)' : '', released.shared ? 'its shared-bill share' : '', released.emptyUnit ? 'the empty unit\'s period' : ''].filter(Boolean).join(', ') + ' back to not billed'
        : '') + '.');
    return { deleted: true, invoiceNo: cur.invoice_no, released: released };
  });
}

async function createShareLink(ctx, id, expiresInDays) {
  return actingOnPokiInvoice(ctx, id, function (e) {
    return sharesService.createShareLink(e, 'invoice', id, expiresInDays);
  });
}

async function shareViaWhatsApp(ctx, id, url) {
  return actingOnPokiInvoice(ctx, id, function (e) {
    return sharesService.shareViaWhatsApp(e, 'invoice', id, url);
  });
}

// One-off charges: service charge, late fee, cleaning, damages — anything
// outside rent, metered utilities and maintenance recharges.
//
// Deliberately cannot raise doc_kind 'rent' or 'utility'. Those kinds carry
// bookkeeping the automatic paths own — a rent invoice advances its booking's
// next_invoice_on, a utility invoice marks meter readings billed — and an
// invoice created here would carry the label without the bookkeeping,
// leaving the rent run to bill the same period again.
var MANUAL_KINDS = ['other', 'deposit', 'maintenance'];

async function create(ctx, p) {
  poki.canManage(ctx);
  var companyId = await poki.pokiCompanyId();
  var docKind = V.oneOf(p.docKind || 'other', MANUAL_KINDS, 'Charge kind');

  var tenant = await pool.query(
    'SELECT t.id, c.id AS customer_id, c.name, c.preferred_currency ' +
    'FROM poki_tenants t JOIN customers c ON c.id = t.customer_id WHERE t.id = $1',
    [p.tenantId]
  );
  if (!tenant.rows[0]) fail('invalid', 'Choose a tenant from the Poki register.');

  // Attaching the booking is what makes the charge show up in that tenancy's
  // arrears rather than floating free of the unit it relates to.
  var bookingId = null;
  if (p.bookingId) {
    var booking = await pool.query(
      'SELECT l.id FROM poki_bookings l JOIN poki_units u ON u.id = l.unit_id ' +
      'JOIN poki_properties pr ON pr.id = u.property_id ' +
      'WHERE l.id = $1 AND l.tenant_id = $2 AND pr.company_id = $3',
      [p.bookingId, p.tenantId, companyId]
    );
    if (!booking.rows[0]) fail('invalid', 'That booking does not belong to this tenant.');
    bookingId = booking.rows[0].id;
  }

  var items = buildLineItems(p.items);
  var issuedAt = V.date(p.issuedAt || todayISO(), 'Issue date');
  var dueDate = V.date(p.dueDate || addDays(issuedAt, 14), 'Due date');
  if (dueDate < issuedAt) fail('invalid', 'The due date cannot be before the issue date.');

  var instructions = await billing.pokiPaymentInstructions();
  var { withTransaction } = require('../db/pool');
  var { audit } = require('../utils/audit');

  var inv = await withTransaction(async function (client) {
    var created = await billing.insertPokiInvoice(client, {
      customerId: tenant.rows[0].customer_id, companyId: companyId, docKind: docKind,
      bookingId: bookingId, items: items, issuedAt: issuedAt, dueDate: dueDate,
      currency: (p.currency || tenant.rows[0].preferred_currency || 'GHS').toUpperCase(),
      instructions: instructions, notes: (p.notes || '').trim(), terms: (p.terms || '').trim()
    });
    await audit(client, ctx, 'poki.invoice.create', 'invoice', created.id,
      'Raised ' + created.invoice_no + ' (' + docKind + ') for ' + tenant.rows[0].name +
      ' — ' + created.currency + ' ' + Number(created.grand_total).toLocaleString() + '.');
    return created;
  });

  return get(ctx, inv.id);
}

// Changing a bill after it was raised: its lines (wording, the working
// under them, quantity, rate; adding or taking one away), its due date and
// its note. The invoice keeps its number; balance and status follow the new
// total (the invoice_follows_money trigger). Not below what has been paid
// or credited on it — that is a credit note. Rent and deposit invoices
// follow their booking, so they are changed by changing the booking.
var EDITABLE_KINDS = ['utility', 'cam', 'other', 'maintenance', 'sale'];

async function update(ctx, id, p) {
  poki.canManage(ctx);
  var inv = await assertPokiInvoice(id);
  if (inv.status === 'void') fail('conflict', 'This invoice has been voided.');
  if (EDITABLE_KINDS.indexOf(inv.doc_kind) < 0) fail('conflict', 'A ' + inv.doc_kind + ' invoice follows its booking. Change the booking instead, and its invoice is updated with it.');
  var { withTransaction } = require('../db/pool');
  var { audit } = require('../utils/audit');
  var docs = require('../utils/documents');

  var items = p.items !== undefined ? buildLineItems(p.items) : null;
  var dueDate = p.dueDate ? V.date(p.dueDate, 'Due date') : String(inv.due_date).slice(0, 10);
  if (dueDate < String(inv.issued_at).slice(0, 10)) fail('invalid', 'The due date cannot be before the issue date.');
  var notes = p.notes !== undefined ? String(p.notes || '').trim() : inv.notes;

  await withTransaction(async function (client) {
    var cur = (await client.query('SELECT * FROM invoices WHERE id = $1 FOR UPDATE', [id])).rows[0];
    var before = Number(cur.grand_total);
    var totals = null;
    if (items) {
      totals = docs.computeDocTotals(items, null, 0);
      var floor = Number(cur.amount_paid) + Number(cur.credit_total || 0);
      if (totals.grandTotal + 0.005 < floor) {
        fail('invalid', 'The new total (' + cur.currency + ' ' + totals.grandTotal.toFixed(2) + ') is less than what has been paid or credited on this invoice (' +
          cur.currency + ' ' + floor.toFixed(2) + '). Lower it with a credit note instead, so the refund is on record.');
      }
      await client.query("DELETE FROM document_line_items WHERE document_type = 'invoice' AND document_id = $1", [id]);
      await docs.insertLineItems(client, 'invoice', id, items);
      await client.query('UPDATE invoices SET subtotal = $2, discount_total = $3, tax_total = $4, grand_total = $5 WHERE id = $1',
        [id, totals.subtotal, totals.discountTotal, totals.taxTotal, totals.grandTotal]);
    }
    await client.query('UPDATE invoices SET due_date = $2, notes = $3 WHERE id = $1', [id, dueDate, notes]);
    var what = [];
    if (totals) what.push(totals.grandTotal !== before ? 'total ' + before.toFixed(2) + ' to ' + totals.grandTotal.toFixed(2) : 'lines');
    if (dueDate !== String(cur.due_date).slice(0, 10)) what.push('due ' + dueDate);
    if (notes !== cur.notes) what.push('note');
    await audit(client, ctx, 'poki.invoice.update', 'invoice', id, 'Changed ' + cur.invoice_no + (what.length ? ': ' + what.join(', ') : '') + '.');
  });
  return get(ctx, id);
}

// Credit notes on a Poki bill (creditNotes.service.js): a booking cut
// short, a charge agreed down, and refunding what the tenant then overpaid.
async function listCreditNotes(ctx, id) {
  poki.canRead(ctx);
  await assertPokiInvoice(id);
  return require('./creditNotes.service').listRaw(id);
}
async function createCreditNote(ctx, id, p) {
  return actingOnPokiInvoice(ctx, id, function (e) {
    return require('./creditNotes.service').create(e, id, p);
  });
}

// Every payment on a booking's bills — its rent and deposit, utilities,
// service charge, repairs — oldest first, with its receipt, and for one
// reversed as recorded by mistake, who reversed it, when and why; the line
// that reverses one is left off (it is shown with the payment it cancels),
// and so are refunds (bookingRefunds).
// GET /poki/bookings/:id/payments, for the booking's window.
async function bookingPayments(ctx, bookingId) {
  poki.canRead(ctx);
  var companyId = await poki.pokiCompanyId();
  var b = (await pool.query(
    'SELECT l.id FROM poki_bookings l JOIN poki_units u ON u.id = l.unit_id JOIN poki_properties p ON p.id = u.property_id WHERE l.id = $1 AND p.company_id = $2',
    [bookingId, companyId])).rows[0];
  if (!b) fail('notfound', 'Booking not found.');
  var res = await pool.query(
    'SELECT pm.id, pm.date, pm.amount, pm.currency, pm.method, pm.reference, pm.source, pm.reversed_at, pm.reversal_reason, ' +
    '  i.id AS invoice_id, i.invoice_no, i.doc_kind, i.status AS invoice_status, i.balance_due, ' +
    "  e.first_name || ' ' || e.last_name AS received_by_name, rv.first_name || ' ' || rv.last_name AS reversed_by_name, " +
    '  r.receipt_no, r.cancelled_at AS receipt_cancelled_at, ' +
    "  EXISTS (SELECT 1 FROM payments x WHERE x.invoice_id = i.id AND x.source = 'refund') AS refunded_on_bill " +
    'FROM payments pm JOIN invoices i ON i.id = pm.invoice_id ' +
    'LEFT JOIN employees e ON e.id = pm.received_by LEFT JOIN employees rv ON rv.id = pm.reversed_by ' +
    'LEFT JOIN receipts r ON r.payment_id = pm.id ' +
    "WHERE i.poki_booking_id = $1 AND i.company_id = $2 AND pm.source NOT IN ('reversal', 'refund') " +
    'ORDER BY pm.date, i.invoice_no, pm.id', [bookingId, companyId]);
  return res.rows.map(function (r) {
    var amount = Number(r.amount);
    return {
      id: r.id, date: String(r.date instanceof Date ? r.date.toISOString() : r.date).slice(0, 10), amount: amount, currency: r.currency,
      method: r.method, reference: r.reference || '', source: r.source, receivedByName: r.received_by_name || '',
      invoiceId: r.invoice_id, invoiceNo: r.invoice_no, docKind: r.doc_kind, invoiceVoid: r.invoice_status === 'void', invoiceBalance: Number(r.balance_due),
      receiptNo: r.receipt_no || null, receiptCancelled: !!r.receipt_cancelled_at,
      refund: r.source === 'refund',
      reversed: r.reversed_at ? { at: r.reversed_at, byName: r.reversed_by_name || '', reason: r.reversal_reason || '' } : null,
      // Whether it may be reversed: a payment received by hand on a live bill
      // nothing was refunded from (that money did come in).
      canReverse: !r.reversed_at && amount > 0 && (r.source === 'manual') && r.invoice_status !== 'void' && !r.refunded_on_bill
    };
  });
}

// A booking's bills and the refunds made on them, for its window's Refunds
// (GET /poki/bookings/:id/refunds). Each bill: what it charges, what was
// taken off it (credit notes), paid, still owed — and what could be given
// back: what was paid on it, and what was paid over what it charges.
// Each refund: its credit note — what it took off the bill (charging less:
// leaving early, a price agreed down) and what it paid back, how, and why.
// A refund is made as a credit note on the bill
// (POST /poki/invoices/:id/credit-notes, creditNotes.service): one rule for
// every refund, the invoice and the money always agreeing. The deposit
// given back at the end is on the booking itself (refundDeposit).
async function bookingRefunds(ctx, bookingId) {
  poki.canRead(ctx);
  var companyId = await poki.pokiCompanyId();
  var b = (await pool.query(
    'SELECT l.id FROM poki_bookings l JOIN poki_units u ON u.id = l.unit_id JOIN poki_properties p ON p.id = u.property_id WHERE l.id = $1 AND p.company_id = $2',
    [bookingId, companyId])).rows[0];
  if (!b) fail('notfound', 'Booking not found.');
  var r2 = function (n) { return Math.round((Number(n) || 0) * 100) / 100; };
  var bills = (await pool.query(
    "SELECT id, invoice_no, doc_kind, currency, grand_total, credit_total, amount_paid, balance_due, issued_at FROM invoices " +
    "WHERE poki_booking_id = $1 AND company_id = $2 AND status <> 'void' ORDER BY issued_at, invoice_no", [bookingId, companyId])).rows.map(function (r) {
    var creditable = Math.max(0, r2(Number(r.grand_total) - Number(r.credit_total)));
    var paid = r2(r.amount_paid);
    return {
      id: r.id, invoiceNo: r.invoice_no, docKind: r.doc_kind, currency: r.currency,
      grandTotal: Number(r.grand_total), creditTotal: Number(r.credit_total), amountPaid: paid, balanceDue: Number(r.balance_due),
      creditable: creditable, overpaid: Math.max(0, r2(paid - creditable))
    };
  });
  var refunds = (await pool.query(
    'SELECT n.id, n.credit_no, n.created_at, n.amount, n.refund_amount, n.reason, n.currency, i.id AS invoice_id, i.invoice_no, i.doc_kind, ' +
    "  pm.method AS refund_method, pm.reference AS refund_reference, pm.date AS refund_date, e.first_name || ' ' || e.last_name AS by_name " +
    'FROM credit_notes n JOIN invoices i ON i.id = n.invoice_id ' +
    'LEFT JOIN payments pm ON pm.id = n.refund_payment_id LEFT JOIN employees e ON e.id = n.created_by ' +
    'WHERE i.poki_booking_id = $1 AND i.company_id = $2 ORDER BY n.created_at', [bookingId, companyId])).rows.map(function (r) {
    return {
      id: r.id, creditNo: r.credit_no, at: r.created_at,
      date: r.refund_date ? String(r.refund_date instanceof Date ? r.refund_date.toISOString() : r.refund_date).slice(0, 10) : String(new Date(r.created_at).toISOString()).slice(0, 10),
      taken: Number(r.amount), refunded: Number(r.refund_amount), currency: r.currency, reason: r.reason || '',
      method: r.refund_method || null, reference: r.refund_reference || '', byName: r.by_name || '',
      invoiceId: r.invoice_id, invoiceNo: r.invoice_no, docKind: r.doc_kind
    };
  });
  return { bills: bills, refunds: refunds };
}

// The refund receipt for the tenant (GET /poki/credit-notes/:id/refund-receipt):
// everything the printed receipt says — Poki's letterhead, the tenant, the
// booking and unit, the bill and what it charged before and after, how much
// was paid back, how, the reference, who paid it and why. Only a credit note
// on one of Poki's bills; its number is the receipt's.
async function refundReceipt(ctx, creditNoteId) {
  poki.canRead(ctx);
  var companyId = await poki.pokiCompanyId();
  var r = (await pool.query(
    'SELECT n.*, i.invoice_no, i.doc_kind, i.grand_total, i.balance_due, i.company_id, i.poki_booking_id, ' +
    '  c.name AS customer_name, c.phone AS customer_phone, c.email AS customer_email, c.address AS customer_address, ' +
    '  l.booking_no, u.code AS unit_code, pp.name AS property_name, ' +
    "  pm.method AS refund_method, pm.reference AS refund_reference, pm.date::text AS refund_date, e.first_name || ' ' || e.last_name AS by_name, " +
    // What the bill charged before this credit note: its total less the credit notes made before it.
    '  i.grand_total - coalesce((SELECT sum(o.amount) FROM credit_notes o WHERE o.invoice_id = n.invoice_id AND (o.created_at, o.id) < (n.created_at, n.id)), 0) AS charged_before ' +
    'FROM credit_notes n JOIN invoices i ON i.id = n.invoice_id JOIN customers c ON c.id = n.customer_id ' +
    'LEFT JOIN poki_bookings l ON l.id = i.poki_booking_id LEFT JOIN poki_units u ON u.id = l.unit_id LEFT JOIN poki_properties pp ON pp.id = u.property_id ' +
    'LEFT JOIN payments pm ON pm.id = n.refund_payment_id LEFT JOIN employees e ON e.id = n.created_by ' +
    'WHERE n.id = $1', [creditNoteId])).rows[0];
  if (!r || r.company_id !== companyId) fail('notfound', 'Refund not found.');
  var before = Number(r.charged_before);
  return {
    id: r.id, creditNo: r.credit_no, currency: r.currency,
    date: r.refund_date ? r.refund_date.slice(0, 10) : new Date(r.created_at).toISOString().slice(0, 10),
    company: await letterhead(r.company_id),
    tenantName: r.customer_name, tenantPhone: r.customer_phone || '', tenantEmail: r.customer_email || '', tenantAddress: r.customer_address || '',
    bookingNo: r.booking_no || null, unitCode: r.unit_code || null, propertyName: r.property_name || null,
    invoiceNo: r.invoice_no, docKind: r.doc_kind,
    chargedBefore: before, taken: Number(r.amount), chargedAfter: Math.round((before - Number(r.amount)) * 100) / 100,
    refunded: Number(r.refund_amount), method: r.refund_method || null, reference: r.refund_reference || '',
    reason: r.reason || '', paidByName: r.by_name || '', balanceNow: Number(r.balance_due)
  };
}

// Reversing a payment recorded by mistake on one of Poki's bills
// (POST /poki/payments/:id/reverse { reason }): the tenant owes it again.
// payments.service reverse does it; this proves the payment is on a Poki
// invoice and the caller manages Poki first (actingOnPokiInvoice).
async function reversePayment(ctx, paymentId, p) {
  var pay = (await pool.query('SELECT invoice_id FROM payments WHERE id = $1', [paymentId])).rows[0];
  if (!pay) fail('notfound', 'Payment not found.');
  return actingOnPokiInvoice(ctx, pay.invoice_id, function (e) {
    return require('./payments.service').reverse(e, paymentId, p);
  });
}

module.exports = {
  bookingPayments: bookingPayments, reversePayment: reversePayment, bookingRefunds: bookingRefunds, refundReceipt: refundReceipt,
  remove: remove,
  get: get, recordPayment: recordPayment, voidInvoice: voidInvoice,
  listCreditNotes: listCreditNotes, createCreditNote: createCreditNote,
  createShareLink: createShareLink, shareViaWhatsApp: shareViaWhatsApp,
  create: create, update: update, MANUAL_KINDS: MANUAL_KINDS, letterhead: letterhead
};
