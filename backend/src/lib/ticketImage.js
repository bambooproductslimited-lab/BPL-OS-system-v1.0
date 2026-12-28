// A printed ticket drawn as a picture (PNG), for the restaurant's network
// printers (services/restaurantPrinters.service.js — Star CloudPRNT prints
// a PNG on any of its printers, whatever their letters or commands). The
// ticket comes as lines, the same shape the till reads from its own
// printer bytes (frontend lib/thermalPrinter.js readEscPos):
//   { cols, pages: [[{ t: 'line', text, align, bold, scale } | { t: 'feed', n } | { t: 'qr', data, align } | { t: 'rule', weight }]] }
// (a rule: a line drawn across, weight dots thick, as Square's tickets have)
// drawn 576 dots wide for 80mm paper (72mm printed at 203 dpi) or 384 for
// 58mm, in the printer's own letter size (12x24 dots; 24x48 doubled), black
// on white. One picture per page.
var sharp = require('sharp');
var QRCode = require('qrcode');
var { font, CODE_POINTS } = require('./ticketFont');
var { plainLine, textWidth } = require('./plainText');
var ticketFonts = require('./ticketFonts');

var LINE_GAP = 6;     // dots between lines, as a receipt printer spaces them
var QR_DOT = 5;       // dots per square of a QR code

function widthOf(paperMm) { return Number(paperMm) === 58 ? 384 : 576; }

// The letters of a line as drawn: one the font has no letter for (Chinese,
// Thai, Japanese, Korean, an emoji) is left out, the English part of a
// two-language dish name printed (lib/plainText.js).
var HAS = new Set(CODE_POINTS);
function hasLetter(cp) { return HAS.has(cp); }
function chars(text) {
  return Array.from(plainLine(String(text == null ? '' : text).replace(/[\u0000-\u001f\u007f]/g, ''), hasLetter));
}

// The height a line takes, and how to draw it.
function ruleWeight(x) { return Math.max(1, Math.min(8, Math.round(Number(x.weight) || 2))); }
function measure(x) {
  if (x.t === 'rule') return ruleWeight(x) + 2 * LINE_GAP;
  if (x.t === 'feed') return Math.max(0, Number(x.n) || 0) * (24 + LINE_GAP);
  if (x.t === 'qr') {
    var n = QRCode.create(String(x.data || ' '), { errorCorrectionLevel: 'M' }).modules.size;
    return (n + 8) * QR_DOT + LINE_GAP;
  }
  var scale = Math.max(1, Math.min(4, Number(x.scale) || 1));
  return 24 * scale + LINE_GAP;
}

function drawGlyph(px, W, f, cp, left, top, mult) {
  var g = f.glyph(cp);
  for (var y = 0; y < f.h; y++) {
    for (var x = 0; x < f.w; x++) {
      if (!(g[y * f.rowBytes + (x >> 3)] & (0x80 >> (x & 7)))) continue;
      for (var dy = 0; dy < mult; dy++) {
        var row = (top + y * mult + dy) * W;
        for (var dx = 0; dx < mult; dx++) {
          var col = left + x * mult + dx;
          if (col >= 0 && col < W) px[row + col] = 0;
        }
      }
    }
  }
}

