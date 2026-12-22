var { fail } = require('./errors');
var { V } = require('./validate');

// Ported verbatim from kernel.js's buildLineItems(rawItems). Shared line-item
// shape across quotations/estimates/sales orders/invoices — snapshot pricing
// at document-creation time, never recomputed from live catalog prices later.
// No real quotation, estimate or invoice has hundreds of lines, and an
// unbounded array is a cheap way for an authenticated user to make the
// server build and insert an arbitrary number of rows in one request.
var MAX_LINE_ITEMS = 200;

function buildLineItems(rawItems) {
  var arr = Array.isArray(rawItems) ? rawItems : [];
  if (!arr.length) fail('invalid', 'Add at least one line item.');
  if (arr.length > MAX_LINE_ITEMS) fail('invalid', 'A document cannot have more than ' + MAX_LINE_ITEMS + ' line items.');
  return arr.map(function (it) {
    var qty = Math.max(0.01, Number(it.qty) || 0), price = Math.max(0, Number(it.unitPrice) || 0);
    return {
      // The catalogue code of the product picked for this line, if any, so
      // what was sold can be traced back to Products & Services.
      itemNo: String(it.itemNo || '').trim().slice(0, 40),
      description: V.text(it.description, 'Item description', 160), qty: qty, unit: it.unit || 'each', unitPrice: price,
      discount: Math.max(0, Number(it.discount) || 0), discountType: it.discountType === 'percent' ? 'percent' : 'fixed',
      taxRate: Math.max(0, Number(it.taxRate) || 0), notes: (it.notes || '').trim(),
      packageLabel: (it.packageLabel || '').trim().slice(0, 80),
      // A quotation's option this line belongs to ('': all of them;
      // quotations.service.js options, migration 0193).
      optionKey: String(it.optionKey || '').trim().slice(0, 8),
      // The stock product this line sells, if any (Products & inventory):
      // an invoice takes its quantity off stock (inventorySales.service.js).
      productId: /^[0-9a-f-]{36}$/i.test(String(it.productId || '')) ? String(it.productId) : null
    };
  });
}

function roundMoney(n) { return Math.round((Number(n) || 0) * 100) / 100; }

// Commercial documents (customers/quotations/estimates/invoices) gained a
// company_id in migration 0056 so Poki's tenants, rent and utility invoices
// could reuse these tables — and the payments/receipts/share-link machinery
// built on them — without turning up in Bamboo Products' own lists.
//
// NULL means Bamboo Products Limited: every row that predates that
// migration is NULL and stays that way, which is why adding the column
// needed no backfill and changed no existing behaviour. The group's own
// screens therefore select "NULL or BPL" and nothing else; Poki's screens
// select its company_id explicitly. Returns a SQL fragment for the given
// table alias.
function bplScopeClause(alias) {
  var a = alias ? alias + '.' : '';
  return "(" + a + "company_id IS NULL OR " + a + "company_id = (SELECT id FROM companies WHERE code = 'BPL'))";
}

// Payment schedule: an ordered list of installments against a document's
// grand total, each either a percentage of it or a fixed amount, with its
// own due date — Square's "Payment schedule" step. `amount` is snapshotted
// here (against the grandTotal at save time) rather than recomputed live,
// same reasoning as line-item pricing: what was agreed shouldn't drift if
// the document is edited later. Entries with no value are dropped rather
// than rejected, so an empty/half-filled row in the editor doesn't block
// saving the rest of the document.
function buildPaymentSchedule(raw, grandTotal) {
  var arr = Array.isArray(raw) ? raw : [];
  var out = [];
  for (var i = 0; i < arr.length; i++) {
    var it = arr[i];
    var value = Math.max(0, Number(it && it.value) || 0);
    if (!it || !value) continue;
    var type = it.type === 'fixed' ? 'fixed' : 'percent';
    var amount = type === 'percent' ? roundMoney((grandTotal * value) / 100) : roundMoney(value);
    var dueDate = V.date(it.dueDate, 'Payment schedule due date');
    out.push({ label: V.text(it.label || 'Installment', 'Payment schedule label', 80), type: type, value: value, amount: amount, dueDate: dueDate });
  }
  return out;
}

