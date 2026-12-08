var path = require('path');
var fs = require('fs');
var PDFDocument = require('pdfkit');
var { pool } = require('../db/pool');
var shares = require('./shares.service');
var { taxLines } = require('../utils/documents');

// The PDF a customer gets by email (documentEmails.service.js): an invoice,
// quotation, estimate or Poki bill, and the receipt for a payment. Made on
// the server because reminders and receipts go out on their own, with no
// browser to draw them.
//
// It follows the printed document (frontend DocPreview.jsx and the page
// behind a share link, SharePage.jsx) section by section — letterhead, the
// document number and date, the heading, the three blocks, the items with
// their discount and tax notes, the totals spelled out, payments, schedule,
// notes and terms — and the same arithmetic (lib/docItems.js, lib/packages.js).
// Documents are in English, the company's document language (docTr).

var LOGO = path.join(__dirname, '..', '..', 'assets', 'logo.png');
var PAGE = { size: 'A4', margin: 48 };
var INK = '#1d1d1b', MUTED = '#4a4a4a', FAINT = '#6b6966', LINE = '#cccccc', HAIR = '#e6e6e6', RULE = '#bbbbbb';
var LABEL = { quotation: 'Quotation', estimate: 'Estimate', invoice: 'Invoice' };

// The group's own letterhead, as on DocPreview.jsx and SharePage.jsx.
var BPL = {
  name: 'Bamboo Products Limited',
  lines: ['Poki House', '35 J K Siaw St, Community 9, Tema, Ghana', 'GT-191-1859 (GhanaPostGPS)', 'WhatsApp: 0591933925'],
  logo: true, wordmark: false
};

// ---- formatting (the document language: en-GB dates, GHS 1,234.56) ------

// The standard PDF fonts only know Western European letters; anything else
// becomes '?' rather than a wrong glyph.
function clean(s) {
  return String(s == null ? '' : s)
    .replace(/[−]/g, '-')
    .replace(/[^\u0009\u000a -~ -ÿ–—‘’“”•…€™]/g, '?');
}
function money(amount, currency) {
  var n = Number(amount) || 0;
  return (currency || 'GHS') + ' ' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function docDate(value) {
  if (!value) return '—';
  var d = value instanceof Date ? value : new Date(String(value).length > 10 ? value : value + 'T00:00:00Z');
  if (isNaN(d.getTime())) return String(value);
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: String(value).length > 10 || value instanceof Date ? 'Africa/Accra' : 'UTC' });
}

// ---- the arithmetic the printed document shows (lib/docItems.js) ---------

