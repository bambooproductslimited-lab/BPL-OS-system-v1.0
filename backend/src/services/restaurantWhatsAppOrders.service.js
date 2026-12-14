var { pool } = require('../db/pool');
var { fail } = require('../utils/errors');
var access = require('./restaurantTillAccess.service');
var activity = require('./restaurantActivity.service');
var phone = require('../utils/phone');

// The order on WhatsApp (migration 0241, Till settings > Guests): when an
// order goes to the kitchen and the customer has a phone number, they are
// sent what they ordered; `reminderMinutes` later, a reminder that it is
// still being prepared, unless every dish has left the kitchen by then.
//
// WhatsApp Business (whatsapp.service sendMessage) sends it by itself when
// it is set up and Meta takes it (a free-form message only reaches someone
// who wrote to the business in the last day; anyone else needs an approved
// template). Otherwise the message waits on the till, written, and the
// cashier sends it with one tap (a wa.me link that opens WhatsApp with it).
//
// With `sms` on (the default) it goes as a text message too, from the
// restaurant's own name (restaurantSms.service.js; migration 0242). A
// customer who got the text has it: the till is not asked to WhatsApp it
// as well. The till can also send a waiting one as a text.

var LINK_ONLY = 'WhatsApp Business is not set up: send it from the till.';
var fetchWa = null; // tests replace the WhatsApp sender
var fetchSms = null; // and the text sender
function setSenderForTests(f) { fetchWa = f; }
function setSmsForTests(f) { fetchSms = f; }
function rsms() { return require('./restaurantSms.service'); }

// One text: { ok, error }; kept on the message.
async function textIt(m) {
  var error = '';
  try {
    if (fetchSms) await fetchSms(m.phone, rsms().plain(m.body));
    else await rsms().send(m.company_id, { to: m.phone, message: rsms().plain(m.body), purpose: m.kind === 'order' ? 'order_sent' : 'order_reminder', refId: m.id });
  } catch (e) { error = String(e.message || e).slice(0, 300); }
  await pool.query('UPDATE restaurant_wa_messages SET sms_status = $2, sms_error = $3, sms_at = now() WHERE id = $1', [m.id, error ? 'failed' : 'sent', error]);
  return { ok: !error, error: error };
}
function aboutIt(m) { return (m.ticket_number ? 'order #' + m.ticket_number + ' ' : 'the order ') + 'to ' + (m.name || m.phone); }

function first(name) { return String(name || '').trim().split(/\s+/)[0] || 'there'; }
function fill(message, v) {
  return String(message)
    .replace(/\{name\}/g, first(v.name)).replace(/\{number\}/g, v.number ? '#' + v.number : '')
    .replace(/\{restaurant\}/g, v.restaurant || '').replace(/\{items\}/g, v.items || '').replace(/\{total\}/g, v.total || '')
    .replace(/[ \t]+\n/g, '\n').trim();
}
function moneyText(n) { return 'GHS ' + (Math.round(Number(n || 0) * 100) / 100).toFixed(2); }

// Called with the order just sent to the kitchen (inside its transaction):
// o { companyId, tabId, orderId, ticket (kitchen.fire's), phone, name, total }.
// Queues the order message now and the reminder later; nothing when the
// settings have it off, the customer has no usable number, or nothing new
// went to the kitchen. Returns { queued: n } or null.
async function queue(client, o) {
  if (!o.ticket || o.ticket.offline || !o.phone) return null;
  var settings = (await access.settingsOf(o.companyId)).whatsappOrders;
  if (!settings || !settings.on) return null;
  var digits = phone.internationalNumber(o.phone);
  if (!digits) return null;
  var company = (await client.query('SELECT name FROM companies WHERE id = $1', [o.companyId])).rows[0];
  var v = { name: o.name, number: o.ticket.number, restaurant: company ? company.name : '', items: (o.ticket.dishes || []).map(function (d) { return '• ' + d; }).join('\n'), total: moneyText(o.total) };
  var rows = [{ kind: 'order', body: fill(settings.message, v), dueIn: 0 }];
  // One reminder an order: not again for its later rounds.
  if (settings.reminderMinutes > 0) {
    var had = (await client.query(
      "SELECT 1 FROM restaurant_wa_messages WHERE company_id = $1 AND kind = 'reminder' AND ((tab_id IS NOT NULL AND tab_id = $2) OR (order_id IS NOT NULL AND order_id = $3)) LIMIT 1",
      [o.companyId, o.tabId || null, o.orderId || null])).rows[0];
    if (!had) rows.push({ kind: 'reminder', body: fill(settings.reminderMessage, v), dueIn: settings.reminderMinutes });
  }
  for (var i = 0; i < rows.length; i++) {
    await client.query(
      "INSERT INTO restaurant_wa_messages (company_id, tab_id, order_id, ticket_number, kind, name, phone, body, due_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8, now() + make_interval(mins => $9))",
      [o.companyId, o.tabId || null, o.orderId || null, String(o.ticket.number || ''), rows[i].kind, String(o.name || '').slice(0, 120), '+' + digits, rows[i].body, rows[i].dueIn]);
  }
  return { queued: rows.length };
}

