var crypto = require('crypto');
var { pool, withTransaction } = require('../db/pool');
var { fail } = require('../utils/errors');
var access = require('./restaurantTillAccess.service');
var activity = require('./restaurantActivity.service');
var ticketImage = require('../lib/ticketImage');
var printerBytes = require('../lib/printerBytes');

// The restaurant's printers on its network, as on Square: printers in the
// kitchens, at the bar and at the counter, each with a profile —
//   kitchen tickets for some stations (each kitchen prints only its own
//   dishes), the order summary for the cashier (every order sent, with
//   where each dish went), receipts and bills from the tills, and void
//   tickets when a dish already sent is taken off.
// A web page cannot reach a printer on the restaurant's network, so the
// printers fetch their work from this server instead (Star CloudPRNT):
// each printer, plugged into the router by Ethernet, is given the
// restaurant's printer link and asks it every few seconds whether there is
// anything to print. The first time a printer asks, it is added to the
// restaurant (by its MAC address) for a manager to name and set up in
// Till settings → Printers. What it prints is drawn as a picture
// (lib/ticketImage.js), so it prints the same on any Star CloudPRNT
// printer (mC-Print3, TSP100IV, TSP100III LAN…). A printer that is off or
// out of paper keeps its tickets until it is back; the tills say so.
//
// Kitchen tickets go out when the kitchen gets the order — sent from a
// till, a course called, paid, or from the website, a kiosk or a table's
// QR code with nobody at a till (restaurantPos keepTab, chargeOrder,
// fireCourse) — the same tickets the kitchen screen shows.

var ONLINE_SECONDS = 45;          // a printer asks every 5 seconds or so
var RESEND_SECONDS = 60;          // fetched but never said printed: sent again
var MAX_ATTEMPTS = 5;
var WHERE_EN = { togo: 'TO GO', pickup: 'PICKUP', delivery: 'DELIVERY' };
var ALLERGEN_EN = { gluten: 'gluten', crustaceans: 'crustaceans', eggs: 'eggs', fish: 'fish', peanuts: 'peanuts', soy: 'soy', milk: 'milk', nuts: 'tree nuts', celery: 'celery', mustard: 'mustard', sesame: 'sesame', sulphites: 'sulphites', lupin: 'lupin', molluscs: 'molluscs' };

function hhmm(d) { return new Date(d || Date.now()).toISOString().slice(11, 16); }
function colsOf(paperMm) { return Number(paperMm) === 58 ? 32 : 42; }
function L(text, o) { return Object.assign({ t: 'line', text: String(text == null ? '' : text), align: 'left', bold: false, scale: 1 }, o || {}); }
function wrap(text, width, indent) {
  var words = String(text || '').split(/\s+/).filter(Boolean), out = [], cur = '';
  words.forEach(function (w) {
    if (!cur) cur = w;
    else if (ticketImage.textWidth(cur + ' ' + w) <= width) cur += ' ' + w;
    else { out.push(cur); cur = (indent || '') + w; }
  });
  if (cur) out.push(cur);
  return out.length ? out : [''];
}
function modsText(mods) {
  return (mods || []).map(function (m) { return m.how === 'no' ? 'No ' + m.name : m.how === 'extra' ? 'Extra ' + m.name : m.how === 'side' ? m.name + ' on the side' : m.name; }).join(', ');
}
function modsOf(text) {
  if (!text) return [];
  try { return JSON.parse(text).map(function (m) { return { how: m[0], name: m[1] }; }); } catch (e) { return []; }
}
function whereOf(t) {
  // A table with more than one order: the table and this order's name.
  var place = t.table_name && t.label && t.label !== t.table_name ? t.table_name + ' · ' + t.label : t.table_name || t.label;
  return WHERE_EN[t.fulfillment] || String(place || 'COUNTER').toUpperCase();
}

// ── the tickets, as lines ──────────────────────────────────────────────
// Laid out as Square's kitchen tickets are: the table or guest in big
// letters, a heavy line, the date and time, how it is served between two
// thin lines, then each dish in big letters (double size: 21 letters a
// line on 80mm paper) with what was asked for it in small ones under it.
var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
var HOW_EN = { togo: 'TO GO', pickup: 'PICKUP', delivery: 'DELIVERY' };
function R(weight) { return { t: 'rule', weight: weight || 2 }; }
function big(text, o) { return L(text, Object.assign({ bold: true, scale: 2 }, o || {})); }
function pair(left, right, cols) {
  left = String(left || ''); right = String(right || '');
  if (left.length + right.length + 1 > cols) left = left.slice(0, Math.max(0, cols - right.length - 1));
  return left + ' '.repeat(Math.max(1, cols - left.length - right.length)) + right;
}
function dayOf(d) { d = new Date(d || Date.now()); return MONTHS[d.getUTCMonth()] + ' ' + d.getUTCDate() + ', ' + d.getUTCFullYear(); }
function clockOf(d) {
  d = new Date(d || Date.now());
  var h = d.getUTCHours(), m = d.getUTCMinutes();
  return ((h % 12) || 12) + ':' + (m < 10 ? '0' : '') + m + ' ' + (h < 12 ? 'AM' : 'PM');
}
// Who it is for, in big letters: a guest's name on a takeaway, else the table.
function headOf(t) {
  if (WHERE_EN[t.fulfillment] && (t.label || t.guest_name)) return String(t.label || t.guest_name);
  return whereOf(t);
}
// The top of a ticket: big name, heavy line, date and time, what it is and
// its number, then how it is served between thin lines.
function topOf(t, cols, what, when, extra) {
  var bc = Math.floor(cols / 2);
  var lines = wrap(headOf(t), bc).slice(0, 2).map(function (x) { return big(x); });
  lines.push(R(4), L(pair(dayOf(when), clockOf(when), cols)), L(pair(what, '#' + t.number, cols), { bold: true }), R(1));
  lines.push(L(HOW_EN[t.fulfillment] || 'FOR HERE', { align: 'center', bold: true }));
  (extra || []).forEach(function (x) { lines.push(x); });
  lines.push(R(1));
  return lines;
}
function allergyLines(t, cols) {
  if (!(t.allergens || []).length && !t.allergy) return [];
  var out = [];
  wrap('!! ALLERGY: ' + (t.allergens || []).map(function (a) { return ALLERGEN_EN[a] || a; }).join(', '), Math.floor(cols / 2)).forEach(function (x) { out.push(big(x)); });
  if (t.allergy) wrap(t.allergy, cols).forEach(function (x) { out.push(L(x, { bold: true })); });
  out.push(R(1));
  return out;
}
// One dish: "1x Coke - Can 330ml" in big letters, wrapped under its name,
// then its choices and note in small letters.
function dishLines(it, cols, sign) {
  var bc = Math.floor(cols / 2);
  var head = (it.seat ? 'S' + it.seat + ' ' : '') + (sign || '') + Number(it.qty) + ' x ';
  var out = wrap(head + ticketImage.printable(it.name), bc, ' '.repeat(Math.min(6, head.length))).map(function (x) { return big(x); });
  var mods = modsText(modsOf(it.mods));
  if (mods) wrap('+ ' + mods, cols - 4).forEach(function (x) { out.push(L('    ' + x, { bold: true })); });
  if (it.note) wrap('* ' + it.note, cols - 4).forEach(function (x) { out.push(L('    ' + x)); });
  return out;
}
function peopleLine(t) {
  return [t.waiter_name ? 'Waiter: ' + t.waiter_name : '', t.guests ? 'Guests: ' + t.guests : ''].filter(Boolean).join('   ');
}