// ── letters of other languages ─────────────────────────────────────────
// A line as pieces: each letter the bitmap font has, one column; each run
// of letters it lacks (with the spaces between them), as many columns as
// the till gave it (a Chinese letter two: lib/plainText.js textWidth).
function segmentsOf(text) {
  var cs = Array.from(String(text == null ? '' : text).replace(/[\u0000-\u001f\u007f]/g, ''));
  var out = [], i = 0;
  while (i < cs.length) {
    var cp = cs[i].codePointAt(0);
    if (hasLetter(cp)) { out.push({ text: cs[i], cols: 1 }); i++; continue; }
    var run = '';
    while (i < cs.length) {
      var c = cs[i].codePointAt(0);
      if (!hasLetter(c)) { run += cs[i]; i++; continue; }
      // A space inside a run stays in it when more of the run follows.
      if (c === 32) { var j = i; while (j < cs.length && cs[j] === ' ') j++; if (j < cs.length && !hasLetter(cs[j].codePointAt(0))) { run += cs.slice(i, j).join(''); i = j; continue; } }
      break;
    }
    out.push({ text: run, cols: Math.max(1, textWidth(run)), run: true });
  }
  return out;
}
// The pieces that fit in a line of room columns.
function fitSegments(segs, room) {
  var out = [], used = 0;
  for (var k = 0; k < segs.length && used < room; k++) {
    var s = segs[k];
    if (used + s.cols <= room) { out.push(s); used += s.cols; continue; }
    if (s.run) { var t = '', c = 0; for (var ch of s.text) { var w = textWidth(ch); if (used + c + w > room) break; t += ch; c += w; } if (t) out.push({ text: t, cols: Math.max(1, c), run: true }); }
    break;
  }
  return out;
}
function runKey(text, bold, height, width) { return text + '\u0000' + (bold ? 'b' : 'r') + height + 'x' + width; }
var RUNS = new Map(); // drawn runs, kept for the next ticket
// A run drawn with the Noto fonts (Pango in sharp, which joins and places
// Arabic, Thai…), as ink: { w, h, ink } — one byte a dot, 1 for black.
async function drawRun(text, bold, height, width) {
  var key = runKey(text, bold, height, width);
  if (RUNS.has(key)) return RUNS.get(key);
  // A Chinese letter as wide as the two columns it takes.
  var size = Math.max(8, Math.round(height * 0.95));
  var markup = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  var img = sharp({ text: { text: markup, font: ticketFonts.FAMILY + (bold ? ' Bold ' : ' ') + size, dpi: 72 } }).greyscale();
  var meta = await img.clone().raw().toBuffer({ resolveWithObject: true });
  // Wider than its columns (a long run of Arabic or Thai): narrowed to fit.
  if (meta.info.width > width) meta = await sharp(meta.data, { raw: meta.info }).resize({ width: width, height: meta.info.height, fit: 'fill' }).raw().toBuffer({ resolveWithObject: true });
  var w = meta.info.width, h = meta.info.height, ch = meta.info.channels, ink = new Uint8Array(w * h);
  for (var p = 0; p < w * h; p++) ink[p] = meta.data[p * ch] >= 128 ? 1 : 0; // Pango draws white letters on black
  var out = { w: w, h: h, ink: ink };
  if (RUNS.size > 2000) RUNS.clear();
  RUNS.set(key, out);
  return out;
}
// A drawn run put into its columns, in the middle of its line's height.
function blitRun(px, W, H, r, left, top, lineH) {
  if (!r) return;
  var dy = Math.floor((lineH - r.h) / 2);
  for (var y = 0; y < r.h; y++) {
    var row = top + dy + y;
    if (row < 0 || row >= H) continue;
    for (var x = 0; x < r.w; x++) if (r.ink[y * r.w + x] && left + x >= 0 && left + x < W) px[row * W + left + x] = 0;
  }
}
// Every run on a ticket's pages drawn ahead (it takes a moment each), then
// the pages drawn from them. Without the fonts: null, and the letters the
// bitmap font lacks are left out (chars, above).
async function runsFor(pages, opts) {
  if (!ticketFonts.setUp()) return null;
  var runs = new Map();
  for (var p = 0; p < pages.length; p++) {
    var W = widthOf(opts.paperMm);
    var cols = Math.max(16, Math.min(Number(opts.cols) || (W === 576 ? 42 : 32), Math.floor(W / 12)));
    for (var i = 0; i < pages[p].length; i++) {
      var x = pages[p][i];
      if (!x || x.t !== 'line') continue;
      var scale = Math.max(1, Math.min(4, Number(x.scale) || 1));
      var f = font(!!x.bold, scale >= 2), mult = scale >= 2 ? Math.max(1, Math.floor(scale / 2)) : 1, cw = f.w * mult;
      var segs = fitSegments(segmentsOf(x.text), Math.floor((cols * 12) / cw));
      for (var k = 0; k < segs.length; k++) {
        if (!segs[k].run) continue;
        var key = runKey(segs[k].text, !!x.bold, f.h * mult, segs[k].cols * cw);
        if (!runs.has(key)) {
          try { runs.set(key, await drawRun(segs[k].text, !!x.bold, f.h * mult, segs[k].cols * cw)); } catch (e) { runs.set(key, null); }
        }
      }
    }
  }
  return runs;
}

