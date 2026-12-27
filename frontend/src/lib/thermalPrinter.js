import QRCode from 'qrcode';
import { tr, msg } from './i18n.jsx';
import { posFetch } from './posApi';

// What this file PRINTS stays in English, whatever language the till's
// screen is in: text is sent as one Latin-1 byte per character (see
// textBytes), so Chinese would come out as garbage and French accents
// depend on the printer's code page. Receipts are also customer documents
// (see docTr in i18n.jsx). Only the messages shown on screen — a browser
// that cannot reach a printer — follow the reader, with tr().
// Restaurant module, Phase 3: direct ESC/POS thermal-printer output for
// the POS receipt, over WebUSB or WebBluetooth — no driver, no OS print
// dialog, straight bytes to the printer. This is a real, deliberate
// hardware constraint, not an oversight: WebUSB and WebBluetooth are
// Chromium-only APIs (Chrome/Edge/Android Chrome/desktop) — Safari never
// implements either on any platform, and every browser on iOS/iPadOS is
// required to use Safari's WebKit engine underneath regardless of its
// name, so neither works on an iPad in any browser. If the till runs on
// the same iPads as the clock-in kiosk, this feature is simply inert
// there — RestaurantPosPage.jsx's existing window.print() button (works
// through the OS print dialog with any printer already set up on the
// device) is the fallback for that case, not replaced by this.
//
// ESC/POS itself has no single owner, but the command set Epson
// originated is the de facto standard nearly every thermal printer
// (including generic/no-name 58mm/80mm printers common outside the big
// brands) implements a compatible subset of — the commands below stick to
// that common baseline (init, alignment, bold, cut, cash-drawer kick)
// rather than any vendor-specific extension.

var ESC = 0x1B;
var GS = 0x1D;

function bytes() {
  return Array.prototype.concat.apply([], arguments);
}
// Plain Latin-1/ASCII bytes — most thermal printers' default codepage
// doesn't reliably render UTF-8 multi-byte sequences. Typographic quotes,
// dashes, the cedi sign and odd spaces (a time from toLocaleString has a
// narrow one) become their plain forms. Never a control byte: cut to one
// byte, a ” (U+201D) was GS and 一 (U+4E00) was NUL — printer commands in
// the middle of a receipt's footer or a name.
//
// Any other letter — Chinese, Thai, Japanese, Korean, an accented letter
// outside Latin-1, an emoji: a dish "宫保鸡丁 Kung Pao chicken" — is kept as
// a mark: US (0x1F) and its code point in six hex digits. Printing that
// draws the page as a picture with the device's own fonts (PassPRNT, the
// print dialog, a Star printer over USB) gets the letter back (readEscPos)
// and prints both languages; so does a printer sent the bytes themselves
// (printerEscPos: such a line goes as a picture of it); only where no
// picture can be drawn are they left out (plainEscPos: "Kung Pao chicken").
var MARK = 0x1f;
function markBytes(cp) {
  var h = ('000000' + cp.toString(16).toUpperCase()).slice(-6), out = [MARK];
  for (var k = 0; k < 6; k++) out.push(h.charCodeAt(k));
  return out;
}
// The letter a mark at b[i] stands for, or null when it is not one.
function markAt(b, i) {
  if (b[i] !== MARK || i + 6 >= b.length) return null;
  var cp = 0;
  for (var k = 1; k <= 6; k++) {
    var d = b[i + k];
    var v = d >= 0x30 && d <= 0x39 ? d - 0x30 : d >= 0x41 && d <= 0x46 ? d - 0x37 : -1;
    if (v < 0) return null;
    cp = cp * 16 + v;
  }
  return cp > 0xff && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? cp : null;
}
var PLAIN_TEXT = {
  '‘': "'", '’': "'", '‚': "'", '′': "'", '“': '"', '”': '"', '„': '"', '″': '"',
  '‐': '-', '‑': '-', '‒': '-', '–': '-', '—': '-', '−': '-', '…': '...', '•': '*',
  ' ': ' ', ' ': ' ', ' ': ' ', ' ': ' ', ' ': ' ', '　': ' ', '\t': ' '
};
function textBytes(s) {
  var out = [];
  // (Emoji left out: no receipt printer has them, they print as a box with a code.)
  var str = String(s == null ? '' : s).replace(/[​-‍⁠﻿]/g, '').replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '').replace(/\uFE0E|\uFE0F/g, '');
  for (var i = 0; i < str.length; i++) {
    var ch = str.charAt(i), c = str.charCodeAt(i);
    if (PLAIN_TEXT[ch] !== undefined) { for (var k = 0; k < PLAIN_TEXT[ch].length; k++) out.push(PLAIN_TEXT[ch].charCodeAt(k)); continue; }
    if (c === 0x0a || (c >= 0x20 && c < 0x7f) || (c >= 0xa0 && c <= 0xff)) { out.push(c); continue; }
    if (c >= 0xd800 && c <= 0xdbff) { var cp = str.codePointAt(i); if (cp > 0xffff) { out.push.apply(out, markBytes(cp)); i++; } continue; } // an emoji: two halves, one letter
    if (c >= 0xdc00 && c <= 0xdfff) continue; // half a letter on its own
    if (c > 0xff) out.push.apply(out, markBytes(c));
    // any other control character is left out
  }
  return out;
}
function line(s) { return bytes(textBytes(s), [0x0a]); }

var ALIGN_LEFT = bytes([ESC, 0x61, 0]);
var ALIGN_CENTER = bytes([ESC, 0x61, 1]);
var BOLD_ON = bytes([ESC, 0x45, 1]);
var BOLD_OFF = bytes([ESC, 0x45, 0]);
var DOUBLE_ON = bytes([GS, 0x21, 0x11]); // double height + width
var DOUBLE_OFF = bytes([GS, 0x21, 0x00]);
var INIT = bytes([ESC, 0x40]);
var CUT = bytes([GS, 0x56, 65, 0]); // full cut, Epson-compatible
var FEED = function (n) { return bytes([ESC, 0x64, n]); };
var CASH_DRAWER_KICK = bytes([ESC, 0x70, 0x00, 0x19, 0xfa]);
// Practice on the till (backend db/mode.js): what the till prints says so
// at the top in big letters, and never opens the cash drawer.
var printPractice = false;
export function setPrintPractice(on) { printPractice = !!on; }
function start(opts) {
  if (!printPractice && !(opts && opts.practice)) return INIT;
  return [].concat(start(opts), ALIGN_CENTER, BOLD_ON, DOUBLE_ON, line('*** PRACTICE ***'), DOUBLE_OFF, line('NOT A REAL ORDER'), BOLD_OFF, ALIGN_LEFT);
}

var LINE_WIDTH_58MM = 32; // characters per line on a 58mm printer, standard font
function twoColumn(left, right, width) {
  width = width || LINE_WIDTH_58MM;
  var l = String(left), r = String(right);
  var gap = Math.max(1, width - textWidth(l) - textWidth(r));
  return l + new Array(gap + 1).join(' ') + r;
}
// How many columns a text takes on paper: Chinese, Japanese and Korean
// letters two each, marks that sit on a letter (Thai vowels and tones,
// accents) none, the rest one.
function letterWidth(cp) {
  if ((cp >= 0x0300 && cp <= 0x036f) || cp === 0x0e31 || (cp >= 0x0e34 && cp <= 0x0e3a) || (cp >= 0x0e47 && cp <= 0x0e4e) || (cp >= 0x200b && cp <= 0x200f)) return 0;
  if ((cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe4f) || (cp >= 0xff00 && cp <= 0xff60) || (cp >= 0xffe0 && cp <= 0xffe6) || (cp >= 0x1f300 && cp <= 0x1faff) || cp >= 0x20000) return 2;
  return 1;
}
function textWidth(s) {
  var w = 0;
  for (var ch of String(s == null ? '' : s)) w += letterWidth(ch.codePointAt(0));
  return w;
}

// A line for a printer that has only some letters (can(codePoint)): an
// accented letter it lacks becomes its plain letter; other letters it
// lacks are left out, with the spaces around them — "1 x 宫保鸡丁 Kung Pao
// chicken" prints "1 x Kung Pao chicken". Columns (text two or more spaces
// apart, as twoColumn lays them out) stay where they were. A column left
// with no word of its own ("1 x 宫保鸡丁") keeps a '?' for each letter it
// lacks instead, as before, so the line still says something is there.
function plainColumn(s, can) {
  var t = Array.from(s).map(function (ch) {
    var cp = ch.codePointAt(0);
    if (can(cp)) return { ch: ch, ok: true };
    var base = typeof ch.normalize === 'function' ? ch.normalize('NFD').charAt(0) : '';
    var bcp = base ? base.codePointAt(0) : 0;
    if (bcp >= 0x20 && bcp !== cp && can(bcp)) return { ch: base, ok: true };
    return { ch: ch, ok: false };
  });
  if (t.every(function (x) { return x.ok; })) return t.map(function (x) { return x.ch; }).join('');
  var out = '';
  for (var i = 0; i < t.length; i++) {
    if (t[i].ok) { out += t[i].ch; continue; }
    // A run of letters it lacks, with the spaces between them.
    var e = i;
    for (var k = i + 1; k < t.length; k++) { if (!t[k].ok) e = k; else if (t[k].ch !== ' ') break; }
    var spaceBefore = out.length === 0 || out.charAt(out.length - 1) === ' ';
    i = e;
    if (spaceBefore && i + 1 < t.length && t[i + 1].ch === ' ') i += 1;
    else if (i + 1 >= t.length && out.charAt(out.length - 1) === ' ') out = out.slice(0, -1);
  }
  var words = out.replace(/^\s*(\[[^\]]*\]\s*)?\d+\s*x(\s|$)/i, '').replace(/\b(GHS|USD|RMB|CNY)\b/g, '');
  if (!/[A-Za-z\u00c0-\u00ff]{2,}/.test(words)) return t.map(function (x) { return x.ok ? x.ch : letterWidth(x.ch.codePointAt(0)) ? '?' : ''; }).join(''); // a mark on a letter (Thai) adds none
  return out;
}
export function plainLine(s, can) {
  // The cedi sign on a printer without it: the cent sign, which they all have.
  if (!can(0x20b5)) s = String(s == null ? '' : s).replace(/₵/g, '¢');
  var parts = String(s == null ? '' : s).split(/( {2,})/); // even: columns, odd: the gaps between them
  for (var p = 0; p < parts.length; p += 2) {
    var was = parts[p], now = plainColumn(was, can);
    if (now === was) continue;
    parts[p] = now;
    var lost = textWidth(was) - textWidth(now);
    if (lost <= 0) continue;
    var pad = new Array(lost + 1).join(' ');
    // The gap after takes it back (the next column stays put); the last
    // column of a line takes it from the gap before (it stays at the right edge).
    if (p + 1 < parts.length && p + 2 < parts.length && parts[p + 2] !== '') parts[p + 1] += pad;
    else if (p >= 2 && parts[p - 2] !== '') parts[p - 1] += pad;
  }
  return parts.join('');
}

// The bytes for a printer that prints them as they are (over USB or
// Bluetooth, through RawBT, the print hub's ESC/POS): each line's marked
// letters (textBytes) made plain for it (plainLine), the commands kept as
// they are — read as readEscPos reads them.
function escPosCommandLength(b, i) {
  var k = b[i + 1];
  if (b[i] === ESC) return k === 0x40 ? 2 : k === 0x61 || k === 0x45 || k === 0x64 ? 3 : k === 0x70 ? 5 : 2;
  if (k === 0x21) return 3;
  if (k === 0x56) return b[i + 2] === 65 || b[i + 2] === 66 ? 4 : 3;
  if (k === 0x28 && b[i + 2] === 0x6b) return 5 + b[i + 3] + b[i + 4] * 256;
  return 2;
}
function latin1(cp) { return cp >= 0x20 && cp <= 0xff && !(cp >= 0x7f && cp < 0xa0); }
export function plainEscPos(byteArray) {
  var b = byteArray || [], out = [], seg = '';
  function flushSeg() {
    if (!seg) return;
    var p = plainLine(seg, latin1);
    for (var j = 0; j < p.length; j++) out.push(p.charCodeAt(j) & 0xff);
    seg = '';
  }
  for (var i = 0; i < b.length; i++) {
    var c = b[i];
    if (c === ESC || c === GS) {
      flushSeg();
      var n = escPosCommandLength(b, i);
      for (var k = 0; k < n && i + k < b.length; k++) out.push(b[i + k]);
      i += n - 1;
      continue;
    }
    if (c === MARK) { var cp = markAt(b, i); if (cp != null) { seg += String.fromCodePoint(cp); i += 6; } continue; }
    if (c < 0x20) { flushSeg(); out.push(c); continue; }
    seg += String.fromCharCode(c);
  }
  flushSeg();
  return out;
}