// One kitchen's ticket: its dishes of one order (Square's kitchen ticket).
// A ticket's dishes on one printer, cut into slips: by kitchen (station),
// by menu category, or one slip (none). [{ title, items }], in order.
function splitFor(printer, items) {
  if (!items.length) return [];
  var how = printer.split_by || 'station';
  if (how === 'none') return [{ title: '', items: items }];
  var parts = [];
  items.forEach(function (it) {
    var key = how === 'category' ? String(it.category || '').trim().toLowerCase() || '-' : String(it.station_id || '');
    var title = how === 'category' ? String(it.category || '').trim() || 'Other' : it.station_name || 'Kitchen';
    var g = parts.find(function (x) { return x.key === key; });
    if (!g) parts.push(g = { key: key, title: title, items: [] });
    g.items.push(it);
  });
  return parts;
}
function kitchenDoc(printer, t, items, o) {
  var cols = colsOf(printer.paper_mm);
  var when = t.fired_at || t.created_at;
  var extra = t.course && o.courseNames ? [L('** ' + String(o.courseNames[t.course - 1] || 'Course ' + t.course).toUpperCase() + ' **', { align: 'center', bold: true })] : [];
  // Printed again (reprintKitchen): the same ticket, marked so nobody cooks it twice.
  var lines = (o.reprint ? [big('** REPRINT **', { align: 'center' }), L('NOT A NEW ORDER', { align: 'center', bold: true })] : [])
    .concat(topOf(t, cols, String(o.title || printer.name || 'Kitchen').toUpperCase(), when, extra)).concat(allergyLines(t, cols));
  if (peopleLine(t)) lines.push(L(peopleLine(t)));
  lines.push({ t: 'feed', n: 1 });
  items.forEach(function (it, i) {
    if (i) lines.push({ t: 'feed', n: 1 });
    dishLines(it, cols).forEach(function (x) { lines.push(x); });
    var clash = (it.allergens || []).filter(function (a) { return (t.allergens || []).indexOf(a) >= 0; });
    if (clash.length) lines.push(L('    !! has ' + clash.map(function (a) { return ALLERGEN_EN[a] || a; }).join(', '), { bold: true }));
  });
  if (t.note) { lines.push(R(1)); wrap('Note: ' + t.note, cols).forEach(function (x) { lines.push(L(x, { bold: true })); }); }
  lines.push(R(4), L('Sent ' + hhmm(when) + (o.byName ? ' by ' + o.byName : '')));
  return { cols: cols, pages: [lines] };
}
// The order summary for the cashier (Square's ticket stub): the whole round
// sent, each dish under the kitchen it went to.
function stubDoc(printer, t, groups, o) {
  var cols = colsOf(printer.paper_mm);
  var lines = topOf(t, cols, 'ORDER SENT', t.created_at).concat(allergyLines(t, cols));
  if (peopleLine(t)) lines.push(L(peopleLine(t)));
  groups.forEach(function (g) {
    lines.push({ t: 'feed', n: 1 }, L('> ' + String(g.where).toUpperCase(), { bold: true }));
    g.items.forEach(function (it) { dishLines(it, cols).forEach(function (x) { lines.push(x); }); });
  });
  lines.push(R(4), L('Sent ' + hhmm(t.created_at) + (o.byName ? ' by ' + o.byName : '')));
  return { cols: cols, pages: [lines] };
}
// A dish taken off after it went to the kitchen.
function voidDoc(printer, t, items, o) {
  var cols = colsOf(printer.paper_mm);
  var lines = [big('*** VOID ***', { align: 'center' })].concat(topOf(t, cols, String(printer.name || 'Kitchen').toUpperCase(), Date.now()));
  items.forEach(function (it) { dishLines(it, cols, '-').forEach(function (x) { lines.push(x); }); });
  lines.push(R(4), big('DO NOT MAKE', { align: 'center' }), L('Taken off ' + hhmm() + (o.byName ? ' by ' + o.byName : '')));
  return { cols: cols, pages: [lines] };
}
function testDoc(printer, companyName, stationNames) {
  var cols = colsOf(printer.paper_mm), rule = '-'.repeat(cols);
  var does = [];
  if (stationNames.length) does.push('Kitchen tickets: ' + stationNames.join(', '));
  if (printer.stubs) does.push('Order summary for the cashier');
  if (printer.receipts) does.push('Receipts and bills');
  if (printer.voids && stationNames.length) does.push('Void tickets');
  var lines = [L('TEST PRINT', { align: 'center', bold: true, scale: 2 }), L(String(printer.name || 'New printer').toUpperCase(), { align: 'center', bold: true }),
    L(String(companyName || '').slice(0, cols), { align: 'center' }), L(rule)];
  (does.length ? does : ['Nothing set up yet: choose what it prints in Till settings -> Printers.']).forEach(function (d) { wrap(d, cols - 2, '  ').forEach(function (x) { lines.push(L(x)); }); });
  // What it is and where: found by the print hub, its model and address;
  // a printer asking by itself, its MAC.
  var which = printer.via === 'hub' ? [printer.model || ({ epson: 'Epson', star: 'Star' })[printer.make] || 'Printer', printer.last_ip + (printer.port && printer.port !== 9100 ? ':' + printer.port : '')].filter(Boolean).join(' at ') : 'Printer ' + printer.mac;
  lines.push(L(rule));
  wrap(which, cols, '').forEach(function (x) { lines.push(L(x)); });
  if (printer.via === 'hub') lines.push(L('Through the Bamboo print hub'));
  lines.push(L('Printed ' + hhmm() + ' UTC'));
  return { cols: cols, pages: [lines] };
}