function lineGross(it) { return (Number(it.qty) || 0) * (Number(it.unitPrice) || 0); }
// The customer's full details for the Customer box: name, who to address
// it to, the (billing) address, phone, email and tax number, whichever are
// on file (as lib/customerLines.js on the web).
function customerLines(c) {
  c = c || {};
  var lines = [c.name || '—'];
  if (c.contactPerson && c.contactPerson !== c.name) lines.push('Attention: ' + c.contactPerson);
  var address = c.billingAddress || c.address || c.location;
  if (address) lines.push(address);
  if (c.phone) lines.push(c.phone);
  if (c.email) lines.push(c.email);
  if (c.taxId) lines.push('TIN: ' + c.taxId);
  return lines;
}
function lineDiscount(it) {
  var gross = lineGross(it);
  return it.discountType === 'percent' ? gross * (Number(it.discount) || 0) / 100 : Number(it.discount) || 0;
}
function displayItems(items, currency) {
  var order = [], packages = {};
  (items || []).forEach(function (it) {
    var label = String(it.packageLabel || '').trim();
    if (!label) {
      var disc = lineDiscount(it), rate = Number(it.taxRate) || 0;
      order.push({
        description: it.description, notes: it.notes || '', qty: String(Number(it.qty) || 0), unitPrice: money(it.unitPrice, currency),
        lineTotal: money(lineGross(it), currency),
        discountNote: disc ? 'Less ' + (it.discountType === 'percent' ? (Number(it.discount) || 0) + '% off' : 'discount') + ': ' + money(disc, currency) : '',
        taxNote: rate ? 'Tax ' + rate + '%: ' + money(Math.max(0, lineGross(it) - disc) * rate / 100, currency) : ''
      });
      return;
    }
    var g = packages[label];
    if (!g) { g = packages[label] = { description: label, names: [], lines: [], total: 0, discount: 0, pkg: true }; order.push(g); }
    g.total += lineGross(it); g.discount += lineDiscount(it); g.names.push(it.description); g.lines.push(it);
  });
  // A package of one line shows that line's quantity and price; of several,
  // how many of each in its "Includes:" note (as lib/packages.js on the web).
  return order.map(function (g) {
    var one = g.pkg && g.lines.length === 1 ? g.lines[0] : null;
    return g.pkg ? {
      description: g.description,
      notes: 'Includes: ' + (one ? g.names[0] : g.lines.map(function (it) { return String(Number(it.qty) || 0) + ' × ' + it.description; }).join(', ')),
      qty: one ? String(Number(one.qty) || 0) : '', unitPrice: one ? money(one.unitPrice, currency) : '', lineTotal: money(g.total, currency),
      discountNote: g.discount ? 'Less discount: ' + money(g.discount, currency) : '', taxNote: ''
    } : g;
  });
}
function adjustmentRows(doc, currency) {
  var subtotal = Number(doc.subtotal) || 0, discountTotal = Number(doc.discountTotal) || 0, taxTotal = Number(doc.taxTotal) || 0;
  var dd = doc.discount || {}, ddValue = Number(dd.value) || 0, itemDiscounts, docDiscount;
  if (dd.type === 'percent' && ddValue) {
    var r = ddValue / 100;
    itemDiscounts = Math.max(0, r >= 1 ? 0 : (discountTotal - subtotal * r) / (1 - r));
    docDiscount = Math.max(0, discountTotal - itemDiscounts);
  } else {
    docDiscount = Math.min(ddValue, discountTotal);
    itemDiscounts = Math.max(0, discountTotal - docDiscount);
  }
  var discounts = [];
  if (itemDiscounts > 0.005) discounts.push({ label: 'Discount on items', value: '- ' + money(itemDiscounts, currency) });
  if (docDiscount > 0.005) discounts.push({ label: dd.type === 'percent' ? 'Discount (' + ddValue + '%)' : 'Discount', value: '- ' + money(docDiscount, currency) });
  // The tax by name, one line each — VAT, NHIL, GETFund — as charged.
  var taxes = taxTotal > 0.005 ? taxLines(doc).map(function (t) { return { label: t.label, value: money(t.amount, currency) }; }) : [];
  return discounts.concat(taxes);
}

// ---- letterhead -----------------------------------------------------------

// Who is sending it: the group's letterhead for Bamboo Products' own
// documents, the issuing company's for a sister company's (Poki bills
// tenants as Poki Properties, under its own wordmark).
async function letterheadFor(companyId) {
  if (!companyId) return BPL;
  var c = (await pool.query(
    'SELECT code, name, legal_name, letterhead_subtitle, address, ghana_post_gps, phone, email FROM companies WHERE id = $1', [companyId])).rows[0];
  if (!c || c.code === 'BPL') return BPL;
  return {
    name: c.legal_name || c.name, subtitle: c.letterhead_subtitle || '', logo: false, wordmark: true, email: c.email || '',
    lines: [c.address, c.ghana_post_gps ? c.ghana_post_gps + ' (GhanaPostGPS)' : '', c.phone ? 'WhatsApp: ' + c.phone : '', c.email].filter(Boolean)
  };
}

// ---- drawing --------------------------------------------------------------

function newDoc(title) {
  var doc = new PDFDocument({ size: PAGE.size, margin: PAGE.margin, bufferPages: true, info: { Title: clean(title), Author: 'Bamboo OS' } });
  var chunks = [];
  doc.on('data', function (c) { chunks.push(c); });
  var done = new Promise(function (resolve, reject) {
    doc.on('end', function () { resolve(Buffer.concat(chunks)); });
    doc.on('error', reject);
  });
  return { doc: doc, done: done };
}
function left(doc) { return doc.page.margins.left; }
function right(doc) { return doc.page.width - doc.page.margins.right; }
function width(doc) { return right(doc) - left(doc); }
function bottom(doc) { return doc.page.height - doc.page.margins.bottom; }
// Room for h more points on this page, or a new page.
function room(doc, h) { if (doc.y + h > bottom(doc)) { doc.addPage(); doc.y = doc.page.margins.top; } }

