var { pool, withTransaction } = require('../db/pool');
var { fail } = require('../utils/errors');
var { audit } = require('../utils/audit');
var { bplScopeClause, todayISO } = require('../utils/documents');
var { V } = require('../utils/validate');

// kernel.js: handlers['payments.list']
// Bamboo Products' payments only, the same invoices the Invoices page
// lists; alongside each, how to reach the client, where its invoice now
// stands and the receipt it produced.
async function list(ctx) {
  if (!ctx.can('invoice.read')) fail('forbidden', 'Your role does not allow this action (invoice.read).');
  var res = await pool.query(
    'SELECT pm.*, i.invoice_no, i.status AS invoice_status, i.balance_due, i.grand_total, c.name AS customer_name, c.phone AS customer_phone, c.email AS customer_email, ' +
    '  e.first_name, e.last_name, r.id AS receipt_id, r.receipt_no, r.balance_after, r.cancelled_at AS receipt_cancelled_at, ' +
    "  rv.first_name || ' ' || rv.last_name AS reversed_by_name FROM payments pm " +
    'JOIN invoices i ON i.id = pm.invoice_id JOIN customers c ON c.id = pm.customer_id JOIN employees e ON e.id = pm.received_by ' +
    'LEFT JOIN receipts r ON r.payment_id = pm.id LEFT JOIN employees rv ON rv.id = pm.reversed_by ' +
    'WHERE ' + bplScopeClause('i') + ' ORDER BY pm.date DESC, r.receipt_no DESC NULLS LAST'
  );
  return res.rows.map(function (r) {
    return {
      id: r.id, invoiceId: r.invoice_id, customerId: r.customer_id, date: r.date, amount: Number(r.amount), currency: r.currency,
      method: r.method, reference: r.reference, receivedBy: r.received_by, notes: r.notes, source: r.source,
      invoiceNo: r.invoice_no, customerName: r.customer_name, receivedByName: r.first_name + ' ' + r.last_name,
      customerPhone: r.customer_phone || '', customerEmail: r.customer_email || '',
      invoiceStatus: r.invoice_status, invoiceBalance: Number(r.balance_due), invoiceTotal: Number(r.grand_total),
      receiptId: r.receipt_id || null, receiptNo: r.receipt_no || null, balanceAfter: r.balance_after == null ? null : Number(r.balance_after),
      receiptCancelled: !!r.receipt_cancelled_at,
      // Reversed by mistake (reverse below): when, by whom and why; and the line that cancels one out.
      reversed: r.reversed_at ? { at: r.reversed_at, byName: r.reversed_by_name || '', reason: r.reversal_reason || '' } : null,
      reversal: r.source === 'reversal', reversesPaymentId: r.reverses_payment_id || null
    };
  });
}

// kernel.js: handlers['payments.delete']
// Taking a payment off puts its amount back on the invoice and removes its
// receipt, all at once, with the invoice locked so a payment recorded at
// the same moment can't be lost.
async function remove(ctx, id) {
  if (!ctx.can('invoice.manage')) fail('forbidden', 'Your role does not allow this action (invoice.manage).');
  return withTransaction(async function (client) {
    var pay = (await client.query('SELECT * FROM payments WHERE id = $1', [id])).rows[0];
    if (!pay) fail('notfound', 'Payment not found.');
    if (pay.reversed_at || pay.source === 'reversal') fail('conflict', 'This payment was reversed, and a reversal keeps its record: it can\'t be deleted.');
    var i = (await client.query('SELECT * FROM invoices WHERE id = $1 FOR UPDATE', [pay.invoice_id])).rows[0];
    if (!i) fail('notfound', 'Related invoice not found.');

    await client.query('DELETE FROM receipts WHERE payment_id = $1', [id]);
    await client.query('DELETE FROM payments WHERE id = $1', [id]);

    var amountPaid = Math.max(0, Math.round((Number(i.amount_paid) - Number(pay.amount)) * 100) / 100);
    var balanceDue = Math.round((Number(i.grand_total) - amountPaid) * 100) / 100;
    var status = balanceDue <= 0.01 ? 'paid' : (amountPaid > 0 ? 'partially_paid' : 'unpaid');
    var paidAt = status === 'paid' ? i.paid_at : null;
    await client.query('UPDATE invoices SET amount_paid = $1, balance_due = $2, status = $3, paid_at = $4 WHERE id = $5', [amountPaid, balanceDue, status, paidAt, i.id]);

    await audit(client, ctx, 'payment.delete', 'invoice', i.id, 'Removed ' + pay.currency + ' ' + Number(pay.amount).toLocaleString() + ' payment from ' + i.invoice_no + '.');
    return true;
  });
}