// A ticket from a till (its receipt, bill or report, as the till reads its
// own printer bytes): only lines, feeds and QR codes, within reason.
function cleanDoc(doc) {
  if (!doc || !Array.isArray(doc.pages)) fail('invalid', 'Nothing to print.');
  var count = 0;
  var pages = doc.pages.slice(0, 10).map(function (p) {
    return (Array.isArray(p) ? p : []).slice(0, 400).map(function (x) {
      count++;
      if (!x || typeof x !== 'object') return null;
      if (x.t === 'feed') return { t: 'feed', n: Math.max(0, Math.min(10, Math.round(Number(x.n) || 0))) };
      if (x.t === 'qr') return { t: 'qr', data: String(x.data || '').slice(0, 400), align: ['left', 'center', 'right'].indexOf(x.align) >= 0 ? x.align : 'center' };
      return { t: 'line', text: String(x.text == null ? '' : x.text).slice(0, 120), align: ['left', 'center', 'right'].indexOf(x.align) >= 0 ? x.align : 'left', bold: !!x.bold, scale: Math.max(1, Math.min(4, Math.round(Number(x.scale) || 1))) };
    }).filter(Boolean);
  }).filter(function (p) { return p.length; });
  if (!pages.length || count > 2000) fail('invalid', 'Nothing to print.');
  return { cols: Math.max(24, Math.min(48, Math.round(Number(doc.cols) || 42))), pages: pages };
}