function header(doc, lh, docLabel, dateLabel, dateValue) {
  var x = left(doc), top = doc.page.margins.top, textX = x;
  if (lh.logo && fs.existsSync(LOGO)) { doc.image(LOGO, x, top, { fit: [46, 46] }); textX = x + 56; }
  var y = top;
  if (lh.wordmark) {
    doc.font('Helvetica-Bold').fontSize(18).fillColor(INK).text(clean(lh.name), textX, y, { width: 300 });
    y = doc.y;
    if (lh.subtitle) { doc.font('Helvetica').fontSize(9).fillColor(MUTED).text(clean(lh.subtitle), textX, y, { width: 300 }); y = doc.y; }
  } else {
    doc.font('Helvetica-Bold').fontSize(13).fillColor(INK).text(clean(lh.name), textX, y, { width: 300 });
    y = doc.y;
  }
  doc.font('Helvetica').fontSize(8.5).fillColor('#555555');
  (lh.lines || []).forEach(function (l) { doc.text(clean(l), textX, y + 2, { width: 300, lineGap: 1 }); y = doc.y - 2; });
  var leftEnd = Math.max(doc.y, top + 46);

  var rx = right(doc) - 200;
  doc.font('Helvetica-Bold').fontSize(13).fillColor(INK).text(clean(docLabel), rx, top, { width: 200, align: 'right' });
  doc.font('Helvetica-Bold').fontSize(9.5).text(clean(dateLabel), rx, doc.y + 10, { width: 200, align: 'right' });
  doc.font('Helvetica').fontSize(10.5).text(clean(dateValue), rx, doc.y + 1, { width: 200, align: 'right' });
  var rightEnd = doc.y;

  doc.y = Math.max(leftEnd, rightEnd) + 16;
  doc.rect(x, doc.y, width(doc), 5).fill(RULE);
  doc.y += 22;
}

function headingBlock(doc, heading, sub) {
  doc.font('Helvetica-Bold').fontSize(21).fillColor(INK).text(clean(heading), left(doc), doc.y, { width: width(doc) });
  doc.font('Helvetica').fontSize(10.5).fillColor(MUTED).text(clean(sub), left(doc), doc.y + 4, { width: width(doc) });
  doc.y += 18;
}

function blocks(doc, list) {
  var gap = 16, colW = (width(doc) - gap * (list.length - 1)) / list.length, top = doc.y, ends = [];
  list.forEach(function (b, i) {
    var x = left(doc) + i * (colW + gap);
    doc.moveTo(x, top).lineTo(x + colW, top).lineWidth(1.5).strokeColor(LINE).stroke();
    doc.font('Helvetica-Bold').fontSize(10).fillColor(INK).text(clean(b.title), x, top + 6, { width: colW });
    doc.font('Helvetica').fontSize(10).fillColor(MUTED);
    b.lines.filter(function (l) { return l; }).forEach(function (l) { doc.text(clean(l), x, doc.y + 3, { width: colW }); });
    ends.push(doc.y);
  });
  doc.y = Math.max.apply(null, ends) + 22;
}

var COLS = [{ key: 'description', label: 'Items', w: 0.52 }, { key: 'qty', label: 'Quantity', w: 0.12, num: true },
  { key: 'unitPrice', label: 'Price', w: 0.18, num: true }, { key: 'lineTotal', label: 'Amount', w: 0.18, num: true }];