function dateOnly(d) { return d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10); }

// A payment put on the wrong day — recorded late with today's date, or
// settled in a clean-up — moves to the day the money actually came in.
// Its receipt moves with it, a fully paid invoice's paid date follows, and
// the audit log keeps the old date, the new one and why. Square's payments
// keep Square's date (the next import would put it back), and a refund
// keeps its credit note's.
async function changeDate(ctx, id, p) {
  p = p || {};
  var date = V.date(p.date, 'Payment date');
  if (date > todayISO()) fail('invalid', 'The payment date cannot be in the future.');
  var reason = V.text(p.reason, 'Reason', 300);
  return withTransaction(async function (client) {
    var pay = (await client.query(
      'SELECT pm.*, i.invoice_no, i.company_id, i.status AS invoice_status, c.name AS customer_name FROM payments pm ' +
      'JOIN invoices i ON i.id = pm.invoice_id JOIN customers c ON c.id = pm.customer_id WHERE pm.id = $1 FOR UPDATE OF pm', [id])).rows[0];
    if (!pay) fail('notfound', 'Payment not found.');
    if (!ctx.can('invoice.manage')) {
      // Poki's rent side: whoever manages Poki moves Poki's payments.
      var pokiId = ctx.can('poki.manage') ? await require('./poki.service').pokiCompanyIdOrNone() : null;
      if (!pokiId || pay.company_id !== pokiId) fail('forbidden', 'Your role does not allow this action (invoice.manage).');
    }
    if (pay.source === 'square') fail('conflict', 'This payment came from Square, and the next Square import would put its date back. Change it in Square.');
    if (pay.source === 'refund') fail('conflict', 'This is a refund; its date is its credit note\'s.');
    if (pay.source === 'reversal') fail('conflict', 'This line reverses a payment and keeps that payment\'s date: move the payment instead.');
    var was = dateOnly(pay.date);
    if (was === date) fail('invalid', 'The payment is already on that date.');

    await client.query('UPDATE payments SET date = $2 WHERE id = $1', [id, date]);
    await client.query('UPDATE receipts SET date = $2 WHERE payment_id = $1', [id, date]);
    // A reversed payment's reversal stays on the same day as it.
    await client.query('UPDATE payments SET date = $2 WHERE reverses_payment_id = $1', [id, date]);
    if (pay.invoice_status === 'paid') {
      await client.query('UPDATE invoices SET paid_at = (SELECT max(date) FROM payments WHERE invoice_id = $1 AND amount > 0) WHERE id = $1', [pay.invoice_id]);
    }
    await audit(client, ctx, 'payment.redate', 'invoice', pay.invoice_id,
      'Moved the ' + pay.currency + ' ' + Number(pay.amount).toLocaleString() + ' payment on ' + pay.invoice_no + ' (' + pay.customer_name + ') from ' + was + ' to ' + date + ': ' + reason);
    return { id: id, invoiceId: pay.invoice_id, date: date, was: was };
  });
}