// The bytes for a printer, as plainEscPos, except that a line with letters
// the printer lacks (Chinese, Thai, Arabic…) goes as a picture of that line
// (GS v 0), drawn with this device's own fonts in the printer's own letter
// cells (12 x 24 dots, bigger for big letters), so its columns stay where
// the till laid them out. Lines of plain letters stay text. Without a
// canvas to draw on: plainEscPos.
function canDraw() { try { return typeof document !== 'undefined' && !!document.createElement('canvas').getContext('2d'); } catch { return false; } }
function lineCols(byteArray) {
  var cols = LINE_WIDTH_58MM;
  readEscPos(byteArray).pages.forEach(function (p) { p.forEach(function (x) { if (x.t === 'line') cols = Math.max(cols, textWidth(x.text) * x.scale); }); });
  return cols;
}
var LINE_FONT = '"DejaVu Sans Mono", Menlo, Consolas, "Courier New", monospace';
var WORLD_FONT = 'system-ui, "Noto Sans", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", "Noto Sans Thai", "Noto Sans KR", "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans Arabic", sans-serif';
function lineRaster(text, st, cols) {
  var big = st.scale >= 2 ? 2 : 1, cw = 12 * big, ch = 24 * big;
  var W = cols * 12, H = ch + 6 * big; // a text line's height, its spacing in
  var canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  var g = canvas.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
  g.fillStyle = '#000'; g.textBaseline = 'middle';
  // The pieces: a plain letter, one cell; a run of others, the cells the
  // till gave it (a Chinese letter two).
  var cs = Array.from(text), segs = [], i = 0;
  while (i < cs.length) {
    var c = cs[i].codePointAt(0);
    if (latin1(c)) { segs.push({ t: cs[i], n: 1 }); i++; continue; }
    var run = '';
    while (i < cs.length && (!latin1(cs[i].codePointAt(0)) || (cs[i] === ' ' && i + 1 < cs.length && !latin1(cs[i + 1].codePointAt(0))))) { run += cs[i]; i++; }
    segs.push({ t: run, n: Math.max(1, textWidth(run)), run: true });
  }
  var used = segs.reduce(function (a, s) { return a + s.n; }, 0);
  var x = st.align === 'center' ? Math.floor((W - used * cw) / 2) : st.align === 'right' ? W - used * cw : 0;
  var weight = st.bold ? '700 ' : '500 ';
  segs.forEach(function (s) {
    var room = s.n * cw;
    if (s.run) {
      g.font = weight + Math.round(ch * 0.9) + 'px ' + WORLD_FONT;
      var w = g.measureText(s.t).width, sq = w > room ? room / w : 1;
      g.save(); g.translate(x, H / 2); g.scale(sq, 1); g.fillText(s.t, 0, 0); g.restore();
    } else if (s.t !== ' ') {
      g.font = weight + Math.round(cw / 0.6) + 'px ' + LINE_FONT;
      var lw = g.measureText(s.t).width;
      g.save(); g.translate(x + Math.max(0, (cw - lw) / 2), H / 2); if (lw > cw) g.scale(cw / lw, 1); g.fillText(s.t, 0, 0); g.restore();
    }
    x += room;
  });
  var px = g.getImageData(0, 0, W, H).data, rowBytes = Math.ceil(W / 8);
  var out = [GS, 0x76, 0x30, 0x00, rowBytes & 0xff, rowBytes >> 8, H & 0xff, H >> 8];
  for (var yy = 0; yy < H; yy++) {
    for (var bx = 0; bx < rowBytes; bx++) {
      var v = 0;
      for (var bit = 0; bit < 8; bit++) {
        var xx = bx * 8 + bit;
        if (xx < W) { var o = (yy * W + xx) * 4; if (px[o] + px[o + 1] + px[o + 2] < 420) v |= 0x80 >> bit; }
      }
      out.push(v);
    }
  }
  return out;
}
export function printerEscPos(byteArray) {
  var b = byteArray || [];
  if (!canDraw()) return plainEscPos(b);
  var cols = null;
  var out = [], seg = '', st = { align: 'left', bold: false, scale: 1 };
  var segStart = 0; // where in out this line's text starts
  function flushLine(nl) {
    if (seg && Array.from(seg).some(function (x) { return !latin1(x.codePointAt(0)); })) {
      if (cols == null) cols = lineCols(b);
      out.length = segStart;
      // The picture, left-aligned (its own alignment is drawn in), then the
      // line's alignment back.
      out.push(ESC, 0x61, 0);
      out.push.apply(out, lineRaster(seg, st, cols));
      out.push(ESC, 0x61, st.align === 'center' ? 1 : st.align === 'right' ? 2 : 0);
      seg = '';
      return; // the picture ends its own line: no line feed
    }
    if (seg) { var p = plainLine(seg, latin1); for (var j = 0; j < p.length; j++) out.push(p.charCodeAt(j) & 0xff); }
    seg = '';
    if (nl) out.push(0x0a);
  }
  for (var i = 0; i < b.length; i++) {
    var c = b[i];
    if (c === ESC || c === GS) {
      var n = escPosCommandLength(b, i);
      // Commands inside a line apply to it all (they come before its text).
      if (c === ESC && b[i + 1] === 0x40) st = { align: 'left', bold: false, scale: 1 };
      else if (c === ESC && b[i + 1] === 0x61) { var a = b[i + 2]; st.align = a === 1 || a === 49 ? 'center' : a === 2 || a === 50 ? 'right' : 'left'; }
      else if (c === ESC && b[i + 1] === 0x45) st.bold = !!(b[i + 2] & 1);
      else if (c === GS && b[i + 1] === 0x21) { var m = b[i + 2]; st.scale = Math.max(((m >> 4) & 7) + 1, (m & 7) + 1); }
      if (seg) flushLine(false);
      for (var k = 0; k < n && i + k < b.length; k++) out.push(b[i + k]);
      i += n - 1;
      segStart = out.length;
      continue;
    }
    if (c === MARK) { var cp = markAt(b, i); if (cp != null) { seg += String.fromCodePoint(cp); i += 6; } continue; }
    if (c === 0x0a) { flushLine(true); segStart = out.length; continue; }
    if (c < 0x20) { if (seg) flushLine(false); out.push(c); segStart = out.length; continue; }
    seg += String.fromCharCode(c);
  }
  if (seg) flushLine(false);
  return out;
}

// buildReceiptBytes(order, companyName, cashierName, opts) -> plain array
// of byte values (0-255) ready to send to a printer's bulk/write endpoint.
// opts.cutAfter (default true), opts.kickDrawer (default false — only
// relevant for a cash sale, left to the caller to decide).
export function buildReceiptBytes(order, companyName, cashierName, opts) {
  opts = opts || {};
  var width = opts.lineWidth || LINE_WIDTH_58MM;
  var out = [];
  out = out.concat(start(opts));
  out = out.concat(ALIGN_CENTER, BOLD_ON, DOUBLE_ON);
  out = out.concat(line(companyName || ''));
  out = out.concat(DOUBLE_OFF, BOLD_OFF);
  if (opts.extra) out = out.concat(line(opts.extra));
  out = out.concat(line('Order ' + order.orderNo + (order.fulfillment ? ' - ' + FULFILLMENT_EN[order.fulfillment] : '')));
  out = out.concat(line(new Date(order.createdAt).toLocaleString()));
  // Served by the waiter who looked after the table; the cashier who took
  // the money under it. Without a waiter, the cashier served.
  out = out.concat(line('Served by ' + (order.waiterName || cashierName || '') + (order.tableName ? ' at ' + order.tableName : '')));
  if (order.waiterName && cashierName) out = out.concat(line('Cashier: ' + cashierName));
  if (order.fulfillment === 'delivery') out = out.concat(deliveryBlock(order, width));
  else if (order.guestName || order.customerName) out = out.concat(line('Customer: ' + (order.guestName || order.customerName)));
  out = out.concat(ALIGN_LEFT);
  out = out.concat(line(new Array(width + 1).join('-')));
  (order.items || []).forEach(function (it) {
    out = out.concat(bigDish(it.qty + ' x ' + it.name, money2(it.lineTotal), width));
    if (it.modifiers && it.modifiers.length) out = out.concat(line('    + ' + modsEn(it.modifiers)));
    if (it.note) out = out.concat(line('    * ' + it.note));
    if (it.compReason) out = out.concat(line('    On the house: ' + it.compReason));
    else if (it.discount > 0 && it.discountName) out = out.concat(line('    ' + it.discountName + ' -' + Number(it.discount).toFixed(2)));
  });
  out = out.concat(line(new Array(width + 1).join('-')));
  // The dishes, their discounts, the service charge and taxes added on top.
  if (order.discountTotal > 0 || order.serviceCharge > 0 || (order.taxes || []).some(function (t) { return !t.included; })) {
    out = out.concat(line(twoColumn('Dishes', money2(order.itemsGross != null ? order.itemsGross : order.subtotal), width)));
    if (order.discountTotal > 0) out = out.concat(line(twoColumn('Discounts', '-' + money2(order.discountTotal), width)));
    if (order.serviceCharge > 0) out = out.concat(line(twoColumn((order.serviceName || 'Service charge') + (order.serviceRate ? ' ' + order.serviceRate + '%' : ''), money2(order.serviceCharge), width)));
    (order.taxes || []).filter(function (t) { return !t.included; }).forEach(function (t) { out = out.concat(line(twoColumn(t.name + ' ' + t.rate + '%', money2(t.amount), width))); });
  }
  out = out.concat(bigTotal('TOTAL', money2(order.total), width));
  (order.taxes || []).filter(function (t) { return t.included; }).forEach(function (t) { out = out.concat(line(twoColumn('incl. ' + t.name + ' ' + t.rate + '%', money2(t.amount), width))); });
  (order.refunds || []).forEach(function (r) {
    out = out.concat(line(twoColumn('Refunded ' + new Date(r.createdAt).toLocaleDateString(), '-' + money2(r.amount), width)));
  });
  if (order.refunds && order.refunds.length) out = out.concat(line(twoColumn('After refunds', money2(order.total - order.refunded), width)));
  if (order.paymentMethod === 'vip') out = out.concat(line('Paid from VIP balance' + (order.guestName ? ': ' + order.guestName : '')));
  else if (order.paymentMethod === 'iou') out = out.concat(line(order.iouPaidAt ? 'IOU, paid ' + new Date(order.iouPaidAt).toLocaleDateString() : 'IOU: owed by ' + (order.guestName || 'the guest')));
  var paidListed = false;
  if (order.paymentMethod === 'vip' || order.paymentMethod === 'iou') { /* said above */ }
  else if (order.payments && order.payments.length && (order.payments.length > 1 || order.payments[0].currency !== 'GHS' || order.payments[0].tendered != null)) {
    // Each way it was paid; foreign money with its rate; change in cedis.
    paidListed = true;
    order.payments.forEach(function (p) {
      out = out.concat(line(twoColumn((p.method === 'other' && p.label) || METHOD_EN[p.method] || p.method, money2(p.amount), width)));
      if (p.currency !== 'GHS') out = out.concat(line('  ' + (p.currency === 'CNY' ? 'RMB' : p.currency) + ' ' + Number(p.foreignAmount).toFixed(2) + ' @ ' + p.rate));
      if (p.tendered != null) out = out.concat(line('  Received ' + (p.currency === 'GHS' ? 'GHS' : p.currency === 'CNY' ? 'RMB' : p.currency) + ' ' + Number(p.tendered).toFixed(2)));
    });
    if (order.change > 0) out = out.concat(line(twoColumn('Change', money2(order.change), width)));
  } else out = out.concat(line('Paid by ' + (order.paymentLabel || METHOD_EN[order.paymentMethod] || String(order.paymentMethod || '').replace('_', ' '))));
  if (order.vipBalance != null) out = out.concat(line(twoColumn('VIP balance left', money2(order.vipBalance), width)));
  // The cash received and the change, unless listed with the payments above.
  if (order.cashTendered != null && !paidListed && !(order.payments && order.payments.length > 1)) {
    out = out.concat(line(twoColumn('Cash', money2(order.cashTendered), width)));
    out = out.concat(line(twoColumn('Change', money2(order.change), width)));
  }
  out = out.concat(ALIGN_CENTER);
  out = out.concat(line(''));
  out = out.concat(line(opts.footer === undefined ? 'Thank you!' : opts.footer));
  out = out.concat(FEED(3));
  if (opts.kickDrawer && !printPractice) out = out.concat(CASH_DRAWER_KICK);
  if (opts.cutAfter !== false) out = out.concat(CUT);
  return out;
}
function money2(n) { return 'GHS ' + Number(n || 0).toFixed(2); }
// A delivery's customer, on the receipt and the bill, for the rider: who,
// their phone and where, in bold between rules, the location in full.
function deliveryBlock(o, width) {
  var rule = new Array(width + 1).join('=');
  var who = o.customerName || o.guestName || '';
  var out = [].concat(ALIGN_LEFT, line(rule), BOLD_ON, line('DELIVERY'));
  if (who) wrapWords('Customer: ' + who, width, '  ').forEach(function (l) { out = out.concat(line(l)); });
  if (o.customerPhone) out = out.concat(line('Phone: ' + o.customerPhone));
  if (o.deliveryAddress) wrapWords('Location: ' + o.deliveryAddress, width, '  ').forEach(function (l) { out = out.concat(line(l)); });
  return out.concat(BOLD_OFF, line(rule), ALIGN_CENTER);
}
// Words wrapped to a width (in columns, a Chinese letter two), the lines
// after the first indented.
function wrapWords(text, width, indent) {
  var out = [], cur = '';
  String(text || '').split(/\s+/).filter(Boolean).forEach(function (w) {
    if (!cur) cur = w;
    else if (textWidth(cur + ' ' + w) <= width) cur += ' ' + w;
    else { out.push(cur); cur = (indent || '') + w; }
  });
  if (cur) out.push(cur);
  return out.length ? out : [''];
}
// A dish on a receipt or bill in big letters (double size, as Square
// prints it): "1 x Coke - Can 330ml", wrapped under its name, its price on
// the right of the last line, or on a line of its own when it does not fit.
// A dish on a receipt or bill: in bold, its name on the left and its price
// on the right of the line, the name going on to the next lines if long.
function bigDish(text, price, width) {
  var lines = wrapWords(text, width, '    ');
  var last = lines[lines.length - 1];
  if (textWidth(last) + 2 + textWidth(price) <= width) lines[lines.length - 1] = twoColumn(last, price, width);
  else lines.push(twoColumn('', price, width));
  var out = BOLD_ON.slice();
  lines.forEach(function (l) { out = out.concat(line(l)); });
  return out.concat(BOLD_OFF);
}
function bigTotal(label, amount, width) {
  var half = Math.floor(width / 2);
  var text = textWidth(label) + 1 + textWidth(amount) <= half ? twoColumn(label, amount, half) : null;
  if (text) return [].concat(BOLD_ON, DOUBLE_ON, line(text), DOUBLE_OFF, BOLD_OFF);
  return [].concat(BOLD_ON, DOUBLE_ON, line(label), line(twoColumn('', amount, half)), DOUBLE_OFF, BOLD_OFF);
}
// A dish's add-ons in English, as printers print them (no other script).
function modsEn(mods) {
  return mods.map(function (m) { return m.how === 'no' ? 'No ' + m.name : m.how === 'extra' ? 'Extra ' + m.name : m.how === 'side' ? m.name + ' on the side' : m.name; }).join(', ');
}
var FULFILLMENT_EN = { dine_in: 'Dine in', togo: 'To go', pickup: 'Pickup', delivery: 'Delivery' };
var METHOD_EN = { cash: 'Cash', mobile_money: 'Mobile Money', alipay: 'Alipay', wechat: 'WeChat Pay', vip: 'VIP', iou: 'IOU', other: 'Other', split: 'Split payment', card: 'Card', app: 'Paid on the app', gift_card: 'Gift card' };