// ── putting work on the printers ───────────────────────────────────────
// Told the moment a ticket is queued, so a print hub waiting on its call
// (restaurantPrintHub poll) sends it at once instead of at its next call.
var queued = new (require('events').EventEmitter)();
queued.setMaxListeners(0);
async function addJob(db, printer, kind, title, doc, o) {
  o = o || {};
  // Practice (db/mode.js): marked on the paper, top and bottom, and the cash
  // drawer is never opened for it.
  if (require('../db/mode').isPractice()) {
    var mark = [{ t: 'line', text: '*** PRACTICE ***', align: 'center', bold: true, scale: 2 }, { t: 'line', text: 'NOT A REAL ORDER', align: 'center', bold: true, scale: 1 }];
    // (A till that already printed its own mark is not marked twice.)
    doc = Object.assign({}, doc, { pages: (doc.pages || []).map(function (pg) {
      return pg.some(function (x) { return x && x.text && x.text.indexOf('*** PRACTICE ***') >= 0; }) ? pg : mark.concat(pg, mark);
    }) });
    o = Object.assign({}, o, { kick: false });
    title = 'PRACTICE: ' + String(title || '');
  }
  var n = kind === 'kitchen' || kind === 'void' ? printer.copies || 1 : 1;
  for (var i = 0; i < n; i++) {
    await db.query('INSERT INTO restaurant_print_jobs (company_id, printer_id, kind, title, doc, kick, ticket_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      [printer.company_id, printer.id, kind, String(title || '').slice(0, 120), JSON.stringify(doc), !!o.kick, o.ticketId || null, o.by || null]);
  }
  // (Inside a transaction it is seen once that ends: the hub looks again shortly after.)
  queued.emit('job', printer.company_id);
  return n;
}
async function printersOf(db, companyId) {
  return (await db.query("SELECT * FROM restaurant_printers WHERE company_id = $1 AND name <> '' ORDER BY name", [companyId])).rows;
}
async function nameOf(db, employeeId) {
  if (!employeeId) return '';
  var r = (await db.query("SELECT first_name || ' ' || last_name AS n FROM employees WHERE id = $1", [employeeId])).rows[0];
  return r ? r.n : '';
}

// The kitchen has these tickets now (sent, a course called, paid): each
// kitchen printer prints its own dishes of each, and the summary printers
// the whole round. Within the caller's transaction. Returns how many
// tickets were put on printers.
async function sendKitchen(db, companyId, ticketIds, o) {
  o = o || {};
  if (!ticketIds || !ticketIds.length) return 0;
  var printers = await printersOf(db, companyId);
  if (!printers.length) return 0;
  var tickets = (await db.query('SELECT * FROM restaurant_kitchen_tickets WHERE id = ANY($1::uuid[]) ORDER BY course, created_at', [ticketIds])).rows;
  var items = (await db.query(
    "SELECT i.*, s.name AS station_name FROM restaurant_kitchen_items i LEFT JOIN restaurant_kds_stations s ON s.id = i.station_id " +
    "WHERE i.ticket_id = ANY($1::uuid[]) AND " + (o.reprint ? "i.status <> 'cancelled'" : "i.status = 'cooking'") + " ORDER BY s.sort_order, s.name, i.seat NULLS FIRST, i.created_at", [ticketIds])).rows;
  if (!items.length) return 0;
  var settings = await access.settingsOf(companyId, db);
  var courseNames = settings.courses && settings.courses.on ? settings.courses.names || [] : null;
  var made = 0;
  for (var k = 0; k < tickets.length; k++) {
    var t = tickets[k];
    var mine = items.filter(function (it) { return it.ticket_id === t.id; });
    if (!mine.length) continue;
    var byName = o.byName !== undefined ? o.byName : await nameOf(db, t.sent_by);
    for (var p = 0; p < printers.length; p++) {
      var pr = printers[p];
      var here = mine.filter(function (it) { return (pr.station_ids || []).indexOf(it.station_id) >= 0; });
      // One slip a kitchen (station) or a menu category, as the printer is set
      // (split_by): each kitchen tears off only its own dishes.
      var parts = splitFor(pr, here);
      for (var q = 0; q < parts.length; q++) {
        made += await addJob(db, pr, 'kitchen', '#' + t.number + ' ' + whereOf(t) + (parts.length > 1 ? ' · ' + parts[q].title : ''),
          kitchenDoc(pr, t, parts[q].items, { courseNames: courseNames, byName: byName, reprint: !!o.reprint, title: parts.length > 1 ? parts[q].title : null }), { ticketId: t.id, by: t.sent_by });
      }
    }
  }
  // The summary: one per round, with every ticket of it.
  // (Not on a printer that has just printed this round's kitchen ticket: it has it all already.)
  var gotTicket = new Set(printers.filter(function (pr) { return items.some(function (it) { return (pr.station_ids || []).indexOf(it.station_id) >= 0; }); }).map(function (pr) { return pr.id; }));
  var stubs = o.reprint ? [] : printers.filter(function (pr) { return pr.stubs && !gotTicket.has(pr.id); });
  if (stubs.length) {
    var first = tickets[0];
    var groups = [];
    items.forEach(function (it) {
      var to = printers.filter(function (pr) { return (pr.station_ids || []).indexOf(it.station_id) >= 0; }).map(function (pr) { return pr.name; });
      var where = to.length ? to.join(' + ') : (it.station_name || 'Kitchen') + ' (screen)';
      var g = groups.find(function (x) { return x.where === where; });
      if (!g) groups.push(g = { where: where, items: [] });
      g.items.push(it);
    });
    var stubBy = o.byName !== undefined ? o.byName : await nameOf(db, first.sent_by);
    for (var s = 0; s < stubs.length; s++) made += await addJob(db, stubs[s], 'stub', 'Order #' + first.number + ' ' + whereOf(first), stubDoc(stubs[s], first, groups, { byName: stubBy }), { ticketId: first.id, by: first.sent_by });
  }
  return made;
}

// The kitchen tickets of an open order or a sale printed again on the
// kitchens' printers, exactly as they first came out but marked REPRINT
// (the till's Tickets and Transactions). Dishes taken off are left out, and
// a course still waiting is not printed. Returns how many were printed.
async function reprintKitchen(db, companyId, id, o) {
  var ids = (await db.query("SELECT id FROM restaurant_kitchen_tickets WHERE company_id = $1 AND (tab_id = $2 OR order_id = $2) AND status <> 'held'", [companyId, id])).rows
    .map(function (r) { return r.id; });
  return sendKitchen(db, companyId, ids, Object.assign({}, o || {}, { reprint: true }));
}

// Dishes taken off after the kitchen had them ([{ ticketId, stationId,
// name, qty, mods }]): a void ticket on their kitchen's printer.
async function sendVoids(db, companyId, voided, o) {
  o = o || {};
  if (!voided || !voided.length) return 0;
  var printers = (await printersOf(db, companyId)).filter(function (pr) { return pr.voids; });
  if (!printers.length) return 0;
  var ids = Array.from(new Set(voided.map(function (v) { return v.ticketId; })));
  var tickets = (await db.query('SELECT * FROM restaurant_kitchen_tickets WHERE id = ANY($1::uuid[])', [ids])).rows;
  var byName = o.byName !== undefined ? o.byName : await nameOf(db, o.by);
  var made = 0;
  for (var k = 0; k < tickets.length; k++) {
    var t = tickets[k];
    for (var p = 0; p < printers.length; p++) {
      var pr = printers[p];
      var here = voided.filter(function (v) { return v.ticketId === t.id && (pr.station_ids || []).indexOf(v.stationId) >= 0; });
      if (here.length) made += await addJob(db, pr, 'void', 'VOID #' + t.number + ' ' + whereOf(t), voidDoc(pr, t, here, { byName: byName }), { ticketId: t.id, by: o.by });
    }
  }
  return made;
}

// ── the printers' side (Star CloudPRNT) ────────────────────────────────
async function linkCompany(token) {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(String(token || ''))) fail('notfound', 'Not a printer link.');
  var r = (await pool.query('SELECT company_id FROM restaurant_print_links WHERE token = $1', [token])).rows[0];
  if (!r) fail('notfound', 'Not a printer link.');
  return r.company_id;
}
function macOf(v) {
  var m = String(v || '').trim().toLowerCase().replace(/-/g, ':');
  return /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(m) ? m : '';
}
function statusText(code) {
  try { return decodeURIComponent(String(code || '')).trim().slice(0, 80); } catch (e) { return String(code || '').slice(0, 80); }
}
// A ticket taken to print, unless it was taken already (and not so long
// ago that it is sent again): true if this one has it.
async function claim(db, jobId) {
  return (await db.query(
    "UPDATE restaurant_print_jobs SET status = 'printing', sent_at = now(), attempts = attempts + 1 WHERE id = $1 " +
    "AND (status = 'queued' OR (status = 'printing' AND sent_at < now() - make_interval(secs => $2))) RETURNING id", [jobId, RESEND_SECONDS])).rowCount > 0;
}
async function nextJob(db, printerId) {
  return (await db.query(
    "SELECT * FROM restaurant_print_jobs WHERE printer_id = $1 AND (status = 'queued' OR (status = 'printing' AND sent_at < now() - make_interval(secs => $2))) ORDER BY created_at LIMIT 1",
    [printerId, RESEND_SECONDS])).rows[0];
}
// POST {link}: the printer asks (every few seconds) whether there is work,
// saying how it is (statusCode: "200 OK", "410 Paper Empty"…).
async function poll(token, body, ip) {
  var companyId = await linkCompany(token);
  body = body || {};
  var mac = macOf(body.printerMAC);
  if (!mac) fail('invalid', 'The printer did not say its MAC address.');
  var code = statusText(body.statusCode);
  var pr = (await pool.query(
    "INSERT INTO restaurant_printers (company_id, mac, status_code, last_seen_at, last_ip, via, cloud_seen_at) VALUES ($1,$2,$3,now(),$4,'cloudprnt',now()) " +
    "ON CONFLICT (company_id, mac) DO UPDATE SET status_code = EXCLUDED.status_code, last_seen_at = now(), last_ip = EXCLUDED.last_ip, via = 'cloudprnt', cloud_seen_at = now() RETURNING *",
    [companyId, mac, code, String(ip || '').slice(0, 60)])).rows[0];
  var job = /^2/.test(code) || !code ? await nextJob(pool, pr.id) : null;
  return job ? { jobReady: true, mediaTypes: ['image/png'], jobToken: job.id } : { jobReady: false };
}
// GET {link}?mac=…&type=image/png&token=…: the printer takes its next
// ticket, as a picture. { body, headers } or null (nothing to print).
async function fetchJob(token, q) {
  var companyId = await linkCompany(token);
  q = q || {};
  var mac = macOf(q.mac);
  var pr = (await pool.query('SELECT * FROM restaurant_printers WHERE company_id = $1 AND mac = $2', [companyId, mac])).rows[0];
  if (!pr) return null;
  var job = q.token && /^[0-9a-f-]{36}$/i.test(q.token)
    ? (await pool.query("SELECT * FROM restaurant_print_jobs WHERE id = $1 AND printer_id = $2 AND status IN ('queued', 'printing')", [q.token, pr.id])).rows[0]
    : await nextJob(pool, pr.id);
  if (!job) return null;
  // Asked for by its token (the one the printer was told of): given it, again
  // if it asks again (a printer takes a ticket as many times as it needs to
  // read it; given nothing, it says "511 Media Decoding Error" and the ticket
  // does not print). Not by its token: the next one, handed out once.
  var mine = q.token && job.id === q.token && job.status === 'printing';
  if (mine) await pool.query('UPDATE restaurant_print_jobs SET sent_at = now() WHERE id = $1', [job.id]);
  else if (!(await claim(pool, job.id))) return null;
  var pages = await ticketImage.renderDoc(job.doc, { paperMm: pr.paper_mm, fill: job.kind === 'receipt' || job.kind === 'bill' });
  var headers = { 'Content-Type': 'image/png', 'X-Star-Cut': 'partial; feed=true', 'Cache-Control': 'no-store' };
  if (job.kick) headers['X-Star-CashDrawer'] = 'start';
  return { body: pages[0], headers: headers, jobId: job.id };
}
// DELETE {link}?mac=…&code=200%20OK&token=…: printed (or why not). Not
// printed: tried again (the paper put back, the printer prints it), up to
// a point; then it waits for someone at a till to print it again.
async function finishJob(token, q) {
  var companyId = await linkCompany(token);
  q = q || {};
  var mac = macOf(q.mac);
  var pr = (await pool.query('SELECT id FROM restaurant_printers WHERE company_id = $1 AND mac = $2', [companyId, mac])).rows[0];
  if (!pr) return { ok: true };
  var job = q.token && /^[0-9a-f-]{36}$/i.test(q.token)
    ? (await pool.query('SELECT * FROM restaurant_print_jobs WHERE id = $1 AND printer_id = $2', [q.token, pr.id])).rows[0]
    : (await pool.query("SELECT * FROM restaurant_print_jobs WHERE printer_id = $1 AND status = 'printing' ORDER BY sent_at LIMIT 1", [pr.id])).rows[0];
  if (!job || job.status !== 'printing') return { ok: true };
  var code = statusText(q.code || '200 OK');
  if (/^2/.test(code)) await pool.query("UPDATE restaurant_print_jobs SET status = 'printed', done_at = now(), error = '' WHERE id = $1", [job.id]);
  else {
    await pool.query("UPDATE restaurant_print_jobs SET status = CASE WHEN attempts >= $2 THEN 'failed' ELSE 'queued' END, error = $3, done_at = CASE WHEN attempts >= $2 THEN now() END WHERE id = $1",
      [job.id, MAX_ATTEMPTS, code]);
    await pool.query('UPDATE restaurant_printers SET status_code = $2 WHERE id = $1', [pr.id, code]);
  }
  return { ok: true };
}