function tableHead(doc) {
  var x = left(doc), y = doc.y;
  doc.font('Helvetica-Bold').fontSize(10).fillColor(INK);
  COLS.forEach(function (c) {
    var w = c.w * width(doc);
    doc.text(c.label, x, y, { width: w, align: c.num ? 'right' : 'left' });
    x += w;
  });
  doc.y = y + 16;
  doc.moveTo(left(doc), doc.y).lineTo(right(doc), doc.y).lineWidth(1.5).strokeColor(LINE).stroke();
  doc.y += 7;
}
function tableRow(doc, it) {
  var descW = COLS[0].w * width(doc);
  doc.font('Helvetica').fontSize(10);
  var h = doc.heightOfString(clean(it.description), { width: descW - 8 });
  doc.fontSize(8.5);
  ['notes', 'discountNote', 'taxNote'].forEach(function (k) { if (it[k]) h += doc.heightOfString(clean(it[k]), { width: descW - 8 }) + 2; });
  if (doc.y + h + 10 > bottom(doc)) { doc.addPage(); doc.y = doc.page.margins.top; tableHead(doc); }
  var y = doc.y, x = left(doc);
  doc.font('Helvetica').fontSize(10).fillColor(MUTED).text(clean(it.description), x, y, { width: descW - 8 });
  if (it.notes) doc.fontSize(8.5).fillColor(FAINT).text(clean(it.notes), x, doc.y + 2, { width: descW - 8 });
  if (it.discountNote) doc.fontSize(8.5).fillColor('#8a5a00').text(clean(it.discountNote), x, doc.y + 2, { width: descW - 8 });
  if (it.taxNote) doc.fontSize(8.5).fillColor('#8a5a00').text(clean(it.taxNote), x, doc.y + 2, { width: descW - 8 });
  var end = doc.y;
  x += descW;
  doc.font('Helvetica').fontSize(10).fillColor(MUTED);
  COLS.slice(1).forEach(function (c) {
    var w = c.w * width(doc);
    doc.text(clean(it[c.key]), x, y, { width: w, align: 'right' });
    x += w;
  });
  doc.y = end + 7;
  doc.moveTo(left(doc), doc.y).lineTo(right(doc), doc.y).lineWidth(0.75).strokeColor(HAIR).stroke();
  doc.y += 7;
}

function row(doc, label, value, opts) {
  opts = opts || {};
  var size = opts.grand ? 17 : 10;
  room(doc, size + 14);
  if (opts.grand) {
    doc.y += 4;
    doc.moveTo(left(doc), doc.y).lineTo(right(doc), doc.y).lineWidth(1).strokeColor(LINE).stroke();
    doc.y += 10;
  }
  var y = doc.y;
  doc.font(opts.grand ? 'Helvetica-Bold' : 'Helvetica').fontSize(size).fillColor(opts.grand ? INK : MUTED);
  doc.text(clean(label), left(doc), y, { width: width(doc) * 0.62 });
  var end = doc.y;
  doc.text(clean(value), left(doc) + width(doc) * 0.62, y, { width: width(doc) * 0.38, align: 'right' });
  doc.y = Math.max(end, doc.y) + (opts.grand ? 6 : 5);
}

function section(doc, label, body) {
  if (!body) return;
  doc.font('Helvetica').fontSize(9.5);
  room(doc, Math.min(120, doc.heightOfString(clean(body), { width: width(doc), lineGap: 1.5 })) + 32);
  doc.y += 12;
  doc.font('Helvetica-Bold').fontSize(10).fillColor(INK).text(clean(label), left(doc), doc.y, { width: width(doc) });
  doc.font('Helvetica').fontSize(9.5).fillColor(MUTED).text(clean(body), left(doc), doc.y + 4, { width: width(doc), lineGap: 1.5 });
}