// A QR code (ESC/POS GS ( k: model 2, module size, error correction M,
// stored then printed) — the printers that cannot print one skip it.
function qrBytes(data, size) {
  var d = textBytes(data);
  var len = d.length + 3;
  return bytes(
    [GS, 0x28, 0x6b, 4, 0, 0x31, 0x41, 0x32, 0x00],
    [GS, 0x28, 0x6b, 3, 0, 0x31, 0x43, size || 6],
    [GS, 0x28, 0x6b, 3, 0, 0x31, 0x45, 0x31],
    [GS, 0x28, 0x6b, len & 0xff, (len >> 8) & 0xff, 0x31, 0x50, 0x30], d,
    [GS, 0x28, 0x6b, 3, 0, 0x31, 0x51, 0x30]);
}

// buildBillBytes(tab, companyName, opts) -> the bill for a table's open
// order (not a receipt): its dishes, the service charge and taxes, what
// guests paid from their phones already, what is left; and opts.payUrl's
// QR code to pay it from a phone (restaurantTablePay).
export function buildBillBytes(tab, companyName, opts) {
  opts = opts || {};
  var width = opts.lineWidth || LINE_WIDTH_58MM;
  var bill = tab.bill || {};
  var rule = new Array(width + 1).join('_');
  var cedi = function (n) { return (n < 0 ? '-' : '') + '₵' + Math.abs(Number(n || 0)).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
  var now = new Date();
  // The head, as Square's: the restaurant and its address on the left, the
  // date and time on the right.
  var leftW = Math.max(10, width - 20);
  var left = [companyName || ''];
  String(opts.address || '').split(/\n|·|\|/).map(function (x) { return x.trim(); }).filter(Boolean)
    .forEach(function (x) { left = left.concat(wrapWords(x, leftW)); });
  var right = [now.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }), now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })];
  var out = [].concat(start(opts), ALIGN_LEFT);
  for (var h = 0; h < Math.max(left.length, right.length); h++) {
    var row = twoColumn(left[h] || '', right[h] || '', width);
    out = out.concat(h === 0 ? [].concat(BOLD_ON, line(row), BOLD_OFF) : line(row));
  }
  out = out.concat(line(rule));
  // The bill and its table, big in the middle.
  out = out.concat(ALIGN_CENTER, BOLD_ON, DOUBLE_ON);
  wrapWords('BILL - ' + (tab.tableName || tab.label || tab.name || ''), Math.floor(width / 2)).forEach(function (l) { out = out.concat(line(l)); });
  out = out.concat(DOUBLE_OFF, BOLD_OFF, ALIGN_LEFT);
  if (tab.waiterName) out = out.concat(line('Served by: ' + tab.waiterName));
  out = out.concat(line(rule), ALIGN_CENTER, BOLD_ON, line(BILL_KIND[tab.fulfillment] || 'FOR HERE'), BOLD_OFF, ALIGN_LEFT, line(rule));
  if (tab.fulfillment === 'delivery') out = out.concat(deliveryBlock(tab, width), ALIGN_LEFT);
  (tab.lines || []).forEach(function (it) {
    // The dish and its size apart ("Pickled Fish — Small"), as Square prints them.
    var cut = String(it.name || '').lastIndexOf(' — ');
    var dish = cut > 0 ? it.name.slice(0, cut) : it.name;
    var size = cut > 0 ? it.name.slice(cut + 3) : '';
    var gross = it.gross != null ? it.gross : it.lineTotal;
    var price = cedi(it.compReason || it.discount > 0 ? it.lineTotal : gross);
    var name = wrapWords(dish + (it.qty !== 1 ? ' × ' + it.qty : ''), width - textWidth(price) - 2);
    out = out.concat(BOLD_ON, line(twoColumn(name[0], price, width)));
    name.slice(1).forEach(function (l) { out = out.concat(line(l)); });
    out = out.concat(BOLD_OFF);
    var under = [size].concat(it.modifiers && it.modifiers.length ? [modsEn(it.modifiers)] : []).filter(Boolean).join(', ');
    if (under) wrapWords(under, width).forEach(function (l) { out = out.concat(line(l)); });
    if (it.note) out = out.concat(line('* ' + it.note));
    if (it.compReason || it.discount > 0) {
      out = out.concat(line(twoColumn('Original Price', cedi(gross), width)));
      out = out.concat(line(twoColumn(it.compReason ? 'On the house' : 'Discount: ' + (it.discountName || ''), cedi(-(it.compReason ? gross : it.discount)), width)));
    }
    if (it.qty !== 1 && it.unitPrice != null) out = out.concat(line('(' + cedi(it.unitPrice) + ' each)'));
  });
  out = out.concat(line(rule));
  if (bill.serviceCharge > 0) out = out.concat(line(twoColumn((bill.serviceName || 'Service charge') + (bill.serviceRate ? ' ' + bill.serviceRate + '%' : ''), cedi(bill.serviceCharge), width)));
  (bill.taxes || []).filter(function (t) { return !t.included; }).forEach(function (t) { out = out.concat(line(twoColumn(t.name + ' ' + t.rate + '%', cedi(t.amount), width))); });
  out = out.concat(BOLD_ON, line(twoColumn('Total', cedi(tab.total), width)), BOLD_OFF);
  var paid = (tab.paidAtTable || []).reduce(function (a, p) { return a + p.amount - (p.tip || 0); }, 0);
  if (paid > 0) {
    out = out.concat(line(twoColumn('Paid from phones', cedi(-paid), width)));
    out = out.concat(BOLD_ON, line(twoColumn('Left to pay', cedi(Math.max(0, tab.total - paid)), width)), BOLD_OFF);
  }
  if (opts.payUrl) {
    out = out.concat(ALIGN_CENTER, line(''), BOLD_ON, line('Scan to pay: card or MoMo'), BOLD_OFF, qrBytes(opts.payUrl, 6));
  }
  out = out.concat(FEED(3));
  if (opts.cutAfter !== false) out = out.concat(CUT);
  return out;
}
var BILL_KIND = { dine_in: 'FOR HERE', togo: 'TO GO', pickup: 'PICKUP', delivery: 'DELIVERY' };

// buildRunnerTicketBytes(ticket, companyName) -> the ticket the kitchen
// prints when an order's food is done (pages/KdsPage.jsx): big number, who
// it is for and where it goes (the table, the counter, or a delivery's
// address and phone), and every dish with its note.
export function buildRunnerTicketBytes(ticket, companyName, opts) {
  opts = opts || {};
  var width = opts.lineWidth || LINE_WIDTH_58MM;
  var rule = new Array(width + 1).join('-');
  var out = [].concat(start(opts), ALIGN_CENTER);
  if (companyName) out = out.concat(line(companyName));
  out = out.concat(BOLD_ON, DOUBLE_ON, line('#' + ticket.number + ' READY'), DOUBLE_OFF);
  var kind = FULFILLMENT_EN[ticket.fulfillment] || '';
  var where = ticket.fulfillment === 'togo' ? 'TO GO' : ticket.fulfillment === 'pickup' ? 'COUNTER' : ticket.fulfillment === 'delivery' ? 'DELIVERY' : (ticket.tableName || ticket.label || 'COUNTER');
  out = out.concat(DOUBLE_ON, line(where.toUpperCase().slice(0, 16)), DOUBLE_OFF, BOLD_OFF);
  if (kind && ticket.fulfillment === 'dine_in') out = out.concat(line(kind));
  out = out.concat(ALIGN_LEFT, line(rule));
  if (ticket.guestName || ticket.label) out = out.concat(BOLD_ON, line('For: ' + (ticket.guestName || ticket.label)), BOLD_OFF);
  if (ticket.fulfillment === 'delivery') {
    out = out.concat(line('To: ' + (ticket.deliveryAddress || '')));
    if (ticket.customerPhone) out = out.concat(line('Phone: ' + ticket.customerPhone));
  }
  if (ticket.waiterName) out = out.concat(line('Waiter: ' + ticket.waiterName));
  out = out.concat(line(rule));
  (ticket.items || []).forEach(function (it) {
    out = out.concat(BOLD_ON, line(it.qty + ' x ' + it.name), BOLD_OFF);
    if (it.mods && it.mods.length) out = out.concat(line('   + ' + modsEn(it.mods)));
    if (it.note) out = out.concat(line('   * ' + it.note));
  });
  if (ticket.note) out = out.concat(line(rule), line('Note: ' + ticket.note));
  out = out.concat(line(rule));
  out = out.concat(line('Sent ' + new Date(ticket.createdAt).toLocaleTimeString() + (ticket.sentBy ? ' by ' + ticket.sentBy : '')));
  out = out.concat(line('Ready ' + new Date().toLocaleTimeString()));
  out = out.concat(FEED(3), CUT);
  return out;
}