// ── how the printers are, for the tills ────────────────────────────────
function problemOf(p) {
  var seen = p.last_seen_at ? (Date.now() - new Date(p.last_seen_at).getTime()) / 1000 : Infinity;
  if (seen > ONLINE_SECONDS) return 'offline';
  var code = String(p.status_code || '');
  if (!code || /^2/.test(code)) return /low/i.test(code) ? 'low' : null;
  if (/paper/i.test(code)) return 'paper';
  if (/cover/i.test(code)) return 'cover';
  return 'error';
}
function printerOut(p, stations, counts) {
  var c = counts.get(p.id) || { waiting: 0, failed: 0 };
  return {
    id: p.id, name: p.name, mac: p.mac, isNew: !p.name, paper: p.paper_mm, stationIds: p.station_ids || [], stations: (p.station_ids || []).map(function (id) { return stations.get(id); }).filter(Boolean),
    stubs: p.stubs, receipts: p.receipts, voids: p.voids, copies: p.copies, splitBy: p.split_by || 'station', lastSeenAt: p.last_seen_at, ip: p.last_ip, statusText: p.status_code || '',
    // How it is reached: asking by itself (CloudPRNT) or through the print
    // hub (restaurantPrintHub.service.js), and what it is.
    via: p.via || 'cloudprnt', make: p.make || '', model: p.model || '', port: p.port || null, hubId: p.hub_id || null,
    commandSet: p.command_set || '', language: p.via === 'hub' ? printerBytes.languageOf(p) : 'png',
    problem: problemOf(p), online: problemOf(p) !== 'offline', waiting: c.waiting, failed: c.failed
  };
}
async function listFor(companyId, includeNew) {
  var rows = (await pool.query('SELECT * FROM restaurant_printers WHERE company_id = $1 AND NOT ignored' + (includeNew ? '' : " AND name <> ''") + " ORDER BY name = '' DESC, name", [companyId])).rows;
  if (!rows.length) return [];
  var stations = new Map((await pool.query('SELECT id, name FROM restaurant_kds_stations WHERE company_id = $1', [companyId])).rows.map(function (s) { return [s.id, s.name]; }));
  var counts = new Map((await pool.query(
    "SELECT printer_id, count(*) FILTER (WHERE status IN ('queued', 'printing'))::int AS waiting, count(*) FILTER (WHERE status = 'failed' AND created_at > now() - interval '12 hours')::int AS failed " +
    'FROM restaurant_print_jobs WHERE company_id = $1 GROUP BY 1', [companyId])).rows.map(function (r) { return [r.printer_id, r]; }));
  return rows.map(function (p) { return printerOut(p, stations, counts); });
}
// For the till's look every few seconds (restaurantTableOrders inbox).
function summary(companyId) { return listFor(companyId, false); }

// Orders sent to the kitchen by someone else in the last few minutes (a
// waiter, the website, a kiosk, a table's QR code), for the cashier's alert.
async function sentByOthers(companyId, employeeId) {
  return (await pool.query(
    "SELECT t.number, min(t.created_at) AS at, max(t.label) AS label, max(t.table_name) AS table_name, max(t.fulfillment) AS fulfillment, max(t.guest_name) AS guest_name, " +
    "  (array_agg(t.tab_id) FILTER (WHERE t.tab_id IS NOT NULL))[1] AS tab_id, max(e.first_name || ' ' || e.last_name) AS by_name, sum(i.qty)::float AS dishes " +
    "FROM restaurant_kitchen_tickets t JOIN restaurant_kitchen_items i ON i.ticket_id = t.id AND i.status <> 'cancelled' LEFT JOIN employees e ON e.id = t.sent_by " +
    "WHERE t.company_id = $1 AND t.created_at > now() - interval '10 minutes' AND t.status <> 'held' AND t.offline_at IS NULL AND (t.sent_by IS NULL OR t.sent_by <> $2) " +
    'GROUP BY t.number, date_trunc(\'second\', t.created_at) ORDER BY min(t.created_at)', [companyId, employeeId || '00000000-0000-0000-0000-000000000000'])).rows
    .map(function (r) {
      return { key: r.number + ':' + new Date(r.at).getTime(), number: r.number, at: r.at, where: r.fulfillment && r.fulfillment !== 'dine_in' ? r.fulfillment : 'dine_in',
        name: r.table_name || r.label || r.guest_name || '', by: r.by_name || '', tabId: r.tab_id || null, dishes: Number(r.dishes) };
    });
}