// Whether the order's food is all out of the kitchen (ready or served):
// then a reminder that it is "still being prepared" would be wrong.
async function allOut(m) {
  var cooking = (await pool.query(
    "SELECT 1 FROM restaurant_kitchen_tickets WHERE company_id = $1 AND status IN ('cooking', 'held') AND " +
    '((tab_id IS NOT NULL AND tab_id = $2) OR (order_id IS NOT NULL AND order_id = $3)) LIMIT 1',
    [m.company_id, m.tab_id, m.order_id])).rows[0];
  return !cooking;
}

// Sends what is due (the order message at once, reminders when their time
// comes): by WhatsApp Business when it takes it; else it is left for the
// till. companyId: only that restaurant's (the till asking), else all.
async function sendDue(companyId) {
  var args = [];
  var where = "status = 'pending' AND attempted_at IS NULL AND due_at <= now()";
  if (companyId) { args.push(companyId); where += ' AND company_id = $1'; }
  var due = (await pool.query('SELECT * FROM restaurant_wa_messages WHERE ' + where + ' ORDER BY due_at LIMIT 50', args)).rows;
  var wa = require('./whatsapp.service');
  var configured = !!require('./whatsappAccess').get();
  var out = { sent: 0, skipped: 0, toTill: 0, texted: 0 };
  var textsOn = {};
  for (var i = 0; i < due.length; i++) {
    var m = due[i];
    if (textsOn[m.company_id] === undefined) {
      var wo = (await access.settingsOf(m.company_id)).whatsappOrders;
      textsOn[m.company_id] = !!(wo && wo.sms) && (!!fetchSms || await rsms().ready(m.company_id));
    }
    if (m.kind === 'reminder' && await allOut(m)) {
      await pool.query("UPDATE restaurant_wa_messages SET status = 'skipped', attempted_at = now(), error = 'The food was out of the kitchen by then.' WHERE id = $1", [m.id]);
      out.skipped++;
      continue;
    }
    // Claimed once, whoever gets there first (the job or a till).
    var claimed = (await pool.query('UPDATE restaurant_wa_messages SET attempted_at = now() WHERE id = $1 AND attempted_at IS NULL RETURNING id', [m.id])).rows[0];
    if (!claimed) continue;
    var texted = null;
    if (textsOn[m.company_id]) {
      texted = await textIt(m);
      if (texted.ok) {
        out.texted++;
        await activity.log(pool, { companyId: m.company_id, employeeId: null, app: 'till', action: 'till.whatsapp',
          summary: (m.kind === 'order' ? 'Texted ' : 'Texted a reminder about ') + aboutIt(m) + '.', refType: m.order_id ? 'order' : 'tab', refId: m.order_id || m.tab_id });
      }
    }
    var error = LINK_ONLY;
    if (configured || fetchWa) {
      try {
        await (fetchWa || wa.sendMessage)(m.phone.replace(/^\+/, ''), m.body);
        await pool.query("UPDATE restaurant_wa_messages SET status = 'sent', channel = 'api', sent_at = now() WHERE id = $1", [m.id]);
        await activity.log(pool, { companyId: m.company_id, employeeId: null, app: 'till', action: 'till.whatsapp',
          summary: (m.kind === 'order' ? 'Sent ' : 'Sent a reminder about ') + (m.ticket_number ? 'order #' + m.ticket_number + ' ' : 'the order ') + 'to ' + (m.name || m.phone) + ' on WhatsApp.', refType: m.order_id ? 'order' : 'tab', refId: m.order_id || m.tab_id });
        out.sent++;
        continue;
      } catch (e) { error = String(e.message || e).slice(0, 300); }
    }
    // The text went: done, nothing for the till.
    if (texted && texted.ok) {
      await pool.query("UPDATE restaurant_wa_messages SET status = 'sent', channel = 'sms', sent_at = now(), error = $2 WHERE id = $1", [m.id, error]);
      out.sent++;
      continue;
    }
    if (texted) error = 'The text did not go (' + texted.error + ')';
    await pool.query('UPDATE restaurant_wa_messages SET error = $2 WHERE id = $1', [m.id, error]);
    out.toTill++;
  }
  return out;
}

