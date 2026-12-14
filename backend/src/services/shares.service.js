var crypto = require('crypto');
var config = require('../config');
var { pool } = require('../db/pool');
var { fail } = require('../utils/errors');

// A shareable, unauthenticated read-only link for a quotation/estimate/
// invoice — Square's "Share link" option in its Finish & Share step. The
// token is the only thing standing between anyone with the link and the
// document, so it's a long random value (never a sequential id), and
// getSharedDocument() below returns only what a customer should see:
// no employee names, no internal audit trail, no permission-gated fields.
var TABLE_BY_TYPE = { quotation: 'quotations', estimate: 'estimates', invoice: 'invoices' };
var MANAGE_PERM_BY_TYPE = { quotation: 'quotation.manage', estimate: 'quotation.manage', invoice: 'invoice.manage' };
var VALID_TYPES = Object.keys(TABLE_BY_TYPE);

// See migration 0060. 30 days is both the default and the ceiling.
var SHARE_DEFAULT_DAYS = 30;
var SHARE_MAX_DAYS = 30;

async function createShareLink(ctx, documentType, documentId, expiresInDays) {
  if (VALID_TYPES.indexOf(documentType) < 0) fail('invalid', 'Unknown document type.');
  if (!ctx.can(MANAGE_PERM_BY_TYPE[documentType])) fail('forbidden', 'Your role does not allow this action.');
  var exists = await pool.query('SELECT id FROM ' + TABLE_BY_TYPE[documentType] + ' WHERE id = $1', [documentId]);
  if (!exists.rows[0]) fail('notfound', 'Document not found.');

  // Always expires. A share link is a bearer URL to the customer's contact
  // details and the document's figures, so a perpetual one is a standing
  // grant to anyone it is ever forwarded to. Absent or unparseable means
  // the default, not "forever"; anything above the ceiling is clamped
  // rather than rejected, so an old client asking for no expiry gets 30
  // days instead of an error.
  var requested = Number(expiresInDays);
  var days = Number.isFinite(requested) && requested > 0
    ? Math.min(SHARE_MAX_DAYS, Math.max(1, Math.floor(requested)))
    : SHARE_DEFAULT_DAYS;
  var expiresAt = new Date(Date.now() + days * 86400000);
  var token = crypto.randomBytes(24).toString('base64url');

  var res = await pool.query(
    'INSERT INTO document_shares (token, document_type, document_id, expires_at, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *',
    [token, documentType, documentId, expiresAt, ctx.employee.id]
  );
  return { token: res.rows[0].token, expiresAt: res.rows[0].expires_at };
}

// A link made by the OS itself, for an email it is sending (a customer's
// invoice in a reminder or with its preview). Whoever asked has already been
// checked; employeeId is null when nobody asked (automatic emails).
async function issueLink(documentType, documentId, days, employeeId) {
  if (VALID_TYPES.indexOf(documentType) < 0) fail('invalid', 'Unknown document type.');
  var token = crypto.randomBytes(24).toString('base64url');
  var expiresAt = new Date(Date.now() + Math.min(SHARE_MAX_DAYS, Math.max(1, days || SHARE_DEFAULT_DAYS)) * 86400000);
  await pool.query(
    'INSERT INTO document_shares (token, document_type, document_id, expires_at, created_by) VALUES ($1,$2,$3,$4,$5)',
    [token, documentType, documentId, expiresAt, employeeId || null]
  );
  return { token: token, expiresAt: expiresAt };
}

// The links a customer already has for a document, open again — a revived
// quotation, estimate or invoice (their services' revive): until the end of
// untilDay, and at most SHARE_MAX_DAYS from now, as any link. Returns how
// many were opened again and until when.
async function reopenLinks(db, documentType, documentId, untilDay) {
  var cap = new Date(Date.now() + SHARE_MAX_DAYS * 86400000);
  var until = untilDay ? new Date(String(untilDay).slice(0, 10) + 'T23:59:59Z') : cap;
  if (!(until <= cap)) until = cap;
  var r = await (db || pool).query(
    'UPDATE document_shares SET expires_at = $3 WHERE document_type = $1 AND document_id = $2 AND expires_at < $3',
    [documentType, documentId, until]);
  return { links: r.rowCount, until: until };
}

// Normalizes the three slightly different row shapes into one view model —
// exactly what the public preview page (and nothing more) needs.
async function getSharedDocument(token) {
  var shareRes = await pool.query('SELECT * FROM document_shares WHERE token = $1', [token]);
  var share = shareRes.rows[0];
  if (!share) fail('notfound', 'This link is invalid or has been removed.');
  if (share.expires_at && new Date(share.expires_at) < new Date()) fail('notfound', 'This link has expired — ask for a new one.');
  var view = await documentView(share.document_type, share.document_id);
  // What the emailed PDF also needs (documentPdf.service.js) but the page
  // behind the link has no use for. An invoice's payment instructions stay:
  // the customer pays from that page, so it says how, as the PDF does.
  delete view.companyId; delete view.documentId;
  if (view.documentType !== 'invoice') delete view.bankInstructions;
  // Opened: the document says it was seen (a quotation sent becomes viewed).
  await require('./documentAnswers.service').seen(share.document_type, share.document_id);
  return view;
}