// buildKitchenChitBytes(chit, companyName, opts) -> a station's ticket,
// printed at the till when an order is sent or a course is called, for a
// station with no screen (backend restaurantKitchen chitsFor): the
// station, the number and the table in big letters, the course, any
// allergy alert, and each dish with its seat, add-ons and note.
var ALLERGEN_EN = { gluten: 'gluten', crustaceans: 'crustaceans', eggs: 'eggs', fish: 'fish', peanuts: 'peanuts', soy: 'soy', milk: 'milk', nuts: 'tree nuts', celery: 'celery', mustard: 'mustard', sesame: 'sesame', sulphites: 'sulphites', lupin: 'lupin', molluscs: 'molluscs' };
export function buildKitchenChitBytes(chit, companyName, opts) {
  opts = opts || {};
  var width = opts.lineWidth || LINE_WIDTH_58MM;
  var rule = new Array(width + 1).join('-');
  var out = [].concat(start(opts), ALIGN_CENTER);
  out = out.concat(BOLD_ON, line(String(chit.station || 'Kitchen').toUpperCase()), BOLD_OFF);
  out = out.concat(BOLD_ON, DOUBLE_ON, line('#' + chit.number), DOUBLE_OFF);
  var where = chit.fulfillment === 'togo' ? 'TO GO' : chit.fulfillment === 'pickup' ? 'COUNTER' : chit.fulfillment === 'delivery' ? 'DELIVERY' : (chit.tableName || chit.label || 'COUNTER');
  out = out.concat(DOUBLE_ON, line(where.toUpperCase().slice(0, 16)), DOUBLE_OFF, BOLD_OFF);
  if (opts.courseName) out = out.concat(BOLD_ON, line('** ' + opts.courseName.toUpperCase() + ' **'), BOLD_OFF);
  // Taken with no internet (pages/till/outage.js): the kitchen's only word of it.
  if (chit.offline) out = out.concat(BOLD_ON, line('NO INTERNET - TAKEN ' + new Date(chit.sentAt || Date.now()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })), BOLD_OFF);
  if (chit.waits) out = out.concat(BOLD_ON, line('WAIT: COOK WHEN IT IS CALLED'), BOLD_OFF);
  // Printed again from the till's Transactions: not a new order.
  if (chit.reprint) out = out.concat(BOLD_ON, line('** REPRINT - NOT A NEW ORDER **'), BOLD_OFF);
  out = out.concat(ALIGN_LEFT, line(rule));
  if (chit.allergens && chit.allergens.length || chit.allergy) {
    out = out.concat(BOLD_ON, line('!! ALLERGY: ' + (chit.allergens || []).map(function (a) { return ALLERGEN_EN[a] || a; }).join(', ')), BOLD_OFF);
    if (chit.allergy) out = out.concat(line('   ' + chit.allergy));
    out = out.concat(line(rule));
  }
  if (chit.guests) out = out.concat(line('Guests: ' + chit.guests));
  if (chit.waiterName) out = out.concat(line('Waiter: ' + chit.waiterName));
  (chit.items || []).forEach(function (it) {
    var clash = (it.allergens || []).filter(function (a) { return (chit.allergens || []).indexOf(a) >= 0; });
    out = out.concat(BOLD_ON, line((it.seat ? '[S' + it.seat + '] ' : '') + it.qty + ' x ' + it.name), BOLD_OFF);
    if (it.mods && it.mods.length) out = out.concat(line('   + ' + modsEn(it.mods)));
    if (it.note) out = out.concat(line('   * ' + it.note));
    if (clash.length) out = out.concat(line('   !! has ' + clash.map(function (a) { return ALLERGEN_EN[a] || a; }).join(', ')));
  });
  if (chit.note) out = out.concat(line(rule), line('Note: ' + chit.note));
  out = out.concat(line(rule), line('Sent ' + new Date(chit.sentAt || Date.now()).toLocaleTimeString()));
  out = out.concat(FEED(3), CUT);
  return out;
}

// buildKitchenReportBytes(report, companyName, opts) — the kitchen screen's
// report on paper (pages/till/KdsReports.jsx): its station, the days, the
// ticket times, what is on the screens now, what the kitchen made, what was
// taken off, what was taken with no internet, each station. In English, as
// the printer has no other letters. opts: { station, lineWidth }.
export function buildKitchenReportBytes(r, companyName, opts) {
  opts = opts || {};
  var width = opts.lineWidth || LINE_WIDTH_58MM;
  var rule = new Array(width + 1).join('-');
  var min = function (n) { return n == null ? '-' : (Math.round(n * 10) / 10) + ' min'; };
  var qty = function (n) { return String(Math.round(Number(n) * 100) / 100); };
  var day = function (d) { return new Date(d + 'T12:00:00').toLocaleDateString([], { day: 'numeric', month: 'short' }); };
  var T = r.totals || {};
  var out = [].concat(start(opts), ALIGN_CENTER, BOLD_ON, DOUBLE_ON, line('KITCHEN REPORT'), DOUBLE_OFF, BOLD_OFF);
  out = out.concat(line(companyName || ''), BOLD_ON, line(String(opts.station || 'All stations').toUpperCase()), BOLD_OFF);
  out = out.concat(line(r.from === r.to ? day(r.from) : day(r.from) + ' - ' + day(r.to)), line('Printed ' + new Date().toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })));
  out = out.concat(ALIGN_LEFT, line(rule), BOLD_ON, line('TICKET TIMES'), BOLD_OFF);
  out = out.concat(line(twoColumn('Tickets', String(T.tickets || 0), width)), line(twoColumn('Half ready within', min(T.median), width)),
    line(twoColumn('Slowest tenth', min(T.p90), width)), line(twoColumn('On time', T.onTime == null ? '-' : T.onTime + '%', width)),
    line(twoColumn('Late (over ' + (r.targets ? r.targets.lateAfter : 20) + ' min)', String(T.late || 0), width)));
  if (r.now) {
    out = out.concat(line(rule), BOLD_ON, line('RIGHT NOW'), BOLD_OFF, line(twoColumn('Cooking', String(r.now.cooking), width)), line(twoColumn('Ready to serve', String(r.now.ready), width)));
    if (r.now.held) out = out.concat(line(twoColumn('Coming up (courses)', String(r.now.held), width)));
    if (r.now.oldestMinutes != null) out = out.concat(line(twoColumn('Oldest waiting', min(r.now.oldestMinutes), width)));
  }
  out = out.concat(line(rule), BOLD_ON, line('MADE: ' + qty(r.madeTotal || 0) + ' DISHES'), BOLD_OFF);
  (r.made || []).slice(0, 15).forEach(function (d) { out = out.concat(line(twoColumn(d.name, qty(d.qty), width))); });
  if ((r.made || []).length > 15) out = out.concat(line('...and ' + (r.made.length - 15) + ' more'));
  if (r.takenOffTotal > 0) {
    out = out.concat(line(rule), BOLD_ON, line('TAKEN OFF: ' + qty(r.takenOffTotal)), BOLD_OFF);
    (r.takenOff || []).forEach(function (d) { out = out.concat(line(twoColumn(d.name, qty(d.qty), width))); });
  }
  if (r.offline && r.offline.tickets > 0) out = out.concat(line(rule), line('No internet: ' + r.offline.tickets + ' ticket(s), ' + qty(r.offline.dishes) + ' dish(es)'), line('made, not timed'));
  if ((r.byStation || []).length > 1) {
    out = out.concat(line(rule), BOLD_ON, line('EACH STATION (MEDIAN)'), BOLD_OFF);
    r.byStation.forEach(function (st) { out = out.concat(line(twoColumn(st.station + ' (' + st.tickets + ')', min(st.median), width))); });
  }
  out = out.concat(line(rule), FEED(3), CUT);
  return out;
}

// buildDrawerReportBytes(report, companyName, cashierName) -> same shape
// as the reference "Drawer Report" receipt this was built to match:
// header, Starting/Cash Sales/Refunds/Paid In-Out/Expected/Actual/
// Difference block, then the individual Paid In/Out log lines.
export function buildDrawerReportBytes(report, companyName, cashierName, opts) {
  opts = opts || {};
  var width = opts.lineWidth || LINE_WIDTH_58MM;
  var out = [];
  out = out.concat(start(opts));
  out = out.concat(ALIGN_LEFT, BOLD_ON);
  out = out.concat(line('Drawer Report: ' + (cashierName || '')));
  out = out.concat(BOLD_OFF);
  var opened = new Date(report.session.openedAt);
  var closed = report.session.closedAt ? new Date(report.session.closedAt) : null;
  out = out.concat(line(opened.toLocaleString() + (closed ? ' -' : '')));
  if (closed) out = out.concat(line(closed.toLocaleString()));
  out = out.concat(line(companyName || ''));
  out = out.concat(line(new Array(width + 1).join('-')));
  out = out.concat(line(twoColumn('Starting Cash', money2(report.startingCash), width)));
  out = out.concat(line(twoColumn('Cash Sales', money2(report.cashSales), width)));
  if (report.iouPaidCash > 0) out = out.concat(line(twoColumn('IOUs paid in cash', money2(report.iouPaidCash), width)));
  if (report.vipTopUpsCash > 0) out = out.concat(line(twoColumn('VIP money in cash', money2(report.vipTopUpsCash), width)));
  out = out.concat(line(twoColumn('Cash Refunds', money2(report.cashRefunds), width)));
  out = out.concat(line(twoColumn('Paid In/Out', (report.netPaidInOut < 0 ? '-' : '') + money2(Math.abs(report.netPaidInOut)), width)));
  if (report.safeDrops > 0) out = out.concat(line(twoColumn('Into the safe', '-' + money2(report.safeDrops), width)));
  if (report.pettyCash > 0) out = out.concat(line(twoColumn('Petty cash', '-' + money2(report.pettyCash), width)));
  out = out.concat(line(twoColumn('Expected in Drawer', money2(report.expected), width)));
  out = out.concat(line(twoColumn('Actual in Drawer', report.actual == null ? '' : money2(report.actual), width)));
  out = out.concat(line(twoColumn('Difference', report.difference == null ? '' : ((report.difference < 0 ? '-' : '') + money2(Math.abs(report.difference))), width)));
  out = out.concat(line(new Array(width + 1).join('-')));
  if (report.movements.length) {
    out = out.concat(BOLD_ON, line('PAID IN/OUT'), BOLD_OFF);
    report.movements.forEach(function (m) {
      var label = (m.direction === 'in' ? 'Paid in at ' : 'Paid out at ') + new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      out = out.concat(line(label));
      if (m.note) out = out.concat(line(m.note));
      out = out.concat(line(twoColumn('', (m.direction === 'out' ? '-' : '') + money2(m.amount), width)));
    });
    out = out.concat(line(twoColumn('Total Paid In/Out', (report.netPaidInOut < 0 ? '-' : '') + money2(Math.abs(report.netPaidInOut)), width)));
  }
  out = out.concat(FEED(3));
  if (opts.cutAfter !== false) out = out.concat(CUT);
  return out;
}

// buildTestBytes(companyName, width) -> a short test print: the width of
// the line the printer is set to, bold and big text, a QR code, a cut.
export function buildTestBytes(companyName, opts) {
  opts = opts || {};
  var width = opts.lineWidth || LINE_WIDTH_58MM;
  var out = [].concat(start(opts), ALIGN_CENTER, BOLD_ON, DOUBLE_ON, line(companyName || 'Printer test'), DOUBLE_OFF, BOLD_OFF);
  out = out.concat(line('Printer test'), line(new Date().toLocaleString()), ALIGN_LEFT);
  out = out.concat(line(new Array(width + 1).join('-')));
  out = out.concat(line(twoColumn('Normal text', 'GHS 12.50', width)), BOLD_ON, line(twoColumn('Bold text', 'GHS 99.00', width)), BOLD_OFF);
  out = out.concat(line(new Array(width + 1).join('-')), ALIGN_CENTER);
  out = out.concat(line('If you can read this, the'), line('printer is set up.'), qrBytes('https://starbartema.com', 6), line(''));
  out = out.concat(FEED(3));
  if (opts.kickDrawer && !printPractice) out = out.concat(CASH_DRAWER_KICK);
  out = out.concat(CUT);
  return out;
}