// GET /api/pos/printers — the printers and what has not printed.
async function tillStatus(token) {
  var session = await access.need(token, 'till');
  var company = session.posCompanyId;
  var jobs = (await pool.query(
    "SELECT j.id, j.printer_id, j.kind, j.title, j.status, j.error, j.attempts, j.created_at, j.done_at, p.name AS printer_name FROM restaurant_print_jobs j JOIN restaurant_printers p ON p.id = j.printer_id " +
    "WHERE j.company_id = $1 AND j.created_at > now() - interval '12 hours' ORDER BY j.created_at DESC LIMIT 40", [company])).rows
    .map(function (j) { return { id: j.id, printerId: j.printer_id, printerName: j.printer_name, kind: j.kind, title: j.title, status: j.status, error: j.error, attempts: j.attempts, at: j.created_at, doneAt: j.done_at }; });
  return { printers: await listFor(company, false), jobs: jobs };
}
// POST /api/pos/printers/:id/print { kind: 'receipt'|'bill'|'report'|'test', doc, kick, title }
// — a till's receipt, bill or report on a network printer (each page its
// own ticket, cut off).
async function tillPrint(token, printerId, p) {
  var session = await access.need(token, 'till');
  p = p || {};
  var pr = (await pool.query("SELECT * FROM restaurant_printers WHERE id = $1 AND company_id = $2 AND name <> ''", [printerId, session.posCompanyId])).rows[0];
  if (!pr) fail('notfound', 'That printer is not set up here any more.');
  var kind = ['receipt', 'bill', 'report', 'test'].indexOf(p.kind) >= 0 ? p.kind : 'receipt';
  if (!pr.receipts && kind !== 'test') fail('invalid', pr.name + ' does not print receipts: turn it on in Till settings → Printers.');
  var doc = cleanDoc(p.doc);
  var made = 0;
  for (var i = 0; i < doc.pages.length; i++) {
    made += await addJob(pool, pr, kind, String(p.title || kind).slice(0, 120), { cols: doc.cols, pages: [doc.pages[i]] }, { kick: !!p.kick && i === 0, by: session.posEmployeeId });
  }
  return { jobs: made, printer: pr.name };
}
// POST /api/pos/print-jobs/:id/again — printed once more (a lost ticket, a
// printer back with paper).
async function printAgain(token, jobId) {
  var session = await access.need(token, 'till');
  var job = (await pool.query('SELECT * FROM restaurant_print_jobs WHERE id = $1 AND company_id = $2', [jobId, session.posCompanyId])).rows[0];
  if (!job) fail('notfound', 'That ticket is not here any more.');
  return withTransaction(async function (client) {
    // Still waiting or failed: that one goes again; printed: a copy.
    if (job.status === 'failed' || job.status === 'cancelled') await client.query("UPDATE restaurant_print_jobs SET status = 'queued', attempts = 0, error = '', done_at = NULL WHERE id = $1", [job.id]);
    else if (job.status === 'printed') {
      await client.query('INSERT INTO restaurant_print_jobs (company_id, printer_id, kind, title, doc, kick, ticket_id, created_by) VALUES ($1,$2,$3,$4,$5,false,$6,$7)',
        [job.company_id, job.printer_id, job.kind, job.title, JSON.stringify(job.doc), job.ticket_id, session.posEmployeeId]);
    }
    await activity.log(client, { companyId: session.posCompanyId, employeeId: session.posEmployeeId, app: 'till', action: 'till.reprint', summary: 'Printed again: ' + job.title + '.', refType: 'print_job', refId: job.id });
    return { ok: true };
  });
}
// POST /api/pos/print-jobs/:id/cancel — not printed after all.
async function cancelJob(token, jobId) {
  var session = await access.need(token, 'till');
  var r = await pool.query("UPDATE restaurant_print_jobs SET status = 'cancelled', done_at = now() WHERE id = $1 AND company_id = $2 AND status IN ('queued', 'printing', 'failed') RETURNING title", [jobId, session.posCompanyId]);
  if (!r.rows[0]) fail('conflict', 'That ticket has printed already.');
  return { ok: true };
}

// POST /api/pos/printers/:id/let-go — every ticket of that printer that did
// not print, let go at once (the printer fixed, the orders long served).
async function letGoFailed(token, printerId) {
  var session = await access.need(token, 'till');
  var r = await pool.query("UPDATE restaurant_print_jobs SET status = 'cancelled', done_at = now() WHERE printer_id = $1 AND company_id = $2 AND status = 'failed'", [printerId, session.posCompanyId]);
  return { ok: true, letGo: r.rowCount };
}