// How to pay, boxed at the foot of an invoice (shares.service documentView's
// bankDetails; frontend InvoiceBankBox.jsx): the bank account — the account
// on the left, the bank on the right, as on the bank's own confirmation
// letter — then, under a line, the mobile money account the same way.
var BANK_LEFT = [['accountName', 'Account name'], ['accountNumber', 'Account number'], ['accountType', 'Account type']];
var BANK_RIGHT = [['bankName', 'Bank'], ['branch', 'Branch'], ['swift', 'SWIFT code'], ['sortCode', 'Sort code'], ['bankAddress', 'Bank address']];
var MOMO_LEFT = [['momoName', 'Account name'], ['momoNumber', 'Number']];
var MOMO_RIGHT = [['momoBranch', 'Branch']];
function payBoxSections(b) {
  var pick = function (spec) { return spec.filter(function (r) { return b[r[0]]; }).map(function (r) { return { label: r[1], value: b[r[0]] }; }); };
  var out = [];
  var bank = [pick(BANK_LEFT), pick(BANK_RIGHT)];
  if (b.accountNumber && (bank[0].length || bank[1].length)) out.push({ title: 'Bank details', cols: bank });
  if (b.momoNumber) out.push({ title: 'Mobile money' + (b.momoProvider ? ' · ' + b.momoProvider : ''), cols: [pick(MOMO_LEFT), pick(MOMO_RIGHT)] });
  return out;
}
function bankBox(doc, b) {
  if (!b) return;
  var sections = payBoxSections(b);
  if (!sections.length) return;
  var pad = 12, gap = 18, between = 22, L = left(doc), W = width(doc), colW = (W - pad * 2 - gap) / 2, labelW = 84, valW = colW - labelW;
  var rowH = function (c) { doc.font('Helvetica-Bold').fontSize(9); return doc.heightOfString(clean(c.value), { width: valW }) + 5; };
  sections.forEach(function (sec) {
    sec.h = 18 + Math.max.apply(null, sec.cols.map(function (col) { return col.reduce(function (h, c) { return h + rowH(c); }, 0); }));
  });
  var h = pad + sections.reduce(function (t, sec) { return t + sec.h; }, 0) + between * (sections.length - 1) + pad - 5;
  room(doc, h + 16);
  doc.y += 16;
  var top = doc.y, y0 = top + pad;
  doc.roundedRect(L, top, W, h, 4).lineWidth(0.8).strokeColor(LINE).stroke();
  sections.forEach(function (sec, k) {
    if (k > 0) {
      doc.moveTo(L + pad, y0 - between / 2 - 2).lineTo(L + W - pad, y0 - between / 2 - 2).lineWidth(0.5).strokeColor(HAIR).stroke();
    }
    doc.font('Helvetica-Bold').fontSize(8).fillColor(FAINT).text(clean(sec.title.toUpperCase()), L + pad, y0, { width: W - pad * 2, characterSpacing: 0.6 });
    sec.cols.forEach(function (col, j) {
      var x = L + pad + j * (colW + gap), y = y0 + 18;
      col.forEach(function (c) {
        var hh = rowH(c);
        doc.font('Helvetica').fontSize(8.5).fillColor(FAINT).text(clean(c.label), x, y + 0.5, { width: labelW - 6 });
        doc.font('Helvetica-Bold').fontSize(9).fillColor(INK).text(clean(c.value), x + labelW, y, { width: valW });
        y += hh;
      });
    });
    y0 += sec.h + between;
  });
  doc.x = L;
  doc.y = top + h;
}

// The customer's answer on the link (documentAnswers.service.js): who
// approved it and when, with the signature they drew; or who declined it.
function answered(doc, a) {
  if (!a || a.action === 'changes') return;
  var when = docDate(a.at);
  if (a.action === 'declined') { section(doc, 'Declined', 'Declined by ' + (a.name || 'the customer') + ' on ' + when + (a.note ? ': ' + a.note : '.')); return; }
  var boxW = 180, boxH = 60, k = boxW / 600;
  room(doc, boxH + 56);
  doc.y += 12;
  doc.font('Helvetica-Bold').fontSize(10).fillColor(INK).text('Approved online', left(doc), doc.y);
  var top = doc.y + 6, x0 = left(doc);
  doc.save().lineWidth(1.2).strokeColor(INK).lineCap('round').lineJoin('round');
  (a.signature || []).forEach(function (stroke) {
    stroke.forEach(function (p, i) { if (i === 0) doc.moveTo(x0 + p[0] * k, top + p[1] * k); else doc.lineTo(x0 + p[0] * k, top + p[1] * k); });
    doc.stroke();
  });
  doc.restore();
  doc.moveTo(x0, top + boxH + 2).lineTo(x0 + boxW, top + boxH + 2).lineWidth(0.5).strokeColor(RULE).stroke();
  doc.font('Helvetica').fontSize(9).fillColor(MUTED).text(clean(a.name) + ' · ' + when, x0, top + boxH + 6, { width: width(doc) });
}

function footer(doc, text) {
  var range = doc.bufferedPageRange();
  for (var i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    // Written in the bottom margin, which would otherwise start a new page.
    var keep = doc.page.margins.bottom;
    var y = doc.page.height - keep + 18;
    doc.page.margins.bottom = 0;
    doc.font('Helvetica').fontSize(8).fillColor(FAINT);
    doc.text(clean(text), left(doc), y, { width: width(doc) * 0.75, lineBreak: false });
    if (range.count > 1) doc.text('Page ' + (i + 1) + ' of ' + range.count, left(doc), y, { width: width(doc), align: 'right', lineBreak: false });
    doc.page.margins.bottom = keep;
  }
}