// The customer's view of one document, by type and id: the page behind a
// share link, and the PDF emailed to the customer (documentPdf.service.js).
// companyId and bankInstructions are for the PDF.
async function documentView(documentType, documentId) {
  if (VALID_TYPES.indexOf(documentType) < 0) fail('invalid', 'Unknown document type.');
  var share = { document_type: documentType, document_id: documentId };
  var docRes = await pool.query('SELECT * FROM ' + TABLE_BY_TYPE[share.document_type] + ' WHERE id = $1', [share.document_id]);
  var d = docRes.rows[0];
  if (!d) fail('notfound', 'This document no longer exists.');

  var itemsRes = await pool.query(
    'SELECT * FROM document_line_items WHERE document_type = $1 AND document_id = $2 ORDER BY sort_order',
    [share.document_type, share.document_id]
  );
  var items = itemsRes.rows.map(function (r) {
    return { description: r.description, notes: r.notes, qty: Number(r.qty), unit: r.unit, unitPrice: Number(r.unit_price), discount: Number(r.discount), discountType: r.discount_type, taxRate: Number(r.tax_rate), packageLabel: r.package_label || '', optionKey: r.option_key || '' };
  });
  // A quotation's options for the customer to choose from (migration 0193).
  var options = share.document_type === 'quotation' && (d.options || []).length ? require('./quotations.service').optionsOut(d, items) : [];

  // The customer's full details for the Customer box (lib/customerLines.js on the page, customerLines in the PDF).
  var custRes = await pool.query('SELECT name, contact_person, email, phone, address, billing_address, location, tax_id FROM customers WHERE id = $1', [d.customer_id]);
  var c0 = custRes.rows[0] || {};
  var cust = { name: c0.name || '', contactPerson: c0.contact_person || '', email: c0.email || '', phone: c0.phone || '', address: c0.address || '',
    billingAddress: c0.billing_address || '', location: c0.location || '', taxId: c0.tax_id || '' };

  var docNo = share.document_type === 'quotation' ? d.quote_no : share.document_type === 'estimate' ? d.estimate_no : d.invoice_no;
  var dateValue = share.document_type === 'invoice' ? d.issued_at : d.created_at;
  // Payments belong on the customer's copy of an invoice: a balance is a
  // claim, and the payments behind it are the evidence for it.
  var payments = [];
  if (share.document_type === 'invoice') {
    var payRes = await pool.query(
      'SELECT date, amount, method, reference, source FROM payments WHERE invoice_id = $1 ORDER BY date, id',
      [share.document_id]);
    payments = payRes.rows.map(function (r) {
      return { date: r.date, amount: Number(r.amount), method: r.method, reference: r.reference || '', refund: r.source === 'refund' };
    });
  }

  var notes = share.document_type === 'estimate' ? d.client_notes : d.notes;

  // The customer's answer to an estimate or a quotation (approved with their
  // signature, declined, changes asked for), and whether they may still
  // answer; on an invoice, paying it online (documentAnswers / invoicePay).
  var answer = null, answerState = null, pay = null;
  if (share.document_type !== 'invoice') {
    var answers = require('./documentAnswers.service');
    answer = await answers.latest(share.document_type, d.id);
    answerState = answers.openFor(share.document_type, d, answer);
    // A quotation approved and invoiced at once for its deposit: the
    // invoice's link, to pay it (documentAnswers invoiceOnApproval).
    if (d.pay_share_id) {
      var ps = (await pool.query(
        'SELECT s.token, s.expires_at, i.invoice_no, i.status, i.balance_due, i.amount_paid, i.payment_schedule, i.grand_total FROM document_shares s JOIN invoices i ON i.id = s.document_id ' +
        "WHERE s.id = $1 AND s.document_type = 'invoice'", [d.pay_share_id])).rows[0];
      if (ps && ps.status !== 'void' && !(ps.expires_at && new Date(ps.expires_at) < new Date())) {
        var sched = Array.isArray(ps.payment_schedule) ? ps.payment_schedule : [];
        pay = { invoice: { token: ps.token, invoiceNo: ps.invoice_no, paid: ps.status === 'paid', balance: Number(ps.balance_due), amountPaid: Number(ps.amount_paid),
          deposit: sched.length > 1 ? Number(sched[0].amount || 0) : null, depositPaid: sched.length > 1 && Number(ps.amount_paid) + 0.009 >= Number(sched[0].amount || 0) } };
      }
    }
  } else {
    pay = await require('./invoicePay.service').viewFor(d);
  }

  // A Poki letting offer names the unit on offer.
  var unit = null;
  if (d.poki_unit_id) {
    var u = (await pool.query(
      'SELECT u.code, u.name, p.name AS property_name FROM poki_units u LEFT JOIN poki_properties p ON p.id = u.property_id WHERE u.id = $1',
      [d.poki_unit_id])).rows[0];
    if (u) unit = { code: u.code, name: u.name || '', propertyName: u.property_name || '' };
  }
  // Who issued it: a sister company's own letterhead (Poki Properties), or
  // null for the group's own documents.
  var company = null;
  if (d.company_id) {
    var co = (await pool.query(
      'SELECT code, name, legal_name, letterhead_subtitle, address, ghana_post_gps, phone, email FROM companies WHERE id = $1', [d.company_id])).rows[0];
    if (co && co.code !== 'BPL') {
      company = { name: co.legal_name || co.name, subtitle: co.letterhead_subtitle || '', address: co.address || '', ghanaPostGps: co.ghana_post_gps || '', phone: co.phone || '', email: co.email || '' };
    }
  }

  return {
    docKind: d.doc_kind || 'sale', unit: unit, company: company,
    documentId: d.id, companyId: d.company_id || null, bankInstructions: d.bank_instructions || '',
    // The account to pay into, in a box at the foot of an invoice — on the
    // page behind the link too, where the customer most needs it.
    bankDetails: await require('./commercialSettings.service').bankDetailsFor(d.company_id, d.pay_methods || null, share.document_type),
    documentType: share.document_type, docNo: docNo, title: d.title || '', status: d.status, currency: d.currency,
    dateValue: dateValue, validUntil: d.valid_until || null, dueDate: d.due_date || null,
    items: items, subtotal: Number(d.subtotal), discountTotal: Number(d.discount_total), taxTotal: Number(d.tax_total), grandTotal: Number(d.grand_total),
    // How the document-level discount and tax were set, so the customer's
    // copy can say "Discount (10%)" rather than an unexplained deduction.
    // Not sensitive: it is what they are being charged and on what basis,
    // and withholding it is what made the shared copy less transparent than
    // the printed one. All three document tables carry these columns.
    discount: { value: Number(d.discount_value) || 0, type: d.discount_type === 'percent' ? 'percent' : 'fixed' },
    taxRate: Number(d.tax_rate) || 0,
    // Its taxes by name (VAT, NHIL, GETFund…; migration 0212), one line each.
    taxComponents: Array.isArray(d.tax_components) ? d.tax_components : [],
    // Credit notes taken off an invoice (creditNotes.service.js).
    creditTotal: Number(d.credit_total || 0),
    amountPaid: d.amount_paid != null ? Number(d.amount_paid) : null, balanceDue: d.balance_due != null ? Number(d.balance_due) : null,
    notes: notes || '', terms: d.terms || '', customer: cust, paymentSchedule: d.payment_schedule || [],
    payments: payments, answer: answer, answerState: answerState, pay: pay,
    options: options, optionChosen: share.document_type === 'quotation' ? d.option_chosen || null : null
  };
}