// One page of lines drawn: { width, height, px } — one byte a dot, 0 black,
// 255 white.
function drawPage(lines, opts) {
  var W = widthOf(opts.paperMm);
  // A receipt or bill laid out narrower than the paper (fewer, bigger
  // letters): drawn at its own width, then enlarged to fill the paper.
  var cols0 = Math.max(16, Math.min(Number(opts.cols) || (W === 576 ? 42 : 32), Math.floor(W / 12)));
  if (opts.fill && !opts.inner && cols0 * 12 < W - 120) {
    var small = drawPage(lines, Object.assign({}, opts, { inner: cols0 * 12 }));
    return enlarge(small, W - 16, W);
  }
  if (opts.inner) W = opts.inner;
  var cols = Math.max(16, Math.min(Number(opts.cols) || (W === 576 ? 42 : 32), Math.floor(W / 12)));
  var left = Math.floor((W - cols * 12) / 2);
  var H = 8 + lines.reduce(function (a, x) { return a + measure(x); }, 0) + 16;
  var px = new Uint8Array(W * H).fill(255);
  var top = 8;
  lines.forEach(function (x) {
    var h = measure(x);
    if (x.t === 'rule') {
      for (var ry = 0; ry < ruleWeight(x); ry++) px.fill(0, (top + LINE_GAP + ry) * W + left, (top + LINE_GAP + ry) * W + left + cols * 12);
    } else if (x.t === 'qr') {
      var q = QRCode.create(String(x.data || ' '), { errorCorrectionLevel: 'M' }).modules;
      var side = (q.size + 8) * QR_DOT;
      var qx = x.align === 'left' ? left : x.align === 'right' ? left + cols * 12 - side : Math.floor((W - side) / 2);
      for (var r = 0; r < q.size; r++) {
        for (var c = 0; c < q.size; c++) {
          if (!q.get(r, c)) continue;
          for (var dy = 0; dy < QR_DOT; dy++) {
            var row = (top + (r + 4) * QR_DOT + dy) * W;
            for (var dx = 0; dx < QR_DOT; dx++) px[row + qx + (c + 4) * QR_DOT + dx] = 0;
          }
        }
      }
    } else if (x.t !== 'feed') {
      var scale = Math.max(1, Math.min(4, Number(x.scale) || 1));
      // Double size and up: the big letters, made bigger still past double.
      var f = font(!!x.bold, scale >= 2);
      var mult = scale >= 2 ? Math.max(1, Math.floor(scale / 2)) : 1;
      var cw = f.w * mult;
      var room = Math.floor((cols * 12) / cw);
      // Odd sizes (3x) sit a little lower so their line keeps its height.
      var lift = Math.max(0, Math.floor((24 * scale - f.h * mult) / 2));
      if (opts.runs) {
        // Every letter: the font's own, and the rest (Chinese, Thai…) in
        // runs drawn with the Noto fonts, each in the columns it takes.
        var segs = fitSegments(segmentsOf(x.text), room);
        var usedCols = segs.reduce(function (a, s) { return a + s.cols; }, 0);
        var at = x.align === 'center' ? left + Math.floor((cols * 12 - usedCols * cw) / 2) : x.align === 'right' ? left + cols * 12 - usedCols * cw : left;
        segs.forEach(function (s) {
          if (s.run) blitRun(px, W, H, opts.runs.get(runKey(s.text, !!x.bold, f.h * mult, s.cols * cw)), at, top + lift, f.h * mult);
          else drawGlyph(px, W, f, s.text.codePointAt(0), at, top + lift, mult);
          at += s.cols * cw;
        });
      } else {
        var text = chars(x.text).slice(0, room);
        var used = text.length * cw;
        var start = x.align === 'center' ? left + Math.floor((cols * 12 - used) / 2) : x.align === 'right' ? left + cols * 12 - used : left;
        text.forEach(function (ch, i) { drawGlyph(px, W, f, ch.codePointAt(0), start + i * cw, top + lift, mult); });
      }
    }
    top += h;
  });
  return { width: W, height: H, px: px };
}