function waLink(m) { return 'https://wa.me/' + m.phone.replace(/\D/g, '') + '?text=' + encodeURIComponent(m.body); }

// GET /api/pos/whatsapp — the messages waiting for the till to send (what
// WhatsApp Business could not, or it is not set up), oldest first.
async function outbox(token) {
  var session = await access.need(token, 'till');
  try { await sendDue(session.posCompanyId); } catch (e) { /* listed as they are */ }
  var texts = !!fetchSms || await rsms().ready(session.posCompanyId);
  var rows = (await pool.query(
    "SELECT * FROM restaurant_wa_messages WHERE company_id = $1 AND status = 'pending' AND attempted_at IS NOT NULL AND due_at > now() - interval '12 hours' ORDER BY due_at",
    [session.posCompanyId])).rows;
  return rows.map(function (m) {
    return { id: m.id, kind: m.kind, name: m.name, phone: m.phone, number: m.ticket_number, dueAt: m.due_at, body: m.body, url: waLink(m), why: m.error || '', canText: texts };
  });
}

// POST /api/pos/whatsapp/:id { done: 'sent' | 'skipped' | 'sms' } — the
// cashier sent it from WhatsApp (or chose not to), or sends it as a text now.
async function settle(token, id, p) {
  var session = await access.need(token, 'till');
  if (p && p.done === 'sms') {
    var w = (await pool.query("SELECT * FROM restaurant_wa_messages WHERE id = $1 AND company_id = $2 AND status = 'pending'", [id, session.posCompanyId])).rows[0];
    if (!w) fail('notfound', 'That message was sent or put aside already.');
    var t = await textIt(w);
    if (!t.ok) fail('unavailable', 'The text did not go: ' + t.error);
    await pool.query("UPDATE restaurant_wa_messages SET status = 'sent', channel = 'sms', sent_at = now(), sent_by = $2 WHERE id = $1 AND status = 'pending'", [w.id, session.posEmployeeId || null]);
    await activity.log(pool, { companyId: w.company_id, employeeId: session.posEmployeeId || null, app: 'till', action: 'till.whatsapp',
      summary: (w.kind === 'order' ? 'Texted ' : 'Texted a reminder about ') + aboutIt(w) + '.', refType: w.order_id ? 'order' : 'tab', refId: w.order_id || w.tab_id });
    return { ok: true, channel: 'sms' };
  }
  var status = p && p.done === 'skipped' ? 'skipped' : 'sent';
  var m = (await pool.query(
    "UPDATE restaurant_wa_messages SET status = $3, channel = CASE WHEN $3 = 'sent' THEN 'link' ELSE channel END, sent_at = CASE WHEN $3 = 'sent' THEN now() ELSE sent_at END, sent_by = $4 " +
    "WHERE id = $1 AND company_id = $2 AND status = 'pending' RETURNING *", [id, session.posCompanyId, status, session.posEmployeeId || null])).rows[0];
  if (!m) fail('notfound', 'That message was sent or put aside already.');
  await activity.log(pool, { companyId: m.company_id, employeeId: session.posEmployeeId || null, app: 'till', action: 'till.whatsapp',
    summary: (status === 'sent' ? (m.kind === 'order' ? 'Sent ' : 'Sent a reminder about ') : (m.kind === 'order' ? 'Did not send ' : 'Did not send the reminder about ')) +
      (m.ticket_number ? 'order #' + m.ticket_number + ' ' : 'the order ') + (status === 'sent' ? 'to ' : 'for ') + (m.name || m.phone) + ' on WhatsApp.', refType: m.order_id ? 'order' : 'tab', refId: m.order_id || m.tab_id });
  return { ok: true };
}

module.exports = { queue: queue, sendDue: sendDue, outbox: outbox, settle: settle, setSenderForTests: setSenderForTests, setSmsForTests: setSmsForTests, fill: fill };
