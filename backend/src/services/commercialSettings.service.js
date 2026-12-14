var { pool } = require('../db/pool');
var { fail } = require('../utils/errors');
var { V } = require('../utils/validate');
var { audit } = require('../utils/audit');
var crypto = require('crypto');

// Saves only the given top-level parts of settings.commercial. The document
// number counters (commercial.numbering, advanced by utils/documents.js
// nextDocNumber as quotations and invoices are made) are never written back
// from a copy read earlier: a save landing between that read and a new
// quotation used to put a counter back, so the next quotation got a number
// already used and failed.
async function saveParts(parts) {
  await pool.query('UPDATE settings SET commercial = commercial || $1::jsonb, updated_at = now() WHERE id = 1', [JSON.stringify(parts)]);
}

// kernel.js: handlers['commercialSettings.get']
async function get(ctx) {
  if (!ctx.can('settings.manage')) fail('forbidden', 'Your role does not allow this action (settings.manage).');
  var res = await pool.query('SELECT commercial FROM settings WHERE id = 1');
  return res.rows[0].commercial;
}

// kernel.js: handlers['commercialSettings.save']
// Only the known fields are taken, text is trimmed and kept to a sensible
// length, and the two day counts must be whole days between 1 and 365 —
// they set every new quotation's valid-until and invoice's due date.
var TEMPLATE_TEXT = { quotationIntro: 2000, quotationFooter: 2000, invoiceFooter: 2000, paymentTerms: 200, termsAndConditions: 8000 };
var PAYMENT_TEXT = { bankName: 120, accountName: 120, accountType: 60, accountNumber: 60, branch: 120, bankAddress: 300, swift: 20, sortCode: 20, momoProvider: 60, momoName: 120, momoNumber: 30, momoBranch: 120, instructions: 1000 };
function cleanDays(v, label) {
  var n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 365) fail('invalid', label + ' must be a whole number of days from 1 to 365.');
  return n;
}
function pickText(src, spec, dest) {
  Object.keys(spec).forEach(function (k) {
    if (src[k] === undefined) return;
    var t = String(src[k] == null ? '' : src[k]).trim();
    if (t.length > spec[k]) fail('invalid', 'That text is too long (' + k + ', at most ' + spec[k] + ' characters).');
    dest[k] = t;
  });
}
async function save(ctx, p) {
  if (!ctx.can('settings.manage')) fail('forbidden', 'Your role does not allow this action (settings.manage).');
  var res = await pool.query('SELECT commercial FROM settings WHERE id = 1');
  var c = res.rows[0].commercial;
  c.templates = c.templates || {};
  c.paymentDetails = c.paymentDetails || {};
  if (p.templates) {
    pickText(p.templates, TEMPLATE_TEXT, c.templates);
    if (p.templates.validityDays !== undefined) c.templates.validityDays = cleanDays(p.templates.validityDays, 'Quotation validity');
    if (p.templates.invoiceDueDays !== undefined) c.templates.invoiceDueDays = cleanDays(p.templates.invoiceDueDays, 'Invoice due period');
    // A quotation approved on its link: invoiced at once when it asks for a
    // deposit (its payment schedule), always, or never (documentAnswers).
    if (p.templates.invoiceOnApproval !== undefined) c.templates.invoiceOnApproval = ['deposit', 'always', 'never'].indexOf(p.templates.invoiceOnApproval) >= 0 ? p.templates.invoiceOnApproval : fail('invalid', 'Invoice on approval: deposit, always or never.');
  }
  if (p.paymentDetails) pickText(p.paymentDetails, PAYMENT_TEXT, c.paymentDetails);
  await saveParts({ templates: c.templates, paymentDetails: c.paymentDetails });
  await audit(pool, ctx, 'commercialSettings.save', 'settings', 'commercial', 'Updated quotations & invoicing settings.');
  return c;
}