// ── setting them up (Till settings → Printers, a manager) ──────────────
async function linkOf(companyId) {
  var r = (await pool.query('SELECT token FROM restaurant_print_links WHERE company_id = $1', [companyId])).rows[0];
  if (r) return r.token;
  var token = crypto.randomBytes(18).toString('base64url');
  await pool.query('INSERT INTO restaurant_print_links (company_id, token) VALUES ($1, $2) ON CONFLICT (company_id) DO NOTHING', [companyId, token]);
  return (await pool.query('SELECT token FROM restaurant_print_links WHERE company_id = $1', [companyId])).rows[0].token;
}
// The kitchens, on the till, as Square's printer profiles: each kitchen (a
// kitchen station, restaurantKitchen.service.js) with its name, the menu
// categories it makes and the printers its tickets print on, set up from
// any till — an iPad, a phone — with no need for the app. A category taken
// from another kitchen moves here (a dish goes to one kitchen); one kitchen
// may also take everything else. { kitchenId?, name, categories,
// everythingElse, printerIds }. Returns what to say.
function normCat(c) { return String(c == null ? '' : c).trim().toLowerCase(); }
async function saveKitchen(company, manager, p) {
  var name = String(p.name || '').trim().slice(0, 40);
  if (!name) fail('invalid', 'Give the kitchen a name, such as Kitchen, Grill or Bar.');
  if (p.categories != null && !Array.isArray(p.categories)) fail('invalid', 'Categories must be a list.');
  var seen = new Set(), cats = [];
  (p.categories || []).forEach(function (c) {
    var v = String(c == null ? '' : c).trim().slice(0, 120);
    if (v && !seen.has(normCat(v))) { seen.add(normCat(v)); cats.push(v); }
  });
  if (cats.length > 200) fail('invalid', 'Too many categories for one kitchen.');
  return withTransaction(async function (client) {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('kds:' || $1))", [company]);
    var old = null;
    if (p.kitchenId) {
      old = (await client.query('SELECT * FROM restaurant_kds_stations WHERE id = $1 AND company_id = $2', [p.kitchenId, company])).rows[0];
      if (!old) fail('notfound', 'That kitchen is not set up any more.');
    }
    var none = '00000000-0000-0000-0000-000000000000';
    if ((await client.query('SELECT 1 FROM restaurant_kds_stations WHERE company_id = $1 AND lower(name) = lower($2) AND id <> $3', [company, name, old ? old.id : none])).rows[0]) {
      fail('conflict', 'Another kitchen is called ' + name + ' already.');
    }
    // Taken from the kitchens that made them.
    var moved = [];
    var others = (await client.query('SELECT id, name, categories FROM restaurant_kds_stations WHERE company_id = $1 AND active AND id <> $2', [company, old ? old.id : none])).rows;
    for (var i = 0; i < others.length; i++) {
      var o = others[i], keep = (o.categories || []).filter(function (x) { return !seen.has(normCat(x)); });
      if (keep.length === (o.categories || []).length) continue;
      (o.categories || []).filter(function (x) { return seen.has(normCat(x)); }).forEach(function (x) { moved.push(x + ' from ' + o.name); });
      await client.query('UPDATE restaurant_kds_stations SET categories = $2, updated_at = now() WHERE id = $1', [o.id, keep]);
    }
    var everythingElse = p.everythingElse === undefined ? !!(old && old.everything_else) : p.everythingElse === true;
    if (everythingElse) await client.query('UPDATE restaurant_kds_stations SET everything_else = false WHERE company_id = $1 AND id <> $2', [company, old ? old.id : none]);
    var k;
    if (old) {
      k = (await client.query('UPDATE restaurant_kds_stations SET name = $2, categories = $3, everything_else = $4, updated_at = now() WHERE id = $1 RETURNING *', [old.id, name, cats, everythingElse])).rows[0];
    } else {
      var order = (await client.query('SELECT coalesce(max(sort_order), 0) + 1 AS n FROM restaurant_kds_stations WHERE company_id = $1', [company])).rows[0].n;
      k = (await client.query('INSERT INTO restaurant_kds_stations (company_id, name, categories, everything_else, sort_order) VALUES ($1,$2,$3,$4,$5) RETURNING *', [company, name, cats, everythingElse, order])).rows[0];
    }
    // Its printers: the ones chosen print its tickets, the others not.
    var at = [];
    if (Array.isArray(p.printerIds)) {
      var want = (await client.query("SELECT id, name FROM restaurant_printers WHERE company_id = $1 AND NOT ignored AND name <> '' AND id = ANY($2::uuid[])",
        [company, p.printerIds.filter(function (x) { return typeof x === 'string' && /^[0-9a-f-]{36}$/i.test(x); })])).rows;
      var wantIds = want.map(function (r) { return r.id; });
      await client.query('UPDATE restaurant_printers SET station_ids = array_append(array_remove(station_ids, $2::uuid), $2::uuid), updated_at = now() WHERE company_id = $1 AND id = ANY($3::uuid[])', [company, k.id, wantIds]);
      await client.query('UPDATE restaurant_printers SET station_ids = array_remove(station_ids, $2::uuid), updated_at = now() WHERE company_id = $1 AND $2::uuid = ANY(station_ids) AND NOT (id = ANY($3::uuid[]))', [company, k.id, wantIds]);
      at = want.map(function (r) { return r.name; });
    }
    var summary = (old ? 'Changed the kitchen ' : 'Set up the kitchen ') + name + ': ' +
      [cats.length ? cats.join(', ') : 'no categories', everythingElse ? 'everything else' : '', Array.isArray(p.printerIds) ? (at.length ? 'prints at ' + at.join(', ') : 'no printer') : '']
        .filter(Boolean).join('; ') + (moved.length ? ' (moved: ' + moved.join(', ') + ')' : '') + '.';
    await activity.log(client, { companyId: company, employeeId: manager.id, app: 'settings', action: 'settings.kitchen', summary: summary.slice(0, 500), refType: 'station', refId: k.id });
    return { id: k.id, name: name, moved: moved.length };
  });
}
// Taken off: its dishes go to the kitchen taking everything else, or nowhere;
// its screens wait for another kitchen.
async function removeKitchen(company, manager, id) {
  return withTransaction(async function (client) {
    var k = (await client.query('DELETE FROM restaurant_kds_stations WHERE id = $1 AND company_id = $2 RETURNING id, name', [id, company])).rows[0];
    if (!k) fail('notfound', 'That kitchen is not set up any more.');
    await client.query('UPDATE restaurant_printers SET station_ids = array_remove(station_ids, $2::uuid), updated_at = now() WHERE company_id = $1 AND $2::uuid = ANY(station_ids)', [company, k.id]);
    await activity.log(client, { companyId: company, employeeId: manager.id, app: 'settings', action: 'settings.kitchen', summary: 'Took off the kitchen ' + k.name + '.', refType: 'station', refId: k.id });
    return k;
  });
}
// The kitchens and the menu's categories, with where each goes.
async function kitchensOf(company) {
  var all = (await pool.query('SELECT * FROM restaurant_kds_stations WHERE company_id = $1 ORDER BY sort_order, name', [company])).rows;
  var prs = (await pool.query("SELECT id, station_ids FROM restaurant_printers WHERE company_id = $1 AND NOT ignored AND name <> ''", [company])).rows;
  var screens = new Map((await pool.query("SELECT station_id, count(*)::int AS n FROM restaurant_kds_screens WHERE company_id = $1 AND status = 'active' AND station_id IS NOT NULL GROUP BY 1", [company])).rows
    .map(function (r) { return [r.station_id, r.n]; }));
  var cats = (await pool.query("SELECT coalesce(category, '') AS name, count(*)::int AS n FROM restaurant_menu_items WHERE company_id = $1 AND active GROUP BY 1 ORDER BY 1", [company])).rows;
  var active = all.filter(function (s) { return s.active; });
  var kitchen = require('./restaurantKitchen.service');
  return {
    kitchens: all.map(function (s) {
      return { id: s.id, name: s.name, categories: s.categories || [], everythingElse: s.everything_else, active: s.active, printTickets: !!s.print_tickets,
        screens: screens.get(s.id) || 0, printerIds: prs.filter(function (r) { return (r.station_ids || []).indexOf(s.id) >= 0; }).map(function (r) { return r.id; }) };
    }),
    categories: cats.map(function (c) { var s = kitchen._stationFor(active, c.name); return { name: c.name, items: c.n, kitchenId: s ? s.id : null }; })
  };
}