// ---- the documents ----------------------------------------------------------

// An invoice, quotation or estimate (Poki's bills are invoices too).
// Returns { buffer, filename, view, letterhead }.
async function documentPdf(documentType, documentId) {
  var v = await shares.documentView(documentType, documentId);
  var lh = await letterheadFor(v.companyId);
  var cur = v.currency, isInvoice = v.documentType === 'invoice', label = LABEL[v.documentType];
  // A Poki letting offer reads as one, the way its preview does
  // (PokiEstimatesPage.jsx): Offer #…, valid until, prospect, unit.
  var letting = v.documentType === 'estimate' && v.docKind === 'letting';
  var docLabel = letting ? 'Offer #' + v.docNo : label + ' #' + v.docNo;
  var sub = isInvoice ? 'Due ' + docDate(v.dueDate) : 'Valid until ' + docDate(v.validUntil);
  var made = newDoc(docLabel), doc = made.doc;

  if (letting) {
    var place = v.unit ? [v.unit.propertyName, v.unit.code].filter(Boolean).join(' · ') : '';
    header(doc, lh, docLabel, 'Valid until', docDate(v.validUntil));
    headingBlock(doc, 'Letting offer for ' + v.customer.name, place || sub);
    blocks(doc, [
      { title: 'Prospect', lines: [v.customer.name, v.customer.email || v.customer.phone] },
      { title: 'Unit', lines: v.unit ? [v.unit.code + (v.unit.name && v.unit.name !== v.unit.code ? ' — ' + v.unit.name : ''), v.unit.propertyName] : ['—'] },
      { title: 'Offer', lines: [sub, money(v.grandTotal, cur)] }
    ]);
  } else {
    header(doc, lh, docLabel, 'Issue date', docDate(v.dateValue));
    headingBlock(doc, v.title || label + ' for ' + v.customer.name, sub);
    blocks(doc, [
      { title: 'Customer', lines: customerLines(v.customer) },
      { title: label + ' Details', lines: ['Issued ' + docDate(v.dateValue), money(v.grandTotal, cur)] },
      { title: isInvoice ? 'Payment' : 'Validity', lines: [sub, money(isInvoice ? v.balanceDue : v.grandTotal, cur)] }
    ]);
  }
  tableHead(doc);
  // A quotation offering options not chosen yet (quotations.service, migration
  // 0193): the lines in every option, then each option with its own lines
  // and its total; the totals are each option's.
  var opts = (v.options || []).length && !v.optionChosen ? v.options : null;
  if (opts) {
    var heading = function (description, notes, total) { tableRow(doc, { description: description, notes: notes || '', qty: '', unitPrice: '', lineTotal: total || '' }); };
    var shared = v.items.filter(function (it) { return !it.optionKey; });
    if (shared.length) { heading('In every option'); displayItems(shared, cur).forEach(function (it) { tableRow(doc, it); }); }
    opts.forEach(function (o) {
      heading('Option: ' + o.name, o.note, money(o.totals.grandTotal, cur));
      displayItems(v.items.filter(function (it) { return it.optionKey === o.key; }), cur).forEach(function (it) { tableRow(doc, it); });
    });
    doc.y += 2;
    opts.forEach(function (o, i) { row(doc, o.name + ' — total', money(o.totals.grandTotal, cur), { grand: i === opts.length - 1 }); });
  } else {
  displayItems(v.items, cur).forEach(function (it) { tableRow(doc, it); });
  doc.y += 2;
  row(doc, 'Subtotal', money(v.subtotal, cur));
  adjustmentRows(v, cur).forEach(function (r) { row(doc, r.label, r.value); });
  if (isInvoice) {
    if (v.creditTotal > 0) row(doc, 'Credit notes', '- ' + money(v.creditTotal, cur));
    (v.payments || []).forEach(function (p) {
      var how = docDate(p.date) + (p.method ? ' · ' + String(p.method).replace(/_/g, ' ') : '') + (p.reference ? ' · ref ' + p.reference : '');
      // A refund is money given back: it adds to what the total shows as paid off.
      if (p.amount < 0) row(doc, 'Refunded ' + how, '+ ' + money(-p.amount, cur));
      else row(doc, 'Payment received ' + how, '- ' + money(p.amount, cur));
    });
    if (v.amountPaid > 0 && v.balanceDue > 0 && !(v.payments || []).length) row(doc, 'Amount paid', money(v.amountPaid, cur));
  }
  row(doc, isInvoice ? 'Total Due' : letting ? 'Total' : 'Grand Total', money(isInvoice ? v.balanceDue : v.grandTotal, cur), { grand: true });
  }

  if ((v.paymentSchedule || []).length && !opts) {
    room(doc, 40);
    doc.y += 12;
    doc.font('Helvetica-Bold').fontSize(10).fillColor(INK).text('Payment schedule', left(doc), doc.y);
    doc.y += 4;
    v.paymentSchedule.forEach(function (s) { row(doc, (s.label || '') + '   Due ' + (s.dueDate ? docDate(s.dueDate) : '—'), money(s.amount, cur)); });
  }
  if (isInvoice) section(doc, 'Payment instructions', v.bankInstructions);
  section(doc, 'Notes', v.notes);
  section(doc, 'Terms', v.terms);
  answered(doc, v.answer);
  if (isInvoice) bankBox(doc, v.bankDetails);
  footer(doc, lh.name + ' · ' + docLabel);
  doc.end();
  return {
    buffer: await made.done, filename: (letting ? 'Letting-offer' : label) + '-' + String(v.docNo).replace(/[^A-Za-z0-9._-]+/g, '-') + '.pdf',
    view: v, letterhead: lh
  };
}