// Ported verbatim from kernel.js's computeDocTotals(items, docDiscount, docTaxRate).
function computeDocTotals(items, docDiscount, docTaxRate) {
  var subtotal = 0, discountTotal = 0, taxTotal = 0;
  items.forEach(function (it) {
    var line = it.qty * it.unitPrice;
    var lineDiscount = it.discountType === 'percent' ? line * (it.discount || 0) / 100 : (it.discount || 0);
    var afterDiscount = Math.max(0, line - lineDiscount);
    var lineTax = afterDiscount * (it.taxRate || 0) / 100;
    subtotal += line; discountTotal += lineDiscount; taxTotal += lineTax;
  });
  var docDiscountAmt = 0;
  if (docDiscount && docDiscount.value) docDiscountAmt = docDiscount.type === 'percent' ? (subtotal - discountTotal) * docDiscount.value / 100 : docDiscount.value;
  discountTotal += docDiscountAmt;
  var docTaxAmt = docTaxRate ? Math.max(0, subtotal - discountTotal) * docTaxRate / 100 : 0;
  taxTotal += docTaxAmt;
  var grandTotal = Math.max(0, subtotal - discountTotal) + taxTotal;
  return {
    subtotal: Math.round(subtotal * 100) / 100, discountTotal: Math.round(discountTotal * 100) / 100,
    taxTotal: Math.round(taxTotal * 100) / 100, grandTotal: Math.round(grandTotal * 100) / 100
  };
}

// The taxes a document charges on its whole amount, by name (migration
// 0212): VAT, NHIL, GETFund… Each is a rate on the same amount (what is left
// after discounts), the way Ghana charges them since 2026 — the levies no
// longer sit under VAT — so the document's tax_rate is simply their sum and
// every total is worked out exactly as with one plain rate. Up to six, each
// named and above 0%; one named twice is refused rather than charged twice.
var MAX_TAX_COMPONENTS = 6;
function cleanTaxComponents(raw) {
  var arr = Array.isArray(raw) ? raw : [];
  if (arr.length > MAX_TAX_COMPONENTS) fail('invalid', 'A document can carry at most ' + MAX_TAX_COMPONENTS + ' taxes.');
  var out = [], seen = {};
  arr.forEach(function (t) {
    if (!t || typeof t !== 'object') return;
    var rate = Math.round((Number(t.rate) || 0) * 1000) / 1000;
    if (!(rate > 0)) return;
    if (rate > 100) fail('invalid', 'A tax cannot be more than 100%.');
    var name = String(t.name == null ? '' : t.name).replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!name) fail('invalid', 'Give each tax its name, such as VAT or NHIL.');
    if (seen[name.toLowerCase()]) fail('invalid', name + ' is on this document twice.');
    seen[name.toLowerCase()] = true;
    var c = { name: name, rate: rate };
    if (/^[A-Za-z0-9_-]{1,40}$/.test(String(t.id || ''))) c.id = String(t.id);
    out.push(c);
  });
  return out;
}

// A document's tax as it is saved: { rate, components }. With taxes by name
// the rate is their sum (whatever plain rate came with them); without, the
// plain rate as before.
function docTaxOf(p) {
  var components = cleanTaxComponents(p && p.taxComponents);
  if (components.length) {
    var sum = components.reduce(function (s, t) { return s + t.rate; }, 0);
    return { rate: Math.round(sum * 1000) / 1000, components: components };
  }
  return { rate: Math.max(0, Number(p && p.taxRate) || 0), components: [] };
}