// ── The bytes read back ─────────────────────────────────────────────────
// Printers that do not take ESC/POS text (a Star TSP100 prints only
// pictures; a printer set up on the computer prints through its driver)
// get the same receipt drawn from what the builders above wrote: each line
// with its alignment, weight and size, the QR codes, feeds and cuts, and
// whether the cash drawer opens. Only the commands written above are read.
export function readEscPos(byteArray) {
  var b = byteArray || [];
  var pages = [[]];
  var st = { align: 'left', bold: false, scale: 1 };
  var text = '';
  var kick = false;
  var qrData = '';
  var cutAtEnd = false;
  function page() { return pages[pages.length - 1]; }
  function flush(force) {
    if (text || force) page().push({ t: 'line', text: text, align: st.align, bold: st.bold, scale: st.scale });
    text = '';
  }
  for (var i = 0; i < b.length; i++) {
    var c = b[i];
    if (c === 0x0a) { flush(true); cutAtEnd = false; continue; }
    if (c === ESC) {
      var k = b[i + 1];
      if (k === 0x40) { flush(); st = { align: 'left', bold: false, scale: 1 }; i += 1; }
      else if (k === 0x61) { var a = b[i + 2]; st.align = a === 1 || a === 49 ? 'center' : a === 2 || a === 50 ? 'right' : 'left'; i += 2; }
      else if (k === 0x45) { st.bold = !!(b[i + 2] & 1); i += 2; }
      else if (k === 0x64) { flush(); page().push({ t: 'feed', n: b[i + 2] || 0 }); i += 2; }
      else if (k === 0x70) { kick = true; i += 4; }
      else i += 1;
      continue;
    }
    if (c === GS) {
      var g = b[i + 1];
      if (g === 0x21) { var n = b[i + 2]; st.scale = Math.max(((n >> 4) & 7) + 1, (n & 7) + 1); i += 2; }
      else if (g === 0x56) {
        flush();
        var m = b[i + 2];
        i += m === 65 || m === 66 ? 3 : 2;
        pages.push([]);
        cutAtEnd = true;
      } else if (g === 0x28 && b[i + 2] === 0x6b) {
        var len = b[i + 3] + b[i + 4] * 256;
        var fn = b[i + 6];
        if (fn === 0x50) qrData = String.fromCharCode.apply(null, b.slice(i + 8, i + 5 + len));
        else if (fn === 0x51 && qrData) { flush(); page().push({ t: 'qr', data: qrData, align: st.align }); qrData = ''; }
        i += 4 + len;
      } else i += 1;
      continue;
    }
    if (c === MARK) { var mcp = markAt(b, i); if (mcp != null) { text += String.fromCodePoint(mcp); i += 6; } continue; }
    if (c >= 0x20) text += String.fromCharCode(c);
  }
  flush();
  // What came after the last cut (nothing, or a stray feed) is not a page.
  pages = pages.filter(function (p) { return p.some(function (x) { return x.t !== 'feed'; }); });
  var cols = LINE_WIDTH_58MM;
  pages.forEach(function (p) { p.forEach(function (x) { if (x.t === 'line') cols = Math.max(cols, textWidth(x.text) * x.scale); }); });
  return { pages: pages, cols: cols, kick: kick, cut: cutAtEnd };
}