// Reversing a payment recorded by mistake — rent marked paid that never
// came in, an amount typed twice, a payment on the wrong invoice — so the
// customer (a tenant) owes it again. Unlike deleting, nothing is lost: the
// payment stays, marked reversed with who did it, when and why; a reversal
// line (a negative payment, as a refund is) cancels it out on the day it
// was recorded, so that day's takings and every total that adds payments up
// come out right; its receipt is kept and marked cancelled; and the invoice
// owes the amount again (invoices_follow_money). On a booking's rent
// invoice, a deposit taken as held when the invoice was settled is no longer
// held (pokiInvoices.recordPayment). Money that really moved is not reversed
// here: a refund is undone with its credit note, an online (Paystack) or
// Square payment is refunded with a credit note.
// p: { reason } (required). Who: invoice.manage, or poki.manage for Poki's
// invoices (pokiInvoices.reversePayment checks it is Poki's).
async function reverse(ctx, id, p) {
  p = p || {};
  var reason = V.text(p.reason, 'Reason', 300);
  return withTransaction(async function (client) {
    var pay = (await client.query(
      'SELECT pm.*, i.invoice_no, i.company_id, c.name AS customer_name FROM payments pm ' +
      'JOIN invoices i ON i.id = pm.invoice_id JOIN customers c ON c.id = pm.customer_id WHERE pm.id = $1 FOR UPDATE OF pm', [id])).rows[0];
    if (!pay) fail('notfound', 'Payment not found.');
    if (!ctx.can('invoice.manage')) {
      var pokiId = ctx.can('poki.manage') ? await require('./poki.service').pokiCompanyIdOrNone() : null;
      if (!pokiId || pay.company_id !== pokiId) fail('forbidden', 'Your role does not allow this action (invoice.manage).');
    }
    if (pay.reversed_at) fail('conflict', 'This payment has already been reversed.');
    if (pay.source === 'reversal') fail('conflict', 'This line is itself a reversal.');
    if (pay.source === 'refund') fail('conflict', 'This is a refund: undo it with its credit note, not by reversing it.');
    if (pay.source === 'online') fail('conflict', 'This payment came in online, so the money really arrived: give it back with a credit note and a refund instead.');
    if (pay.source === 'square') fail('conflict', 'This payment came from Square, and the next Square import would bring it back: refund it in Square.');
    var amount = Number(pay.amount);
    if (!(amount > 0)) fail('invalid', 'Only a payment received can be reversed.');

    var i = (await client.query('SELECT * FROM invoices WHERE id = $1 FOR UPDATE', [pay.invoice_id])).rows[0];
    if (!i) fail('notfound', 'Related invoice not found.');
    if (i.status === 'void') fail('conflict', 'Its invoice ' + i.invoice_no + ' has been voided: there is nothing left to owe on it.');
    if (Number(i.amount_paid) - amount < -0.005) {
      fail('conflict', 'Part of what was paid on ' + i.invoice_no + ' has been refunded, so this payment can\'t be taken off in full. Undo that refund\'s credit note first.');
    }
    var day = dateOnly(pay.date);
    var reversalId = (await client.query(
      "INSERT INTO payments (invoice_id, customer_id, date, amount, currency, method, reference, received_by, notes, source, reverses_payment_id) " +
      "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'reversal',$10) RETURNING id",
      [i.id, pay.customer_id, day, -amount, pay.currency, pay.method, pay.reference || '', ctx.employee.id, 'Reversal: ' + reason, pay.id])).rows[0].id;
    await client.query('UPDATE payments SET reversed_at = now(), reversed_by = $2, reversal_reason = $3 WHERE id = $1', [id, ctx.employee.id, reason]);
    var receipt = (await client.query(
      'UPDATE receipts SET cancelled_at = now(), cancel_reason = $2 WHERE payment_id = $1 AND cancelled_at IS NULL RETURNING receipt_no',
      [id, 'Payment reversed: ' + reason])).rows[0];
    // Balance and status follow (invoices_follow_money).
    var after = (await client.query('UPDATE invoices SET amount_paid = amount_paid - $2 WHERE id = $1 RETURNING *', [i.id, amount])).rows[0];

    // A booking's deposit counted as held when its rent invoice was settled:
    // with that invoice owing again, only a deposit carried over from the
    // booking before it is still held (not one already given back).
    if (after.poki_booking_id && after.doc_kind === 'rent' && Number(after.balance_due) > 0) {
      await client.query(
        'UPDATE poki_bookings b SET deposit_held = LEAST(b.deposit_held, GREATEST(0, b.deposit_amount - coalesce((' +
        "  SELECT sum(qty * unit_price) FROM document_line_items WHERE document_type = 'invoice' AND document_id = $2 AND description LIKE 'Security deposit%'), 0))), updated_at = now() " +
        'WHERE b.id = $1 AND coalesce(b.deposit_refunded, 0) = 0', [after.poki_booking_id, after.id]);
    }

    await audit(client, ctx, 'payment.reverse', 'invoice', i.id,
      'Reversed the ' + pay.currency + ' ' + amount.toLocaleString() + ' payment of ' + day + ' on ' + i.invoice_no + ' (' + pay.customer_name + ')' +
      (receipt ? ', receipt ' + receipt.receipt_no + ' cancelled' : '') + ': ' + reason + '. ' + i.invoice_no + ' now has ' + pay.currency + ' ' + Number(after.balance_due).toLocaleString() + ' to pay.');
    return {
      paymentId: id, reversalId: reversalId, invoiceId: i.id, invoiceNo: i.invoice_no, amount: amount, currency: pay.currency, date: day,
      receiptNo: receipt ? receipt.receipt_no : null, balanceDue: Number(after.balance_due), status: after.status, customerName: pay.customer_name
    };
  });
}

module.exports = { list: list, remove: remove, changeDate: changeDate, reverse: reverse };