// The tax lines a printed document shows, from what it stores (its totals,
// its tax rate and its taxes by name): the tax its lines carry, if any, then
// the tax on the whole amount — one line per tax by name ("VAT (15%)",
// "NHIL (2.5%)", "GETFund (2.5%)"), or one "Tax (20%)". Each tax is its rate
// of the amount after discounts; the last takes the odd cent, so the lines
// always add up to the document's own tax total. The same arithmetic as the
// frontend's lib/docItems.js taxBreakdown. Returns [{ label, rate, amount,
// onItems }].
function taxLines(doc) {
  var taxTotal = roundMoney(doc.taxTotal);
  if (!(taxTotal > 0.005)) return [];
  var rate = Number(doc.taxRate) || 0;
  var base = Math.max(0, (Number(doc.subtotal) || 0) - (Number(doc.discountTotal) || 0));
  var whole = rate > 0 ? Math.min(taxTotal, roundMoney(base * rate / 100)) : 0;
  var onItems = roundMoney(taxTotal - whole);
  // A cent's difference is the rounding of the stored totals, not a tax.
  if (whole > 0 && onItems <= 0.01) { whole = taxTotal; onItems = 0; }
  var out = [];
  if (onItems > 0) out.push({ label: whole > 0 ? 'Tax on items' : 'Tax', rate: null, amount: onItems, onItems: true });
  if (whole > 0) {
    var comps = (doc.taxComponents || []).filter(function (t) { return Number(t.rate) > 0; });
    if (!comps.length) {
      out.push({ label: 'Tax (' + rate + '%)', name: 'Tax', rate: rate, amount: whole, onItems: false });
    } else {
      var sum = comps.reduce(function (s, t) { return s + Number(t.rate); }, 0), given = 0;
      comps.forEach(function (t, i) {
        var amt = i === comps.length - 1 ? roundMoney(whole - given) : roundMoney(whole * Number(t.rate) / sum);
        given = roundMoney(given + amt);
        out.push({ label: t.name + ' (' + Number(t.rate) + '%)', name: t.name, rate: Number(t.rate), amount: amt, onItems: false });
      });
    }
  }
  return out;
}

// Ported from kernel.js's nextDocNumber(kind), adapted to be transaction-safe:
// locks the settings row, reads+increments commercial.numbering[kind] in one
// statement. `client` must be inside an open transaction (kernel's in-memory
// version had no concurrency to guard against; this does).
async function nextDocNumber(client, kind) {
  var res = await client.query('SELECT commercial FROM settings WHERE id = 1 FOR UPDATE');
  var commercial = res.rows[0].commercial;
  var cfg = commercial.numbering[kind];
  var year = new Date().getFullYear();
  var seq = String(cfg.nextNumber).padStart(cfg.padding, '0');
  var number = cfg.prefix + '-' + (cfg.includeYear ? year + '-' : '') + seq;
  cfg.nextNumber++;
  await client.query('UPDATE settings SET commercial = $1 WHERE id = 1', [JSON.stringify(commercial)]);
  return number;
}

function addDays(iso, n) { return new Date(new Date(iso + 'T00:00').getTime() + n * 86400000).toISOString().slice(0, 10); }
function todayISO() { return new Date().toISOString().slice(0, 10); }

// Multi-currency: a document's currency is freely chosen per document
// (quotations/estimates/invoices), defaulting to the customer's own
// preferred_currency when nothing is specified. Always validated against
// commercial.currencies (Company settings' enabled-currency list) so a typo
// or a disabled currency can't get stored on a real document.
function resolveCurrency(commercial, requested, customerPreferred) {
  var allowed = (commercial && commercial.currencies) || ['GHS'];
  var code = (requested || customerPreferred || allowed[0] || 'GHS').toUpperCase();
  if (allowed.indexOf(code) < 0) fail('invalid', '"' + code + '" isn\'t an enabled currency — add it in Company settings first.');
  return code;
}