function escapeHtml(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

// The receipt as a page for the computer's print system, on paper paperMm
// wide (80 or 58): the lines fill the printable width (72mm or 48mm) in a
// fixed-width font, each cut a new page (the printer's driver cuts there
// when set to cut after each page).
export async function escPosHtml(byteArray, paperMm) {
  var doc = readEscPos(byteArray);
  var widthMm = paperMm >= 80 ? 72 : 48;
  // A fixed-width letter is 0.55–0.61 of its size across (Consolas to
  // DejaVu Sans Mono): sized so a full line fits whichever the computer has.
  var font = widthMm / (doc.cols * 0.625);
  var body = '';
  for (var p = 0; p < doc.pages.length; p++) {
    body += '<section class="pg">';
    for (var j = 0; j < doc.pages[p].length; j++) {
      var x = doc.pages[p][j];
      if (x.t === 'feed') body += '<div style="height:' + (x.n * font * 1.25).toFixed(2) + 'mm"></div>';
      else if (x.t === 'qr') {
        var pic = await QRCode.toDataURL(x.data, { margin: 1, width: 360, errorCorrectionLevel: 'M' });
        body += '<div class="l" style="text-align:' + x.align + '"><img src="' + pic + '" alt=""></div>';
      } else body += '<div class="l' + (x.bold ? ' b' : '') + '" style="text-align:' + x.align + (x.scale > 1 ? ';font-size:' + (font * x.scale).toFixed(2) + 'mm' : '') + '">' + (x.text ? escapeHtml(x.text) : '&nbsp;') + '</div>';
    }
    body += '</section>';
  }
  return '<!doctype html><html><head><meta charset="utf-8"><title>Receipt</title><style>' +
    '@page { margin: 0; } html, body { margin: 0; padding: 0; background: #fff; color: #000; }' +
    'body { width: ' + widthMm + 'mm; margin: 0 auto; padding: 2mm 0; font-family: Menlo, Consolas, "DejaVu Sans Mono", "Courier New", monospace; font-size: ' + font.toFixed(2) + 'mm; line-height: 1.25; }' +
    '.l { white-space: pre-wrap; word-break: break-all; } .b { font-weight: 700; } img { width: 32mm; height: 32mm; image-rendering: pixelated; }' +
    '.pg + .pg { break-before: page; } * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }' +
    '</style></head><body>' + body + '</body></html>';
}

// One print at a time: the kitchen's tickets come several at once.
var systemQueue = Promise.resolve();

function printHtml(html) {
  var job = systemQueue.then(function () {
    return new Promise(function (resolve, reject) {
      var frame = document.createElement('iframe');
      frame.setAttribute('aria-hidden', 'true');
      frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
      document.body.appendChild(frame);
      var done = false;
      function finish(err) {
        if (done) return;
        done = true;
        setTimeout(function () { frame.remove(); }, 1000);
        if (err) reject(err); else resolve();
      }
      try {
        var d = frame.contentWindow.document;
        d.open(); d.write(html); d.close();
        var imgs = Array.prototype.slice.call(d.images);
        Promise.all(imgs.map(function (im) { return im.complete ? null : new Promise(function (r) { im.onload = r; im.onerror = r; }); })).then(function () {
          try {
            frame.contentWindow.focus();
            // Blocks while the print box is open; returns at once when
            // the browser prints without asking (Chrome's kiosk printing).
            frame.contentWindow.print();
            finish();
          } catch (err) { finish(err); }
        });
      } catch (err) { finish(err); }
    });
  });
  systemQueue = job.catch(function () { /* the next print goes ahead */ });
  return job;
}

// This computer's printer: whatever printer the device has set up with its
// maker's driver — a Star TSP100 over USB, Bluetooth or the network on a
// Mac or a Windows PC, an AirPrint printer on an iPad — through the
// browser's print box (or straight away, without it, in Chrome started
// with --kiosk-printing). Receipts are laid out for paperMm (80 or 58).
var SYSTEM_KEY = 'bamboo.printer.system';
export function systemPrinter(paperMm) {
  var mm = Number(paperMm) === 58 ? 58 : 80;
  return {
    kind: 'system',
    paper: mm,
    lineWidth: mm === 80 ? 42 : LINE_WIDTH_58MM,
    name: tr('this computer\'s printer'),
    write: async function (byteArray) { await printHtml(await escPosHtml(byteArray, mm)); },
    forget: async function () { saveSystemPrinter(null); }
  };
}
export function saveSystemPrinter(paperMm) {
  try { if (paperMm) localStorage.setItem(SYSTEM_KEY, String(paperMm)); else localStorage.removeItem(SYSTEM_KEY); } catch { /* kept for this visit only */ }
}
// The computer's printer, when it was chosen on this device before.
export function reconnectSystemPrinter() {
  var mm = null;
  try { mm = localStorage.getItem(SYSTEM_KEY); } catch { mm = null; }
  return mm ? systemPrinter(mm) : null;
}

// ── A Star printer, through Star's PassPRNT app ─────────────────────────
// A Star printer on the network (a TSP143LAN) or on Bluetooth (TSP100III
// BI, mPOP, SM-S230i… classic Bluetooth) is out of a web page's reach on a
// tablet. Star's free PassPRNT app (Android, iPhone, iPad) reaches it: the
// till hands it the receipt as a small HTML page in
// a starpassprnt:// link — the paper size (2 = 58mm, 3 = 80mm), a partial
// cut, the drawer opened first for cash — and PassPRNT prints it over the
// network or Bluetooth, then opens the back link, which brings
// the till back with passprnt_code / passprnt_message (readPassPrntReply)
// — except in a Home Screen app on an iPhone or iPad (passPrntComesBack).
// Several tickets go in one print, a dashed line between them.
var PASSPRNT_KEY = 'bamboo.printer.passprnt';

// PassPRNT reads the link by decoding all of it, splitting it into its
// parts, then decoding each part again. So the page must hold no % at all
// ("VAT 15%" on every receipt and bill: the page became unreadable, "E009
// No print data") and no & (a dish "Rice & beans": the page cut short
// there). Those, a + (which a decoder may turn into a space: "+ Extra
// shito") and < > are drawn by the page's own style instead.
var PASSPRNT_GLYPH = { '%': '<pc></pc>', '&': '<am></am>', '+': '<pl></pl>', '<': '<lt></lt>', '>': '<gt></gt>' };
function passPrntText(s) { return String(s).replace(/[%&+<>]/g, function (c) { return PASSPRNT_GLYPH[c]; }); }

// Kept as short as it can be: the whole page travels inside the link, and
// a long link may not reach PassPRNT whole (Star: keep the data passed
// between apps as small as possible). Each line is one short element — l
// left, c centred, r right, e an empty line fed — and the rare big or
// bold line carries its own style. Phone numbers stay plain text
// (format-detection, as Star advises).
async function passPrntHtml(byteArray) {
  var doc = readEscPos(byteArray);
  // The page is drawn at whatever width PassPRNT uses and scaled to the
  // paper: sizes are in parts of the width (vw), so a line fills it.
  var font = 100 / (doc.cols * 0.625);
  var body = '';
  for (var p = 0; p < doc.pages.length; p++) {
    if (p > 0) body += '<hr>';
    for (var j = 0; j < doc.pages[p].length; j++) {
      var x = doc.pages[p][j];
      var tag = x.align === 'center' ? 'c' : x.align === 'right' ? 'r' : 'l';
      if (x.t === 'feed') body += new Array(x.n + 1).join('<e></e>');
      else if (x.t === 'qr') {
        // Drawn as lines (SVG), not a picture in base64: no + / = for a
        // decoder to spoil (a bill's QR code to pay at the table).
        var svg = await QRCode.toString(x.data, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
        body += '<' + tag + '>' + svg + '</' + tag + '>';
      } else {
        var text = x.text ? passPrntText(x.text) : '';
        if (x.bold) text = '<b>' + text + '</b>';
        body += '<' + tag + (x.scale > 1 ? ' style="font-size:' + (font * x.scale).toFixed(1) + 'vw"' : '') + '>' + text + '</' + tag + '>';
      }
    }
  }
  return '<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="format-detection" content="telephone=no"><style>' +
    'body{margin:0;background:#fff;color:#000;font:' + font.toFixed(2) + 'vw/1.25 monospace}' +
    'l,c,r,e{display:block;min-height:1.25em;white-space:pre-wrap;word-break:break-all}c{text-align:center}r{text-align:right}' +
    'svg{width:40vw;height:40vw}hr{border:0;border-top:1px dashed #000;margin:4vw 0}' +
    'pc:before{content:"\\25"}am:before{content:"\\26"}pl:before{content:"\\2b"}lt:before{content:"\\3c"}gt:before{content:"\\3e"}' +
    '</style></head><body>' + body + '</body></html>';
}

// The link that hands a receipt to PassPRNT. port: one printer by its
// address (TCP:192.168.1.50, Star's port name), else the one chosen in
// PassPRNT.
// Each value in the link encoded as Star asks, to RFC 3986: encodeURIComponent
// leaves ! ' ( ) * as they are, and PassPRNT then cannot read the page at
// all ("E009 No print data") — every receipt ends "Thank you!", a dish's
// note starts "*", an allergy "!!". The test page has none: it printed.
function rfc3986(s) {
  return encodeURIComponent(s).replace(/[!'()*]/g, function (c) { return '%' + c.charCodeAt(0).toString(16).toUpperCase(); });
}
// drawerOk false: the drawer is not asked for even when the receipt would
// open it (no drawer plugged into the printer: passPrntDrawer). When it is,
// it opens once the receipt has printed ('after'), so a drawer that does
// not answer never keeps the receipt from printing.
export async function passPrntLink(byteArray, paperMm, backUrl, port, drawerOk) {
  var doc = readEscPos(byteArray);
  return 'starpassprnt://v1/print/nopreview?html=' + rfc3986(await passPrntHtml(byteArray)) +
    '&size=' + (Number(paperMm) === 58 ? '2' : '3') + '&cut=' + (doc.cut ? 'partial' : 'nocut') + '&drawer=' + (doc.kick && drawerOk !== false ? 'after' : 'off') +
    (port ? '&port=' + rfc3986(port) : '') + '&popup=enable' + (backUrl ? '&back=' + rfc3986(backUrl) : '');
}

// The way back from PassPRNT. It comes back by opening the till's web
// address — but an iPhone or iPad opens a web address in Safari, never in a
// Home Screen app (the till or kitchen screen added to the Home Screen):
// the staff would land in Safari, a till of its own (another sign-in, no
// printer chosen), and print again from there. So a Home Screen app on an
// iPhone or iPad gives PassPRNT a way back that no app answers
// (PASSPRNT_STAY — with none at all PassPRNT prints, then says "E002
// Callback parameter not set"): it prints and stays, and the ◀ at the
// top-left corner (or a swipe along the bottom edge) brings the till back
// just as it was. Kept per device, to change by hand (PrinterPanel):
// 'always' comes back by itself, 'never' does not.
var PASSPRNT_BACK_KEY = 'bamboo.printer.passprnt.back';
export var PASSPRNT_STAY = 'bamboo-os-stay://printed';
export function appleHomeScreenApp() {
  return typeof navigator !== 'undefined' && navigator.standalone === true;
}
export function passPrntComesBack() {
  var v = null;
  try { v = localStorage.getItem(PASSPRNT_BACK_KEY); } catch { v = null; }
  if (v === 'always') return true;
  if (v === 'never') return false;
  return !appleHomeScreenApp();
}
export function setPassPrntComesBack(on) {
  try { localStorage.setItem(PASSPRNT_BACK_KEY, on ? 'always' : 'never'); } catch { /* this visit only: the default */ }
}

// A cash drawer plugged into the Star printer, opened by PassPRNT before a
// cash sale's receipt — only when this device says there is one. Star
// warns that asking for the drawer with none plugged in "may not work
// properly": the receipts did not print. Kept per device (PrinterPanel),
// off until turned on.
var PASSPRNT_DRAWER_KEY = 'bamboo.printer.passprnt.drawer';
export function passPrntDrawer() {
  try { return localStorage.getItem(PASSPRNT_DRAWER_KEY) === '1'; } catch { return false; }
}
export function setPassPrntDrawer(on) {
  try { if (on) localStorage.setItem(PASSPRNT_DRAWER_KEY, '1'); else localStorage.removeItem(PASSPRNT_DRAWER_KEY); } catch { /* this visit only */ }
}

// Opens another app from the page (the screenshots catch it to check the link).
function launchApp(url) {
  if (typeof window !== 'undefined' && typeof window.__bambooLaunch === 'function') { window.__bambooLaunch(url); return; }
  window.location.href = url;
}

// opts.address: a printer on the network by its IP address (the kitchen's),
// else the printer chosen in PassPRNT.
export function passPrntPrinter(paperMm, opts) {
  var mm = Number(paperMm) === 58 ? 58 : 80;
  var address = opts && opts.address;
  return {
    kind: 'passprnt',
    paper: mm,
    address: address || null,
    lineWidth: mm === 80 ? 42 : LINE_WIDTH_58MM,
    name: address ? tr('Kitchen printer · {address}', { address: address }) : tr('Star printer (PassPRNT)'),
    write: async function (byteArray) {
      // Back to this page, the reply after the #, so the till does not reload
      // — or, from a Home Screen app on an iPhone or iPad, a way back no app
      // answers, so nothing opens Safari (above).
      var back = passPrntComesBack() ? window.location.href.split('#')[0] + '#passprnt' : PASSPRNT_STAY;
      launchApp(await passPrntLink(byteArray, mm, back, address ? 'TCP:' + address : '', !address && passPrntDrawer()));
    },
    forget: async function () { savePassPrnt(null); }
  };
}
export function savePassPrnt(paperMm) {
  try { if (paperMm) localStorage.setItem(PASSPRNT_KEY, String(paperMm)); else localStorage.removeItem(PASSPRNT_KEY); } catch { /* kept for this visit only */ }
}
export function reconnectPassPrnt() {
  var mm = null;
  try { mm = localStorage.getItem(PASSPRNT_KEY); } catch { mm = null; }
  return mm ? passPrntPrinter(mm) : null;
}
// ── An Android till's own printer, through the RawBT app ────────────────
// The receipt printer built into an Android till (the iMin Swan 2's, which
// the till reaches as the Bluetooth printer "BluetoothPrinter") and other
// ESC/POS printers on Bluetooth or USB: the free RawBT app (Google Play)
// prints the receipt's own bytes. The till hands them over in a rawbt link;
// RawBT not installed, Android opens its page on Google Play.
var RAWBT_KEY = 'bamboo.printer.rawbt';
var RAWBT_PLAY = 'https://play.google.com/store/apps/details?id=ru.a402d.rawbtprinter';
function toBase64(byteArray) {
  var s = '';
  for (var i = 0; i < byteArray.length; i++) s += String.fromCharCode(byteArray[i]);
  return btoa(s);
}
export function rawBtLink(byteArray) {
  return 'intent:base64,' + toBase64(printerEscPos(byteArray)) + '#Intent;scheme=rawbt;package=ru.a402d.rawbtprinter;S.browser_fallback_url=' + encodeURIComponent(RAWBT_PLAY) + ';end;';
}
export function rawBtPrinter(paperMm) {
  var mm = Number(paperMm) === 58 ? 58 : 80;
  return {
    kind: 'rawbt',
    paper: mm,
    lineWidth: mm === 80 ? 42 : LINE_WIDTH_58MM,
    name: tr('Built-in printer (RawBT)'),
    write: async function (byteArray) { launchApp(rawBtLink(byteArray)); },
    forget: async function () { saveRawBt(null); }
  };
}
export function saveRawBt(paperMm) {
  try { if (paperMm) localStorage.setItem(RAWBT_KEY, String(paperMm)); else localStorage.removeItem(RAWBT_KEY); } catch { /* kept for this visit only */ }
}
export function reconnectRawBt() {
  var mm = null;
  try { mm = localStorage.getItem(RAWBT_KEY); } catch { mm = null; }
  return mm ? rawBtPrinter(mm) : null;
}

// ── A printing app, through Share (PrintGo and the like) ────────────────
// Bluetooth receipt-printer apps on an iPhone or iPad (PrintGo: Thermal &
// Bluetooth, and others) take no link from a web page, as PassPRNT does,
// but take a picture through the Share sheet. Each receipt is drawn as one
// picture the paper's width (its cuts as a gap and a dashed line), and
// Share opens with it: tap the app, which prints it. The Share sheet opens
// only from a tap: when the print comes after the till has talked to the
// server, a button on the till opens it.
var SHARE_KEY = 'bamboo.printer.share';
export function shareSupported() {
  try { return typeof navigator !== 'undefined' && !!navigator.share && !!navigator.canShare && navigator.canShare({ files: [new File([new Uint8Array(1)], 'r.png', { type: 'image/png' })] }); } catch { return false; }
}
function receiptPicture(byteArray, dots) {
  var doc = readEscPos(byteArray);
  var pages = doc.pages.map(function (p) { return drawPage(p, doc.cols, dots); });
  var gap = 48;
  var H = pages.reduce(function (a, c) { return a + c.height; }, 0) + gap * Math.max(0, pages.length - 1);
  var canvas = document.createElement('canvas');
  canvas.width = dots; canvas.height = Math.max(1, H);
  var g = canvas.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, dots, canvas.height);
  var y = 0;
  pages.forEach(function (c, i) {
    if (i > 0) {
      g.fillStyle = '#000';
      for (var x = 0; x < dots; x += 16) g.fillRect(x, y + gap / 2 - 1, 8, 2);
      y += gap;
    }
    g.drawImage(c, 0, y);
    y += c.height;
  });
  return new Promise(function (ok) { canvas.toBlob(function (b) { ok(b); }, 'image/png'); });
}
// The Share sheet, from a tap on a button the till shows when it could
// not open by itself; resolves once shared (or put aside).
function shareFromTap(file, title) {
  return new Promise(function (ok, fail) {
    var box = document.createElement('div');
    box.setAttribute('role', 'dialog');
    box.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:99999;padding:16px 16px calc(16px + env(safe-area-inset-bottom));background:#111;color:#fff;display:flex;gap:10px;align-items:center;justify-content:center;flex-wrap:wrap;font:600 16px system-ui,sans-serif;box-shadow:0 -4px 20px rgba(0,0,0,.3)';
    var go = document.createElement('button');
    go.type = 'button';
    go.textContent = '🖨️ ' + tr('Print {what}', { what: title || tr('the receipt') });
    go.style.cssText = 'padding:14px 22px;border-radius:12px;border:0;background:#16a34a;color:#fff;font:700 17px system-ui,sans-serif';
    var no = document.createElement('button');
    no.type = 'button';
    no.textContent = tr('Not now');
    no.style.cssText = 'padding:14px 18px;border-radius:12px;border:1px solid #555;background:transparent;color:#fff;font:600 16px system-ui,sans-serif';
    function close() { if (box.parentNode) box.parentNode.removeChild(box); }
    go.onclick = function () {
      navigator.share({ files: [file] }).then(function () { close(); ok(); }, function (e) { close(); if (e && e.name === 'AbortError') ok(); else fail(e); });
    };
    no.onclick = function () { close(); ok(); };
    box.appendChild(go); box.appendChild(no);
    document.body.appendChild(box);
  });
}
export function sharePrinter(paperMm) {
  var mm = Number(paperMm) === 58 ? 58 : 80;
  return {
    kind: 'share',
    paper: mm,
    lineWidth: mm === 80 ? 42 : LINE_WIDTH_58MM,
    name: tr('Printing app (PrintGo)'),
    write: async function (byteArray, meta) {
      if (!shareSupported()) throw new Error(tr('this device cannot share a picture with another app.'));
      var blob = await receiptPicture(byteArray, mm === 58 ? 384 : 576);
      var file = new File([blob], ((meta && meta.kind) || 'receipt') + '-' + Date.now() + '.png', { type: 'image/png' });
      try {
        await navigator.share({ files: [file] });
      } catch (e) {
        if (e && e.name === 'AbortError') return; // closed without choosing an app
        if (e && e.name === 'NotAllowedError') return shareFromTap(file, meta && meta.title);
        throw e;
      }
    },
    forget: async function () { saveShare(null); }
  };
}
export function saveShare(paperMm) {
  try { if (paperMm) localStorage.setItem(SHARE_KEY, String(paperMm)); else localStorage.removeItem(SHARE_KEY); } catch { /* kept for this visit only */ }
}
export function reconnectShare() {
  var mm = null;
  try { mm = localStorage.getItem(SHARE_KEY); } catch { mm = null; }
  return mm ? sharePrinter(mm) : null;
}

// Which device this is: Chrome on Android says its model when asked
// (I24D03: an iMin Swan 2). '' when it will not say.
export async function deviceModel() {
  try {
    if (typeof navigator !== 'undefined' && navigator.userAgentData && navigator.userAgentData.getHighEntropyValues) {
      var v = await navigator.userAgentData.getHighEntropyValues(['model']);
      if (v && v.model) return String(v.model);
    }
  } catch { /* not said */ }
  var m = /Android [\d.]+; ([^;)]+?)(?: Build|\))/.exec((typeof navigator !== 'undefined' && navigator.userAgent) || '');
  return m && m[1] !== 'K' ? m[1].trim() : '';
}
// An iMin till, by its model: iMin names them I + year + kind + number
// (I24D03: the Swan 2, a counter till with a printer built in).
export function iminTill(model) {
  var m = String(model || '').trim();
  if (/^I2[0-9]D0[1-9]$/i.test(m) || /\bswan\b/i.test(m)) return { name: /^I24D/i.test(m) || /swan ?2/i.test(m) ? 'iMin Swan 2' : /^I23D/i.test(m) || /swan ?1/i.test(m) ? 'iMin Swan 1' : 'iMin', model: m };
  if (/^I2[0-9][A-Z]\d{2}$/i.test(m) || /\bimin\b/i.test(m)) return { name: 'iMin', model: m };
  return null;
}

// ── A printer on the restaurant's network ───────────────────────────────
// A Star printer plugged into the router, set up once for the whole
// restaurant in Till settings → Printers (backend restaurantPrinters
// .service.js, Star CloudPRNT): the till sends its receipt, bill or report
// to the server as lines, and the printer fetches it, drawn as a picture.
// Chosen on each till for its receipts; tokenOf: the till's sign-in now.
var NETWORK_KEY = 'bamboo.printer.network';
export function networkPrinter(info, tokenOf) {
  var mm = Number(info.paper) === 58 ? 58 : 80;
  return {
    kind: 'network',
    id: info.id,
    paper: mm,
    lineWidth: mm === 80 ? 42 : LINE_WIDTH_58MM,
    name: info.name,
    // meta: { kind: 'receipt'|'bill'|'report'|'test', title }.
    write: async function (byteArray, meta) {
      var doc = readEscPos(byteArray);
      await posFetch('POST', '/pos/printers/' + info.id + '/print', tokenOf(), {
        kind: (meta && meta.kind) || 'receipt', title: (meta && meta.title) || '', doc: { cols: doc.cols, pages: doc.pages }, kick: doc.kick
      });
    },
    forget: async function () { saveNetworkPrinter(null); }
  };
}
export function saveNetworkPrinter(info) {
  try { if (info) localStorage.setItem(NETWORK_KEY, JSON.stringify({ id: info.id, name: info.name, paper: info.paper })); else localStorage.removeItem(NETWORK_KEY); } catch { /* kept for this visit only */ }
}
export function savedNetworkPrinter() {
  try { var s = JSON.parse(localStorage.getItem(NETWORK_KEY) || 'null'); return s && s.id ? s : null; } catch { return null; }
}

// ── An Epson printer on the network, by its address (ePOS-Print) ─────────
// An Epson TM printer with ePOS-Print turned on (its settings page →
// ePOS-Print) takes prints from a web page over the network: the till
// posts the receipt's own ESC/POS bytes to the printer's address, with no
// app and no computer in between — the way for an iPad, which can install
// nothing. The till is on https, so the printer is reached on https too:
// its certificate is one it made itself, which the iPad accepts once, by
// opening the printer's page (eposPage) and going on past the warning.
// The address and paper are kept on the device.
var EPOS_KEY = 'bamboo.printer.epos';
var EPOS_NS = 'http://www.epson-pos.com/schemas/2011/03/epos-print';
// What the printer answers when it could not print (ePOS-Print's codes).
var EPOS_WHY = {
  EPTR_COVER_OPEN: msg('the printer\'s cover is open'), EPTR_REC_EMPTY: msg('the printer is out of paper'),
  EPTR_AUTOCUTTER: msg('the paper cutter is stuck'), EPTR_MECHANICAL: msg('the printer has a fault'),
  EPTR_UNRECOVERABLE: msg('the printer has a fault: switch it off and on'), EX_TIMEOUT: msg('the printer did not answer in time'),
  DeviceNotFound: msg('the printer\'s device ID is not local_printer'), EX_BADPORT: msg('the printer is not connected'),
  SchemaError: msg('the printer did not understand the print'), PrintSystemError: msg('the printer is busy: try again')
};
export function eposPage(address) { return 'https://' + address + '/'; }
function toHex(byteArray) {
  var s = '';
  for (var i = 0; i < byteArray.length; i++) s += (byteArray[i] < 16 ? '0' : '') + byteArray[i].toString(16);
  return s;
}
var eposQueue = Promise.resolve();
// How each printer is reached: whether this page can read its answers.
var eposMode = {}; // address -> 'answers' | 'blind'
function eposXml(hex) {
  return '<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>' +
    '<epos-print xmlns="' + EPOS_NS + '">' + (hex ? '<command>' + hex + '</command>' : '') + '</epos-print></s:Body></s:Envelope>';
}
function eposPost(url, xml, blind) {
  return blind
    ? fetch(url, { method: 'POST', mode: 'no-cors', signal: eposTimeout(25000), headers: { 'Content-Type': 'text/plain' }, body: xml })
    : fetch(url, {
      method: 'POST', signal: eposTimeout(25000),
      headers: { 'Content-Type': 'text/xml; charset=utf-8', 'If-Modified-Since': 'Thu, 01 Jan 1970 00:00:00 GMT', SOAPAction: '""' },
      body: xml
    });
}
function eposTimeout(ms) {
  try { return typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined; } catch { return undefined; }
}
// Sends one print; resolves when the printer says it printed.
export function eposSend(address, byteArray) {
  var job = eposQueue.then(async function () {
    var url = 'https://' + address + '/cgi-bin/epos/service.cgi?devid=local_printer&timeout=20000';
    var unreachable = function (why) {
      return new Error(tr('this device cannot reach the printer at {address}. Open the printer\'s page once on this device and accept its warning, and check both are on the same Wi-Fi.', { address: address }) + (why ? ' (' + why + ')' : ''));
    };
    // Once per printer: can this page read its answers? An empty print
    // (nothing comes out) tells — so a receipt is never sent twice.
    if (!eposMode[address]) {
      try {
        await eposPost(url, eposXml(''), false);
        eposMode[address] = 'answers';
      } catch (e) {
        if (e && e.name === 'TimeoutError') throw new Error(tr('the printer at {address} did not answer: check it is switched on and on the same Wi-Fi as this device.', { address: address }));
        // It will not answer a web page from another site (no CORS) — or
        // cannot be reached at all; a plain post tells which.
        try { await eposPost(url, eposXml(''), true); } catch (e2) { throw unreachable((e && e.message) || (e2 && e2.message)); }
        eposMode[address] = 'blind';
      }
    }
    var xml = eposXml(toHex(printerEscPos(byteArray)));
    if (eposMode[address] === 'blind') {
      // The printer prints it; only its reply cannot be read.
      try { await eposPost(url, xml, true); } catch (e3) { eposMode[address] = null; throw unreachable(e3 && e3.message); }
      return;
    }
    var res;
    try { res = await eposPost(url, xml, false); } catch (e4) { eposMode[address] = null; throw unreachable(e4 && e4.message); }
    var text = await res.text().catch(function () { return ''; });
    if (!res.ok) throw new Error(tr('the printer answered {code}: is ePOS-Print turned on in its settings?', { code: res.status }));
    var ok = /success="true"/.test(text);
    if (!ok) {
      var code = (/code="([^"]*)"/.exec(text) || [])[1] || '';
      throw new Error(EPOS_WHY[code] ? tr(EPOS_WHY[code]) : tr('the printer could not print ({code})', { code: code || '?' }));
    }
  });
  eposQueue = job.catch(function () { /* the next print goes ahead */ });
  return job;
}
export function eposPrinter(info) {
  var mm = Number(info.paper) === 58 ? 58 : 80;
  return {
    kind: 'epos',
    address: info.address,
    paper: mm,
    lineWidth: mm === 80 ? 42 : LINE_WIDTH_58MM,
    name: tr('Epson printer at {address}', { address: info.address }),
    write: async function (byteArray) { await eposSend(info.address, byteArray); },
    forget: async function () { saveEposPrinter(null); }
  };
}
export function saveEposPrinter(info) {
  try { if (info) localStorage.setItem(EPOS_KEY, JSON.stringify({ address: info.address, paper: info.paper })); else localStorage.removeItem(EPOS_KEY); } catch { /* kept for this visit only */ }
}
export function reconnectEposPrinter() {
  var s = null;
  try { s = JSON.parse(localStorage.getItem(EPOS_KEY) || 'null'); } catch { s = null; }
  return s && kitchenAddressOk(s.address) ? eposPrinter(s) : null;
}