// The bank account and the mobile money account, printed in a box at the
// foot of every invoice (DocPreview, SharePage, documentPdf.service.js),
// from "How clients pay" above: Bamboo
// Products' own account, read when the invoice is shown, so every invoice —
// old ones too — carries the account clients pay into now. A sister
// company's bills (Poki) are paid into its own account, so they get none.
// Only what is filled in; null when there is no account number or mobile
// money number to pay to.
var BANK_FIELDS = ['accountName', 'accountType', 'accountNumber', 'bankName', 'branch', 'bankAddress', 'swift', 'sortCode', 'momoProvider', 'momoName', 'momoNumber', 'momoBranch'];
// methods: the document's own choice ({ bank, momo }, migration 0243);
// null: as before, everything for an invoice (kind 'invoice' or none) and
// nothing for a quotation or an estimate.
var BANK_ONLY = ['accountName', 'accountType', 'accountNumber', 'bankName', 'branch', 'bankAddress', 'swift', 'sortCode'];
var MOMO_ONLY = ['momoProvider', 'momoName', 'momoNumber', 'momoBranch'];
async function bankDetailsFor(companyId, methods, kind) {
  if (!methods && kind && kind !== 'invoice') return null;
  if (companyId) {
    var co = (await pool.query('SELECT code FROM companies WHERE id = $1', [companyId])).rows[0];
    if (co && co.code !== 'BPL') return null;
  }
  var row = (await pool.query('SELECT commercial FROM settings WHERE id = 1')).rows[0];
  var pd = ((row && row.commercial) || {}).paymentDetails || {};
  var out = {};
  BANK_FIELDS.forEach(function (k) { var v = String(pd[k] == null ? '' : pd[k]).trim(); if (v) out[k] = v; });
  if (methods && methods.bank === false) BANK_ONLY.forEach(function (k) { delete out[k]; });
  if (methods && methods.momo === false) MOMO_ONLY.forEach(function (k) { delete out[k]; });
  return out.accountNumber || out.momoNumber ? out : null;
}

// Which ways of paying are set up, for the document editors' switches.
async function payMethodsSetUp() {
  var all = await bankDetailsFor(null, null, 'invoice');
  return { bank: !!(all && all.accountNumber), momo: !!(all && all.momoNumber), bankName: (all && all.bankName) || '', momoProvider: (all && all.momoProvider) || '' };
}

// The taxes set up here, for whoever makes quotations, estimates and
// invoices to charge by name (the document editor's VAT, NHIL and GETFund
// switches; utils/documents.js docTaxOf). Only the names and rates: the
// rest of these settings stay with settings.manage. Withholding tax is
// marked, as it is held back by the customer rather than added to a bill.
async function taxRates(ctx) {
  if (!['settings.manage', 'quotation.manage', 'invoice.manage', 'poki.manage'].some(function (p) { return ctx.can(p); })) {
    fail('forbidden', 'Your role does not allow this action (quotation.manage).');
  }
  var c = (await pool.query('SELECT commercial FROM settings WHERE id = 1')).rows[0].commercial || {};
  return (c.taxRates || []).map(function (t) {
    return { id: t.id, name: t.name, rate: Number(t.rate) || 0, withheld: t.id === 'tx_wht' || /withholding|\bwht\b/i.test(String(t.name || '')) };
  });
}

// kernel.js: handlers['commercialSettings.addTaxRate']
async function addTaxRate(ctx, p) {
  if (!ctx.can('settings.manage')) fail('forbidden', 'Your role does not allow this action (settings.manage).');
  var name = V.text(p.name, 'Tax name', 40);
  var rate = Number(p.rate);
  if (!(rate >= 0 && rate <= 100)) fail('invalid', 'A tax rate is a percentage from 0 to 100.');
  rate = Math.round(rate * 100) / 100;
  var res = await pool.query('SELECT commercial FROM settings WHERE id = 1');
  var c = res.rows[0].commercial;
  var taxRate = { id: 'tx_' + crypto.randomUUID().slice(0, 8), name: name, rate: rate };
  c.taxRates.push(taxRate);
  await saveParts({ taxRates: c.taxRates });
  await audit(pool, ctx, 'commercialSettings.taxRate', 'settings', 'commercial', 'Added tax rate ' + name + ' (' + rate + '%).');
  return taxRate;
}

// A tax rate can go once no catalogue item uses it; the zero rate every
// item falls back to always stays.
async function removeTaxRate(ctx, id) {
  if (!ctx.can('settings.manage')) fail('forbidden', 'Your role does not allow this action (settings.manage).');
  if (id === 'tx_zero') fail('conflict', 'The zero rate is the default for every item and stays.');
  var res = await pool.query('SELECT commercial FROM settings WHERE id = 1');
  var c = res.rows[0].commercial;
  var t = (c.taxRates || []).filter(function (x) { return x.id === id; })[0];
  if (!t) fail('notfound', 'Tax rate not found.');
  var used = await pool.query('SELECT count(*)::int AS n FROM catalog_items WHERE tax_rate_id = $1', [id]);
  if (used.rows[0].n) fail('conflict', used.rows[0].n + ' catalogue item(s) use ' + t.name + '. Move them to another rate first.');
  c.taxRates = c.taxRates.filter(function (x) { return x.id !== id; });
  await saveParts({ taxRates: c.taxRates });
  await audit(pool, ctx, 'commercialSettings.taxRate', 'settings', 'commercial', 'Removed tax rate ' + t.name + ' (' + t.rate + '%).');
  return true;
}

module.exports = { get: get, save: save, taxRates: taxRates, addTaxRate: addTaxRate, removeTaxRate: removeTaxRate, bankDetailsFor: bankDetailsFor, payMethodsSetUp: payMethodsSetUp };