// POST /api/pos/settings/printers { managerPin, action: 'list'|'save'|'remove'|'test'|'kitchen'|'removeKitchen', … }
// origin: this server's own address, for the printer link.
async function manage(token, p, ip, origin) {
  p = p || {};
  var m = await access.settingsManager(token, p.managerPin, ip);
  var company = m.session.posCompanyId;
  var said = null;
  if (p.action === 'kitchen') said = await saveKitchen(company, m.manager, p);
  else if (p.action === 'removeKitchen') said = await removeKitchen(company, m.manager, p.kitchenId);
  var stations = (await pool.query('SELECT id, name FROM restaurant_kds_stations WHERE company_id = $1 AND active ORDER BY sort_order, name', [company])).rows;
  var mine = async function (id) {
    var pr = (await pool.query('SELECT * FROM restaurant_printers WHERE id = $1 AND company_id = $2', [id, company])).rows[0];
    if (!pr) fail('notfound', 'That printer is not here any more.');
    return pr;
  };
  var log = function (action, summary, id) {
    return activity.log(pool, { companyId: company, employeeId: m.manager.id, app: 'settings', action: action, summary: summary, refType: 'printer', refId: id });
  };
  if (p.action === 'save') {
    var pr = await mine(p.id);
    var name = String(p.name || '').trim().slice(0, 40);
    if (!name) fail('invalid', 'Give the printer a name, such as Kitchen, Grill, Bar or Counter.');
    var clash = (await pool.query('SELECT 1 FROM restaurant_printers WHERE company_id = $1 AND lower(name) = lower($2) AND id <> $3', [company, name, pr.id])).rows[0];
    if (clash) fail('conflict', 'Another printer is called ' + name + ' already.');
    var ids = Array.isArray(p.stationIds) ? p.stationIds.filter(function (id) { return stations.some(function (s) { return s.id === id; }); }) : pr.station_ids;
    // The printer language (a printer found by the hub): as its make says,
    // or Star raster / ESC/POS when a test print comes out wrong.
    var lang = p.commandSet === undefined ? pr.command_set : ['star', 'escpos'].indexOf(p.commandSet) >= 0 ? p.commandSet : '';
    var split = ['station', 'category', 'none'].indexOf(p.splitBy) >= 0 ? p.splitBy : (pr.split_by || 'station');
    await pool.query('UPDATE restaurant_printers SET name = $2, paper_mm = $3, station_ids = $4, stubs = $5, receipts = $6, voids = $7, copies = $8, command_set = $9, split_by = $10, updated_at = now() WHERE id = $1',
      [pr.id, name, Number(p.paper) === 58 ? 58 : 80, ids, !!p.stubs, !!p.receipts, p.voids !== false, Math.max(1, Math.min(3, Math.round(Number(p.copies) || 1))), lang, split]);
    await log('settings.printer', (pr.name ? 'Changed the printer ' : 'Set up a new printer as ') + name + ': ' +
      [ids.length ? 'kitchen tickets for ' + stations.filter(function (s) { return ids.indexOf(s.id) >= 0; }).map(function (s) { return s.name; }).join(', ') : '', p.stubs ? 'the order summary' : '', p.receipts ? 'receipts and bills' : '']
        .filter(Boolean).join('; ') + '.', pr.id);
  } else if (p.action === 'remove') {
    var gone = await mine(p.id);
    // One the print hub found would be found again: it is hidden instead
    // (an office printer on the network, say), until shown again.
    if (gone.via === 'hub') {
      await pool.query("UPDATE restaurant_printers SET ignored = true, name = '', station_ids = '{}', stubs = false, receipts = false, updated_at = now() WHERE id = $1", [gone.id]);
      await pool.query("UPDATE restaurant_print_jobs SET status = 'cancelled', done_at = now() WHERE printer_id = $1 AND status IN ('queued', 'printing')", [gone.id]);
    } else {
      await pool.query('DELETE FROM restaurant_printers WHERE id = $1', [gone.id]);
    }
    await log('settings.printer', 'Took off the printer ' + (gone.name || gone.model || gone.mac) + '.', gone.id);
  } else if (p.action === 'unhide') {
    var back = await pool.query('UPDATE restaurant_printers SET ignored = false WHERE company_id = $1 AND ignored RETURNING id', [company]);
    if (back.rows.length) await log('settings.printer', 'Showed again ' + back.rows.length + ' printer(s) taken off before.', null);
  } else if (p.action === 'test') {
    var tp = await mine(p.id);
    var co = (await pool.query('SELECT name FROM companies WHERE id = $1', [company])).rows[0];
    await addJob(pool, tp, 'test', 'Test print', testDoc(tp, co && co.name, stations.filter(function (s) { return (tp.station_ids || []).indexOf(s.id) >= 0; }).map(function (s) { return s.name; })), { by: m.manager.id });
  }
  var hubs = require('./restaurantPrintHub.service');
  var ks = await kitchensOf(company);
  return {
    link: String(origin || '').replace(/\/$/, '') + '/api/cloudprnt/' + await linkOf(company),
    printers: await listFor(company, true), stations: stations.map(function (s) { return { id: s.id, name: s.name }; }),
    // The kitchens with their categories and printers, and the menu's
    // categories with the kitchen each goes to (none: not sent).
    kitchens: ks.kitchens, categories: ks.categories, kitchenSaved: said ? { id: said.id, name: said.name, moved: said.moved || 0 } : null,
    // The print hubs looking for printers, and those taken off (hidden).
    hubs: await hubs.hubsOf(company), hubVersion: hubs.HUB_VERSION,
    hidden: (await pool.query('SELECT count(*)::int AS n FROM restaurant_printers WHERE company_id = $1 AND ignored', [company])).rows[0].n
  };
}

module.exports = {
  poll: poll, fetchJob: fetchJob, finishJob: finishJob, sendKitchen: sendKitchen, reprintKitchen: reprintKitchen, sendVoids: sendVoids, summary: summary, sentByOthers: sentByOthers,
  tillStatus: tillStatus, tillPrint: tillPrint, printAgain: printAgain, cancelJob: cancelJob, letGoFailed: letGoFailed, queued: queued, claim: claim, manage: manage, linkOf: linkOf, linkCompany: linkCompany,
  kitchenDoc: kitchenDoc, stubDoc: stubDoc, voidDoc: voidDoc, cleanDoc: cleanDoc
};