// ── The kitchen's printer ───────────────────────────────────────────────
// Kitchen tickets print by themselves as an order goes to the kitchen: on
// the till's own printer, or on a Star printer in the kitchen on the
// network (a TSP143LAN), by its address, through PassPRNT — receipts stay
// at the till. others: this till also prints the tickets that reached the
// kitchen without it (website, kiosk, table QR orders). Kept on the device.
var KITCHEN_KEY = 'bamboo.printer.kitchen';
export function kitchenSetup() {
  var s = null;
  try { s = JSON.parse(localStorage.getItem(KITCHEN_KEY) || 'null'); } catch { s = null; }
  s = s && typeof s === 'object' ? s : {};
  return { address: kitchenAddressOk(s.address) ? s.address : '', paper: Number(s.paper) === 58 ? 58 : 80, others: s.others !== false };
}
export function saveKitchenSetup(s) {
  try { localStorage.setItem(KITCHEN_KEY, JSON.stringify({ address: s.address || '', paper: s.paper, others: s.others !== false })); } catch { /* kept for this visit only */ }
}
// An address on the local network: 192.168.1.50.
export function kitchenAddressOk(a) {
  var m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(a || '').trim());
  return !!m && m.slice(1).every(function (n) { return Number(n) <= 255; });
}
// What kitchen tickets print on: the kitchen's own printer when it has an
// address, else the till's printer (or none).
export function kitchenPrinterFor(printer, setup) {
  return setup && setup.address ? passPrntPrinter(setup.paper, { address: setup.address }) : printer || null;
}