// WhatsApp's Cloud API only allows a free-form message within the 24-hour
// window after the customer last messaged this business's number — cold-
// sending a share link to someone who's never messaged in works for some
// customers and fails for others, and that's a WhatsApp platform rule, not
// something this can paper over. sendMessage's own fail() surfaces that
// clearly rather than pretending it always works.
async function shareViaWhatsApp(ctx, documentType, documentId, url) {
  if (VALID_TYPES.indexOf(documentType) < 0) fail('invalid', 'Unknown document type.');
  if (!ctx.can(MANAGE_PERM_BY_TYPE[documentType])) fail('forbidden', 'Your role does not allow this action.');
  var docRes = await pool.query('SELECT customer_id FROM ' + TABLE_BY_TYPE[documentType] + ' WHERE id = $1', [documentId]);
  if (!docRes.rows[0]) fail('notfound', 'Document not found.');
  var custRes = await pool.query('SELECT name, phone FROM customers WHERE id = $1', [docRes.rows[0].customer_id]);
  var cust = custRes.rows[0];
  if (!cust || !cust.phone) fail('invalid', 'This customer has no phone number on file.');

  // Best-effort local -> E.164 normalization for this business's home
  // market (Ghana): a 10-digit number starting with the trunk prefix "0"
  // becomes 233 + the remaining 9 digits. Anything already carrying a
  // country code (or from elsewhere) is left as-is and simply passed to
  // the Graph API, which will reject it clearly if it's not deliverable.
  var digits = String(cust.phone).replace(/\D/g, '');
  if (digits.length === 10 && digits.charAt(0) === '0') digits = '233' + digits.slice(1);

  var text = 'Hi ' + cust.name + ', here is your document from Bamboo Products Limited: ' + url;
  // Without the WhatsApp Business API set up, the OS can't send by itself:
  // hand back a WhatsApp link with the message filled in, for the person to
  // open and send from their own WhatsApp.
  if (!require('./whatsappAccess').configured()) {
    return { sent: false, whatsappUrl: 'https://wa.me/' + digits + '?text=' + encodeURIComponent(text) };
  }
  var whatsapp = require('./whatsapp.service');
  await whatsapp.sendMessage(digits, text);
  return { sent: true };
}

module.exports = { createShareLink: createShareLink, issueLink: issueLink, reopenLinks: reopenLinks, getSharedDocument: getSharedDocument, documentView: documentView, shareViaWhatsApp: shareViaWhatsApp,
  SHARE_DEFAULT_DAYS: SHARE_DEFAULT_DAYS, SHARE_MAX_DAYS: SHARE_MAX_DAYS };