// Line items are stored in the shared document_line_items table; these two
// helpers write/read them for any of quotation/estimate/sales_order/invoice.
async function insertLineItems(client, documentType, documentId, items) {
  // Which stock product each sold line is (inventorySales.service.js):
  // carried from estimate to quotation to invoice, where it leaves stock.
  if (['invoice', 'quotation', 'estimate', 'sales_order'].indexOf(documentType) >= 0) {
    await require('../services/inventorySales.service').resolveLines(client, items);
  }
  for (var i = 0; i < items.length; i++) {
    var it = items[i];
    await client.query(
      'INSERT INTO document_line_items (document_type, document_id, sort_order, item_no, description, qty, unit, unit_price, discount, discount_type, tax_rate, notes, package_label, product_id, option_key) ' +
      'VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)',
      [documentType, documentId, i, it.itemNo || '', it.description, it.qty, it.unit, it.unitPrice, it.discount, it.discountType, it.taxRate, it.notes || '', it.packageLabel || '', it.productId || null,
        documentType === 'quotation' ? it.optionKey || '' : '']
    );
  }
}

async function loadLineItems(db, documentType, documentId) {
  var res = await db.query(
    'SELECT * FROM document_line_items WHERE document_type = $1 AND document_id = $2 ORDER BY sort_order',
    [documentType, documentId]
  );
  return res.rows.map(function (r) {
    return { itemNo: r.item_no, description: r.description, qty: Number(r.qty), unit: r.unit, unitPrice: Number(r.unit_price), discount: Number(r.discount), discountType: r.discount_type, taxRate: Number(r.tax_rate), notes: r.notes, packageLabel: r.package_label || '', productId: r.product_id || null, optionKey: r.option_key || '' };
  });
}

// The ways of paying a document shows (migration 0243; Billing settings →
// How clients pay): { bank, momo } from a request, or undefined when it
// says nothing (the document keeps what it had).
function payMethodsOf(p) {
  if (!p || p.payMethods === undefined) return undefined;
  if (p.payMethods === null) return null;
  var m = p.payMethods || {};
  return { bank: m.bank !== false, momo: m.momo !== false };
}
async function savePayMethods(db, table, id, p) {
  var m = payMethodsOf(p);
  if (m === undefined) return;
  if (['invoices', 'quotations', 'estimates'].indexOf(table) < 0) throw new Error('No ways of paying on ' + table);
  await db.query('UPDATE ' + table + ' SET pay_methods = $2 WHERE id = $1', [id, m ? JSON.stringify(m) : null]);
}

// A document's own title (quotations, estimates, invoices): what was typed,
// or null for none, when it heads the page as "<Kind> for <customer>".
// undefined when the request did not send one, so an edit leaves it alone.
function titleOf(p) {
  if (!p || p.title === undefined) return undefined;
  var t = p.title == null ? '' : String(p.title).trim();
  if (t.length > 120) fail('invalid', 'The title must be under 120 characters.');
  return t || null;
}

async function saveTitle(db, table, id, p) {
  var t = titleOf(p);
  if (t === undefined) return;
  if (['invoices', 'estimates'].indexOf(table) < 0) throw new Error('No title on ' + table);
  await db.query('UPDATE ' + table + ' SET title = $2 WHERE id = $1', [id, t]);
}

module.exports = {
  titleOf: titleOf, saveTitle: saveTitle,
  payMethodsOf: payMethodsOf, savePayMethods: savePayMethods,
  buildLineItems: buildLineItems, computeDocTotals: computeDocTotals, nextDocNumber: nextDocNumber, addDays: addDays,
  todayISO: todayISO, insertLineItems: insertLineItems, loadLineItems: loadLineItems, resolveCurrency: resolveCurrency,
  buildPaymentSchedule: buildPaymentSchedule, roundMoney: roundMoney, bplScopeClause: bplScopeClause,
  MAX_LINE_ITEMS: MAX_LINE_ITEMS, cleanTaxComponents: cleanTaxComponents, docTaxOf: docTaxOf, taxLines: taxLines
};