// PassPRNT's answer when it brings the till back: { ok, message }, or null
// when the page was not opened by it. The answer is taken off the address.
export function readPassPrntReply() {
  if (typeof window === 'undefined') return null;
  var href = window.location.href;
  var code = /[?&#]passprnt_code=([^&#]*)/.exec(href);
  if (!code && !/#passprnt\b/.test(href)) return null;
  var said = /[?&#]passprnt_message=([^&#]*)/.exec(href);
  var search = /passprnt_/.test(window.location.search) ? '' : window.location.search;
  try { window.history.replaceState(null, '', window.location.pathname + search); } catch { /* the address stays */ }
  if (!code) return null;
  var message = said ? decodeURIComponent(said[1].replace(/\+/g, ' ')) : '';
  return { ok: code[1] === '0', message: message };
}

// ── Star raster ─────────────────────────────────────────────────────────
// Star Micronics' TSP100 (futurePRNT, II, III) takes no text commands at
// all: only pictures, line by line (Star's raster mode). The receipt is
// drawn 576 dots wide (72mm at 203 dpi), turned to black and white, and
// sent as raster lines; a cut between pages, the drawer opened first.
var STAR_VENDOR = 0x0519;
var STAR_DOTS = 576;

function drawPage(page, cols, dots) {
  var charPx = dots / cols;
  var fontPx = charPx / 0.6;
  var lineH = Math.round(fontPx * 1.2);
  var height = 8;
  page.forEach(function (x) {
    if (x.t === 'feed') height += x.n * lineH;
    else if (x.t === 'qr') height += QRCode.create(x.data, { errorCorrectionLevel: 'M' }).modules.size * 6 + 24;
    else height += Math.round(lineH * x.scale);
  });
  var canvas = document.createElement('canvas');
  canvas.width = dots;
  canvas.height = Math.max(1, height);
  var g = canvas.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.fillStyle = '#000';
  g.textBaseline = 'top';
  var y = 4;
  page.forEach(function (x) {
    if (x.t === 'feed') { y += x.n * lineH; return; }
    if (x.t === 'qr') {
      var qr = QRCode.create(x.data, { errorCorrectionLevel: 'M' }).modules;
      var cell = 6, size = qr.size * cell;
      var left = x.align === 'center' ? Math.round((dots - size) / 2) : x.align === 'right' ? dots - size : 0;
      y += 12;
      for (var r = 0; r < qr.size; r++) for (var q = 0; q < qr.size; q++) if (qr.data[r * qr.size + q]) g.fillRect(left + q * cell, y + r * cell, cell, cell);
      y += size + 12;
      return;
    }
    var px = fontPx * x.scale;
    g.font = (x.bold ? '700 ' : '500 ') + px.toFixed(1) + 'px Menlo, Consolas, "DejaVu Sans Mono", "Courier New", monospace';
    // A line wider than the paper is narrowed to fit.
    var w = g.measureText(x.text).width;
    var squeeze = w > dots ? dots / w : 1;
    g.save();
    var at = x.align === 'center' ? (dots - w * squeeze) / 2 : x.align === 'right' ? dots - w * squeeze : 0;
    g.translate(at, y);
    g.scale(squeeze, 1);
    g.fillText(x.text, 0, Math.round((lineH * x.scale - px) / 2));
    g.restore();
    y += Math.round(lineH * x.scale);
  });
  return canvas;
}

function ascii(s) { return Array.prototype.map.call(s, function (ch) { return ch.charCodeAt(0); }); }

// escPosToStarRaster(bytes) -> the same receipt as Star raster commands.
export function escPosToStarRaster(byteArray, dots) {
  dots = dots || STAR_DOTS;
  var doc = readEscPos(byteArray);
  var rowBytes = Math.ceil(dots / 8);
  var out = [];
  if (doc.kick) out.push(0x07); // the cash drawer (BEL: drawer 1)
  out = out.concat(ascii('\x1b*rA'), ascii('\x1b*rP0\x00'), ascii('\x1b*rF13\x00'), ascii(doc.cut ? '\x1b*rE13\x00' : '\x1b*rE1\x00'));
  doc.pages.forEach(function (page, n) {
    if (n > 0) out = out.concat([ESC, 0x0c, 0x00]); // a page ends: feed and cut
    var canvas = drawPage(page, doc.cols, dots);
    var px = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    for (var yy = 0; yy < canvas.height; yy++) {
      var row = new Array(rowBytes).fill(0);
      for (var xx = 0; xx < dots; xx++) {
        var o = (yy * dots + xx) * 4;
        if (px[o] + px[o + 1] + px[o + 2] < 420) row[xx >> 3] |= 0x80 >> (xx & 7);
      }
      out.push(0x62, rowBytes & 0xff, (rowBytes >> 8) & 0xff);
      for (var z = 0; z < rowBytes; z++) out.push(row[z]);
    }
  });
  out = out.concat(ascii('\x1b*rB'));
  return new Uint8Array(out);
}

// ── WebUSB ──────────────────────────────────────────────────────────────

export function usbSupported() {
  return typeof navigator !== 'undefined' && !!navigator.usb;
}

// No vendor/product filter — thermal printers span dozens of USB VID/PIDs
// (Epson, Star, and a long tail of unbranded 58/80mm printers), and many
// generic ones use a vendor-specific interface class rather than the
// standard USB Printer class (0x07), so filtering would hide real
// candidates more often than it narrows a genuinely long list.
export async function requestUsbPrinter() {
  if (!usbSupported()) throw new Error(tr('This browser doesn\'t support WebUSB — use Chrome or Edge.'));
  var device = await navigator.usb.requestDevice({ filters: [] });
  return connectUsbPrinter(device);
}

// USB classes Chrome never lets a web page claim: audio, HID (barcode
// scanners, keyboards), mass storage, smart cards, video, audio/video,
// wireless. A device with only these is not a printer.
var PROTECTED_CLASSES = [0x01, 0x03, 0x08, 0x0b, 0x0e, 0x10, 0xe0];

// The interfaces on a device worth trying to print through, the USB printer
// class (0x07) first, then vendor-specific ones (most unbranded ESC/POS
// printers), then anything else with a way in: a printer with a built-in
// serial port or scanner may list another interface first.
function printerInterfaces(device) {
  var list = [];
  device.configuration.interfaces.forEach(function (itf) {
    itf.alternates.forEach(function (alt) {
      if (PROTECTED_CLASSES.indexOf(alt.interfaceClass) >= 0) return;
      var out = alt.endpoints.find(function (e) { return e.direction === 'out' && e.type === 'bulk'; }) || alt.endpoints.find(function (e) { return e.direction === 'out'; });
      if (!out) return;
      list.push({ iface: itf.interfaceNumber, alt: alt.alternateSetting, endpoint: out.endpointNumber, rank: alt.interfaceClass === 0x07 ? 0 : alt.interfaceClass === 0xff ? 1 : 2 });
    });
  });
  return list.sort(function (a, b) { return a.rank - b.rank; });
}

async function connectUsbPrinter(device) {
  if (!device.opened) await device.open();
  if (!device.configuration) await device.selectConfiguration(1);
  var list = printerInterfaces(device);
  if (!list.length) {
    var onlyProtected = device.configuration.interfaces.some(function (itf) { return PROTECTED_CLASSES.indexOf(itf.alternates[0].interfaceClass) >= 0; });
    try { await device.close(); } catch { /* closing is best-effort */ }
    throw new Error(onlyProtected ? tr('That is not a printer: it looks like a scanner, keyboard or card reader. Pair again and pick the printer.') : tr('No usable USB endpoint found on that device — is it a printer?'));
  }
  // "Unable to claim interface" means something else holds it: another tab
  // or app on this device, or the system's own printer driver. Try each way
  // in before giving up, and let go of the device so the next try is clean.
  var picked = null;
  for (var i = 0; i < list.length && !picked; i++) {
    try {
      await device.claimInterface(list[i].iface);
      if (list[i].alt) await device.selectAlternateInterface(list[i].iface, list[i].alt);
      picked = list[i];
    } catch { /* try the next interface */ }
  }
  if (!picked) {
    try { await device.close(); } catch { /* closing is best-effort */ }
    throw new Error(tr('The printer is busy: another app or browser tab is using it. Close any other tab with the till or the kitchen screen; if the tablet asked which app should open the printer, clear that choice; then unplug the printer, plug it back in and pair it again.'));
  }
  // Let go when the page goes away, so a reload, the kitchen screen or
  // another app can claim the printer without unplugging it.
  if (typeof window !== 'undefined' && !device.__releaseOnHide) {
    device.__releaseOnHide = true;
    window.addEventListener('pagehide', function () { if (device.opened) device.close().catch(function () { /* the page is going */ }); });
  }
  // A Star printer gets the receipt as a picture (Star raster), 80mm wide.
  var star = device.vendorId === STAR_VENDOR;
  return {
    kind: 'usb',
    star: star,
    lineWidth: star ? 42 : LINE_WIDTH_58MM,
    name: device.productName || (star ? 'Star' : tr('USB printer')),
    write: async function (byteArray) {
      // Back from the background cache with the device let go: take it again.
      if (!device.opened) {
        await device.open();
        await device.claimInterface(picked.iface);
      }
      var data = star ? escPosToStarRaster(byteArray) : new Uint8Array(printerEscPos(byteArray));
      // In pieces: a picture receipt is tens of kilobytes.
      for (var i = 0; i < data.length; i += 16384) await device.transferOut(picked.endpoint, data.slice(i, i + 16384));
    },
    forget: async function () { try { if (device.forget) await device.forget(); else await device.close(); } catch { /* already let go */ } }
  };
}

// Silently reconnects to a printer the user already granted USB access to
// in an earlier session — no new pairing prompt, since the permission
// already exists (per the WebUSB spec, getDevices() only ever returns
// devices previously approved via requestDevice()). Every approved device
// is tried: the first may be a scanner picked by mistake.
export async function reconnectUsbPrinter() {
  if (!usbSupported()) return null;
  var devices = await navigator.usb.getDevices();
  for (var i = 0; i < devices.length; i++) {
    try { return await connectUsbPrinter(devices[i]); } catch { /* try the next one */ }
  }
  return null;
}

// ── WebBluetooth ────────────────────────────────────────────────────────

// A browser only reaches Bluetooth Low Energy printers. There is no single
// BLE printing standard, so these are the services the common receipt
// printers expose (the 0x18f0 one, the "e7810a71" one most unbranded 58/80mm
// printers use, Microchip's transparent UART, and the HM-10-style ones), and
// the characteristic each one writes to. A printer that only speaks classic
// Bluetooth (SPP) cannot be reached from a web page at all.
var BLE_PRINTER_SERVICES = [0x18f0, 'e7810a71-73ae-499d-8c15-faa9aef0c3f2', '49535343-fe7d-4ae5-8fa9-9fafd205e455', 0xff00, 0xffe0, 0xfff0, 0xae30, 0xfee7];
var BLE_WRITE_CHARACTERISTICS = [0x2af1, 'bef8d6c9-9c21-4c9e-b632-bd58c1009f9f', '49535343-8841-43f4-a8d4-ecbe34729bb3', 0xff02, 0xffe1, 0xfff2, 0xae01];

function bleUuid(v) {
  return typeof v === 'number' ? '0000' + v.toString(16).padStart(4, '0') + '-0000-1000-8000-00805f9b34fb' : String(v).toLowerCase();
}

function withTimeout(promise, ms) {
  return new Promise(function (resolve, reject) {
    var timer = setTimeout(function () { reject(new Error('timeout')); }, ms);
    promise.then(function (v) { clearTimeout(timer); resolve(v); }, function (err) { clearTimeout(timer); reject(err); });
  });
}

function pause(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

export function bluetoothSupported() {
  return typeof navigator !== 'undefined' && !!navigator.bluetooth;
}

var BT_CLASSIC = msg('This printer has no Bluetooth Low Energy printing the browser can use: it probably only speaks classic Bluetooth, which web pages cannot reach. Connect it with its USB cable instead, or use a printer that supports Bluetooth LE.');
var BT_NO_CONNECT = msg('Could not connect to the printer. Switch it off and on, keep it close, make sure no other phone, tablet or printer app is connected to it, then pair again.');

// Every nearby device is listed: many printers do not announce what they
// can do until they are connected, so a filter would hide them.
export async function requestBluetoothPrinter() {
  if (!bluetoothSupported()) throw new Error(tr('This browser doesn\'t support WebBluetooth — use Chrome or Edge (desktop or Android).'));
  if (navigator.bluetooth.getAvailability && !(await navigator.bluetooth.getAvailability())) {
    throw new Error(tr('Bluetooth is off or not allowed. Turn Bluetooth on, and allow Chrome to find nearby devices (Android settings → Apps → Chrome → Permissions → Nearby devices, and Location on older tablets), then try again.'));
  }
  var device;
  try {
    device = await navigator.bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: BLE_PRINTER_SERVICES });
  } catch (err) {
    if (err && err.name === 'NotFoundError') throw new Error(tr('No printer was picked. If yours is not in the list, it is probably a classic Bluetooth printer, which web pages cannot reach: connect it with its USB cable instead.'));
    throw err;
  }
  return connectBluetoothPrinter(device);
}

// The first writable characteristic on a known printer service, the known
// write characteristics first.
async function findBleWriter(server) {
  var services = [];
  try { services = await server.getPrimaryServices(); } catch { services = []; }
  var rank = function (svc) { var n = BLE_PRINTER_SERVICES.map(bleUuid).indexOf(String(svc.uuid).toLowerCase()); return n < 0 ? 99 : n; };
  services.sort(function (a, b) { return rank(a) - rank(b); });
  var known = BLE_WRITE_CHARACTERISTICS.map(bleUuid);
  var fallback = null;
  for (var i = 0; i < services.length; i++) {
    var chars = [];
    try { chars = await services[i].getCharacteristics(); } catch { chars = []; }
    for (var j = 0; j < chars.length; j++) {
      var c = chars[j];
      if (!(c.properties && (c.properties.write || c.properties.writeWithoutResponse))) continue;
      if (known.indexOf(String(c.uuid).toLowerCase()) >= 0) return c;
      if (!fallback) fallback = c;
    }
  }
  return fallback;
}

async function connectBluetoothPrinter(device) {
  var server;
  try { server = await withTimeout(device.gatt.connect(), 15000); } catch { throw new Error(tr(BT_NO_CONNECT)); }
  var ch = await findBleWriter(server);
  if (!ch) {
    try { device.gatt.disconnect(); } catch { /* closing is best-effort */ }
    throw new Error(tr(BT_CLASSIC));
  }
  // Writes are capped by the link's packet size: start large, and drop to
  // the 20 bytes every BLE link takes if the printer refuses the first one.
  var size = 180;
  return {
    kind: 'bluetooth',
    lineWidth: LINE_WIDTH_58MM,
    forget: async function () { try { if (device.gatt.connected) device.gatt.disconnect(); if (device.forget) await device.forget(); } catch { /* already let go */ } },
    name: device.name || tr('Bluetooth printer'),
    write: async function (byteArray) {
      // Printers drop the link when idle or switched off and on: connect again.
      if (!device.gatt.connected) {
        try { ch = await findBleWriter(await withTimeout(device.gatt.connect(), 15000)); } catch { ch = null; }
        if (!ch) throw new Error(tr(BT_NO_CONNECT));
      }
      var withResponse = !!ch.properties.write;
      var bytes = new Uint8Array(printerEscPos(byteArray));
      var i = 0;
      while (i < bytes.length) {
        var part = bytes.slice(i, i + size);
        try {
          if (withResponse) await (ch.writeValueWithResponse ? ch.writeValueWithResponse(part) : ch.writeValue(part));
          else await (ch.writeValueWithoutResponse ? ch.writeValueWithoutResponse(part) : ch.writeValue(part));
        } catch (err) {
          if (i === 0 && size > 20) { size = 20; continue; }
          throw err;
        }
        i += part.length;
        // Without an answer from the printer, give its buffer time to drain.
        if (!withResponse) await pause(12);
      }
    }
  };
}

export async function reconnectBluetoothPrinter() {
  if (!bluetoothSupported() || !navigator.bluetooth.getDevices) return null;
  var devices = await navigator.bluetooth.getDevices();
  for (var i = 0; i < devices.length; i++) {
    try { return await connectBluetoothPrinter(devices[i]); } catch { /* try the next one */ }
  }
  return null;
}