// The receipt for one payment: what was received, against which invoice,
// and what is left to pay.
async function receiptPdf(receiptId) {
  var r = (await pool.query(
    'SELECT r.*, i.invoice_no, i.currency, i.company_id, i.grand_total, c.name AS customer_name, c.email AS customer_email ' +
    'FROM receipts r JOIN invoices i ON i.id = r.invoice_id JOIN customers c ON c.id = r.customer_id WHERE r.id = $1', [receiptId])).rows[0];
  if (!r) return null;
  var lh = await letterheadFor(r.company_id);
  var cur = r.currency, balance = Number(r.balance_after);
  var docLabel = 'Receipt #' + r.receipt_no;
  var method = String(r.method || '').replace(/_/g, ' ');
  var made = newDoc(docLabel), doc = made.doc;

  header(doc, lh, docLabel, 'Payment date', docDate(r.date));
  // A receipt whose payment was reversed as recorded by mistake says so first.
  if (r.cancelled_at) headingBlock(doc, 'CANCELLED — this receipt is not valid', r.cancel_reason || 'Its payment was reversed.');
  headingBlock(doc, 'Receipt for ' + r.customer_name, r.cancelled_at ? '' : 'Thank you for your payment.');
  blocks(doc, [
    { title: 'Received from', lines: [r.customer_name, r.customer_email] },
    { title: 'Payment', lines: [money(r.amount, cur), method ? 'By ' + method : '', r.reference ? 'Ref ' + r.reference : ''] },
    { title: 'For invoice', lines: ['Invoice #' + r.invoice_no, 'Invoice total ' + money(r.grand_total, cur)] }
  ]);
  row(doc, 'Amount received', money(r.amount, cur), { grand: true });
  row(doc, balance > 0.005 ? 'Still to pay on invoice #' + r.invoice_no : 'Invoice #' + r.invoice_no + ' is paid in full.', balance > 0.005 ? money(balance, cur) : '');
  footer(doc, lh.name + ' · ' + docLabel);
  doc.end();
  return {
    buffer: await made.done, filename: 'Receipt-' + String(r.receipt_no).replace(/[^A-Za-z0-9._-]+/g, '-') + '.pdf',
    receipt: r, letterhead: lh
  };
}

module.exports = { documentPdf: documentPdf, receiptPdf: receiptPdf, letterheadFor: letterheadFor, money: money, docDate: docDate, clean: clean, adjustmentRows: adjustmentRows, bankBox: bankBox, displayItems: displayItems, customerLines: customerLines };