// A drawn page made wider (its letters with it), in the middle of a page
// W dots wide: smoothed, then back to black and white.
function enlarge(d, toW, W) {
  var z = toW / d.width, H = Math.round(d.height * z), off = Math.floor((W - toW) / 2);
  var px = new Uint8Array(W * H).fill(255);
  for (var y = 0; y < H; y++) {
    var sy = Math.min(d.height - 1, (y + 0.5) / z - 0.5), y0 = Math.max(0, Math.floor(sy)), y1 = Math.min(d.height - 1, y0 + 1), fy = Math.max(0, sy - y0);
    for (var x = 0; x < toW; x++) {
      var sx = Math.min(d.width - 1, (x + 0.5) / z - 0.5), x0 = Math.max(0, Math.floor(sx)), x1 = Math.min(d.width - 1, x0 + 1), fx = Math.max(0, sx - x0);
      var v = (d.px[y0 * d.width + x0] * (1 - fx) + d.px[y0 * d.width + x1] * fx) * (1 - fy) + (d.px[y1 * d.width + x0] * (1 - fx) + d.px[y1 * d.width + x1] * fx) * fy;
      if (v < 140) px[y * W + off + x] = 0;
    }
  }
  return { width: W, height: H, px: px };
}

// One page of lines -> PNG.
async function renderPage(lines, opts) {
  var d = drawPage(lines, opts);
  // A grey picture of one channel (not colour): a printer opens it in a third
  // of the memory, and a long bill no longer comes back "511 Media Decoding Error".
  return sharp(Buffer.from(d.px.buffer), { raw: { width: d.width, height: d.height, channels: 1 } }).toColourspace('b-w').png({ compressionLevel: 6 }).toBuffer();
}

// One page as printer dots: each row packed 8 dots a byte, the leftmost the
// top bit, 1 for black — what a receipt printer's raster commands take
// (lib/printerBytes.js). { width, height, rowBytes, bits }.
function rasterPage(lines, opts) {
  var d = drawPage(lines, opts);
  var rowBytes = Math.ceil(d.width / 8);
  var bits = Buffer.alloc(rowBytes * d.height);
  for (var y = 0; y < d.height; y++) {
    for (var x = 0; x < d.width; x++) {
      if (d.px[y * d.width + x] < 128) bits[y * rowBytes + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  return { width: d.width, height: d.height, rowBytes: rowBytes, bits: bits };
}
async function rasterDoc(doc, opts) {
  opts = Object.assign({ cols: doc && doc.cols }, opts || {});
  var pages = ((doc && doc.pages) || []).filter(function (p) { return p && p.length; });
  opts.runs = await runsFor(pages, opts);
  return pages.map(function (p) { return rasterPage(p, opts); });
}

// Every page of a ticket, each a PNG.
async function renderDoc(doc, opts) {
  opts = Object.assign({ cols: doc && doc.cols }, opts || {});
  var pages = ((doc && doc.pages) || []).filter(function (p) { return p && p.length; });
  opts.runs = await runsFor(pages, opts);
  var out = [];
  for (var i = 0; i < pages.length; i++) out.push(await renderPage(pages[i], opts));
  return out;
}

// A text as it will print (before it is split into lines, so a dish's
// Chinese name does not wrap onto a line of its own).
function printable(text) { return ticketFonts.setUp() ? String(text == null ? '' : text) : chars(text).join(''); }

module.exports = { printable: printable, textWidth: textWidth, renderPage: renderPage, renderDoc: renderDoc, rasterPage: rasterPage, rasterDoc: rasterDoc, widthOf: widthOf };
