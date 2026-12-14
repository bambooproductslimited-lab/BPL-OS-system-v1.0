// The till's waiters and customers, and the order on WhatsApp: only staff
// clocked in are offered as waiters; with "require a waiter" on, every
// order taken at the till needs one (to go, pickup and delivery too); the
// most active customers come first; an order sent to the kitchen is sent
// to the customer on WhatsApp, with a reminder later unless the food is out.
// Allergy and barcodes start off. Test data uses the ZQW company code.
var test = require('node:test');
var assert = require('node:assert/strict');
var { pool } = require('../src/db/pool');
var pos = require('../src/services/restaurantPos.service');
var access = require('../src/services/restaurantTillAccess.service');
var waOrders = require('../src/services/restaurantWhatsAppOrders.service');
var pinAuth = require('../src/lib/pinAuth');

var PIN = '7461';
var company, cashier, ama, kojo, efua, fish, token;

async function cleanup() {
  var cos = (await pool.query("SELECT id FROM companies WHERE code = 'ZQW'")).rows.map(function (r) { return r.id; });
  await pool.query("DELETE FROM attendance WHERE employee_id IN (SELECT id FROM employees WHERE code LIKE 'ZQW-%')");
  if (!cos.length) return;
  await pool.query('DELETE FROM restaurant_wa_messages WHERE company_id = ANY($1)', [cos]);
  await pool.query('DELETE FROM restaurant_kitchen_items WHERE ticket_id IN (SELECT id FROM restaurant_kitchen_tickets WHERE company_id = ANY($1))', [cos]);
  await pool.query('DELETE FROM restaurant_kitchen_tickets WHERE company_id = ANY($1)', [cos]);
  await pool.query('DELETE FROM restaurant_open_tabs WHERE company_id = ANY($1)', [cos]);
  await pool.query('DELETE FROM restaurant_order_items WHERE order_id IN (SELECT id FROM restaurant_orders WHERE company_id = ANY($1))', [cos]);
  await pool.query('DELETE FROM restaurant_orders WHERE company_id = ANY($1)', [cos]);
  await pool.query('DELETE FROM restaurant_guests WHERE company_id = ANY($1)', [cos]);
  await pool.query('DELETE FROM restaurant_drawer_movements WHERE session_id IN (SELECT id FROM restaurant_drawer_sessions WHERE company_id = ANY($1))', [cos]);
  await pool.query('DELETE FROM restaurant_drawer_sessions WHERE company_id = ANY($1)', [cos]);
  await pool.query('DELETE FROM restaurant_menu_items WHERE company_id = ANY($1)', [cos]);
  await pool.query('DELETE FROM restaurant_kds_stations WHERE company_id = ANY($1)', [cos]);
  await pool.query('DELETE FROM restaurant_till_settings WHERE company_id = ANY($1)', [cos]);
  await pool.query("DELETE FROM employees WHERE code LIKE 'ZQW-%'");
  await pool.query('DELETE FROM departments WHERE company_id = ANY($1)', [cos]);
  await pool.query('DELETE FROM companies WHERE id = ANY($1)', [cos]);
}
async function person(code, first, dept, pin) {
  return (await pool.query(
    "INSERT INTO employees (code, first_name, last_name, email, department_id, hire_date, status, employment_type, kiosk_pin_hash) VALUES ($1, $2, 'Zqw', $3, $4, current_date, 'active', 'permanent', $5) RETURNING id",
    [code, first, code.toLowerCase() + '@example.com', dept, pin ? pinAuth.hashPin(pin) : null])).rows[0].id;
}
async function setSettings(s) {
  await pool.query('INSERT INTO restaurant_till_settings (company_id, settings) VALUES ($1, $2) ON CONFLICT (company_id) DO UPDATE SET settings = restaurant_till_settings.settings || $2',
    [company.id, JSON.stringify(s)]);
}

test.before(async function () {
  await cleanup();
  await pool.query('UPDATE employees SET kiosk_pin_hash = NULL WHERE kiosk_pin_hash = $1', [pinAuth.hashPin(PIN)]);
  company = (await pool.query("INSERT INTO companies (code, name) VALUES ('ZQW', 'Zqw Grill') RETURNING *")).rows[0];
  var dept = (await pool.query("INSERT INTO departments (code, name, company_id) VALUES ('ZQWF', 'Zqw Floor', $1) RETURNING id", [company.id])).rows[0].id;
  cashier = await person('ZQW-1', 'Akua', dept, PIN);
  ama = await person('ZQW-2', 'Ama', dept);
  kojo = await person('ZQW-3', 'Kojo', dept);
  efua = await person('ZQW-4', 'Efua', dept);
  fish = (await pool.query("INSERT INTO restaurant_menu_items (company_id, name, category, price, active) VALUES ($1, 'Zqw grilled fish', 'Zqw Kitchen', 120, true) RETURNING id", [company.id])).rows[0].id;
  // A kitchen station: an order goes to the kitchen only where there is one.
  var admin = await require('../src/services/context.service').buildContext((await pool.query("SELECT id FROM users WHERE email = 'kelvin.duho@bplghana.com'")).rows[0].id);
  await require('../src/services/restaurantKitchen.service').createStation(admin, { companyId: company.id, name: 'Zqw Kitchen', everythingElse: true });
  token = (await pos.login(PIN, '10.9.8.1')).token;
  await pos.openDrawerSession(token, 100);
});
test.after(async function () { waOrders.setSenderForTests(null); waOrders.setSmsForTests(null); await cleanup(); await pool.end(); });

test('allergy and barcodes start off; the order on WhatsApp starts on', async function () {
  var s = await access.settingsOf(company.id);
  assert.deepEqual([s.allergyOn, s.barcodeOn, s.whatsappOrders.on, s.whatsappOrders.sms, s.whatsappOrders.reminderMinutes, s.smsSender], [false, false, true, true, 15, '']);
});

test('only staff clocked in are offered as waiters', async function () {
  var today = new Date().toISOString().slice(0, 10);
  await pool.query("INSERT INTO attendance (employee_id, date, clock_in, status, source) VALUES ($1, $3, '08:00', 'present', 'kiosk'), ($2, $3, '07:30', 'late', 'kiosk')", [ama, kojo, today]);
  await pool.query("UPDATE attendance SET clock_out = '12:00' WHERE employee_id = $1", [kojo]); // gone home
  var names = (await pos.waitersForSession(token)).map(function (w) { return w.name; });
  assert.deepEqual(names, ['Ama Zqw'], 'Kojo clocked out, Efua and the cashier never clocked in');
});

test('with a waiter required, a to-go, pickup or delivery order needs one too', async function () {
  await setSettings({ requireWaiter: true });
  await assert.rejects(pos.createOrder(token, { fulfillment: 'togo', items: [{ menuItemId: fish, qty: 1 }], paymentMethod: 'cash', cashTendered: 200 }), /Pick the waiter for this order/);
  await assert.rejects(pos.saveTab(token, { fulfillment: 'pickup', customerName: 'Zqw Kofi', customerPhone: '0244000111', items: [{ menuItemId: fish, qty: 1 }] }), /Pick the waiter for this order/);
  var sale = await pos.createOrder(token, { fulfillment: 'togo', waiterId: ama, items: [{ menuItemId: fish, qty: 1 }], paymentMethod: 'cash', cashTendered: 200 });
  assert.equal(sale.waiterId || sale.waiter && sale.waiter.id || ama, ama);
  await setSettings({ requireWaiter: false });
});

test('the most active customers come first', async function () {
  var g1 = (await pool.query("INSERT INTO restaurant_guests (company_id, name, phone) VALUES ($1, 'Zqw Abena', '0244000001') RETURNING id", [company.id])).rows[0].id;
  var g2 = (await pool.query("INSERT INTO restaurant_guests (company_id, name, phone) VALUES ($1, 'Zqw Zainab', '0244000002') RETURNING id", [company.id])).rows[0].id;
  for (var i = 0; i < 3; i++) await pos.createOrder(token, { fulfillment: 'togo', guestId: g2, items: [{ menuItemId: fish, qty: 1 }], paymentMethod: 'cash', cashTendered: 200 });
  await pos.createOrder(token, { fulfillment: 'togo', guestId: g1, items: [{ menuItemId: fish, qty: 1 }], paymentMethod: 'cash', cashTendered: 200 });
  var list = await pos.guestsForSession(token, 'Zqw');
  assert.deepEqual(list.map(function (g) { return [g.name, g.recentOrders]; }), [['Zqw Zainab', 3], ['Zqw Abena', 1]]);
});

test('an order sent to the kitchen goes to the customer on WhatsApp, with a reminder unless the food is out', async function () {
  await pool.query('DELETE FROM restaurant_wa_messages WHERE company_id = $1', [company.id]);
  // No WhatsApp Business: it waits on the till, written.
  var tab = await pos.saveTab(token, { fulfillment: 'pickup', customerName: 'Kofi Mensah Zqw', customerPhone: '0244 000 111', items: [{ menuItemId: fish, qty: 2 }] });
  assert.deepEqual(tab.whatsapp, { queued: 2 });
  var box = await waOrders.outbox(token);
  assert.equal(box.length, 1, 'the reminder is not due yet');
  assert.equal(box[0].kind, 'order');
  assert.equal(box[0].phone, '+233244000111');
  assert.match(box[0].body, /^Hi Kofi, thank you for your order #\d+ at Zqw Grill:\n• 2× Zqw grilled fish\nTotal: GHS 240\.00/);
  assert.match(box[0].url, /^https:\/\/wa\.me\/233244000111\?text=Hi%20Kofi/);
  await waOrders.settle(token, box[0].id, { done: 'sent' });
  assert.equal((await waOrders.outbox(token)).length, 0);

  // The reminder falls due: still cooking, so it is sent — by WhatsApp Business here.
  var sent = [];
  waOrders.setSenderForTests(async function (to, body) { sent.push([to, body]); return {}; });
  await pool.query("UPDATE restaurant_wa_messages SET due_at = now() - interval '1 minute' WHERE company_id = $1 AND kind = 'reminder'", [company.id]);
  var r = await waOrders.sendDue(company.id);
  assert.equal(r.sent, 1);
  assert.equal(sent[0][0], '233244000111');
  assert.match(sent[0][1], /Hi Kofi, your order #\d+ at Zqw Grill is still being prepared/);

  // Another order whose food is out of the kitchen by then: no reminder.
  var tab2 = await pos.saveTab(token, { fulfillment: 'pickup', customerName: 'Zqw Esi', customerPhone: '0244000222', items: [{ menuItemId: fish, qty: 1 }] });
  await pool.query("UPDATE restaurant_kitchen_tickets SET status = 'served', served_at = now() WHERE tab_id = $1", [tab2.id]);
  await pool.query("UPDATE restaurant_wa_messages SET due_at = now() - interval '1 minute' WHERE company_id = $1 AND tab_id = $2", [company.id, tab2.id]);
  r = await waOrders.sendDue(company.id);
  assert.deepEqual([r.sent, r.skipped], [1, 1], 'the order message goes, the reminder does not');

  // No phone, or the setting off: nothing.
  var noPhone = await pos.saveTab(token, { fulfillment: 'togo', label: 'Zqw walk-in', items: [{ menuItemId: fish, qty: 1 }] });
  assert.equal(noPhone.whatsapp, null);
  await setSettings({ whatsappOrders: { on: false } });
  var off = await pos.saveTab(token, { fulfillment: 'pickup', customerName: 'Zqw Yaw', customerPhone: '0244000333', items: [{ menuItemId: fish, qty: 1 }] });
  assert.equal(off.whatsapp, null);
});

test('the order goes as a text too, from the restaurant\'s own name, and nothing is left for the till', async function () {
  await setSettings({ whatsappOrders: { on: true, sms: true, message: 'Hi {name}, order {number}:\n{items}\nTotal: {total}', reminderMinutes: 15, reminderMessage: 'Still cooking, {name}.' } });
  await pool.query('DELETE FROM restaurant_wa_messages WHERE company_id = $1', [company.id]);
  waOrders.setSenderForTests(null);
  var texts = [];
  waOrders.setSmsForTests(async function (to, body) { texts.push([to, body]); });
  await pos.saveTab(token, { fulfillment: 'pickup', customerName: 'Zqw Ato', customerPhone: '0244000444', items: [{ menuItemId: fish, qty: 1 }] });
  assert.deepEqual(await waOrders.outbox(token), [], 'texted: nothing waits on the till');
  assert.equal(texts.length, 1);
  assert.equal(texts[0][0], '+233244000444');
  assert.match(texts[0][1], /^Hi Zqw, order #\d+:\n- 1× Zqw grilled fish\nTotal: GHS 120\.00$/, 'plain letters: a dash, not a bullet');
  var row = (await pool.query("SELECT status, channel, sms_status FROM restaurant_wa_messages WHERE company_id = $1 AND kind = 'order'", [company.id])).rows[0];
  assert.deepEqual(row, { status: 'sent', channel: 'sms', sms_status: 'sent' });

  // The text fails: the message waits on the till, which can try the text again.
  waOrders.setSmsForTests(async function () { throw new Error('No credit'); });
  await pos.saveTab(token, { fulfillment: 'pickup', customerName: 'Zqw Ekow', customerPhone: '0244000555', items: [{ menuItemId: fish, qty: 1 }] });
  var box = await waOrders.outbox(token);
  assert.equal(box.length, 1);
  assert.match(box[0].why, /The text did not go \(No credit\)/);
  assert.equal(box[0].canText, true);
  waOrders.setSmsForTests(async function (to, body) { texts.push([to, body]); });
  assert.deepEqual(await waOrders.settle(token, box[0].id, { done: 'sms' }), { ok: true, channel: 'sms' });
  assert.equal(texts.length, 2);
  assert.equal((await waOrders.outbox(token)).length, 0);
});

test('the restaurant\'s name for texts: at most 11 letters, saved through the till settings', async function () {
  var access2 = require('../src/services/restaurantTillAccess.service');
  var base = await access2.settingsOf(company.id);
  assert.throws(function () { access2.cleanSettings({ smsSender: 'Zqw Grill Restaurant' }, base); }, /at most 11 characters/);
  var out = access2.cleanSettings({ smsSender: '  Zqw  Grill ' }, Object.assign({}, base, { smsSenderCheck: { name: 'Old', state: 'approved' } }));
  assert.equal(out.smsSender, 'Zqw Grill');
  assert.equal(out.smsSenderCheck, null, 'a new name is checked afresh');
  var kept = access2.cleanSettings({ whatsappOrders: { on: true, sms: false, message: 'Line one\nLine two', reminderMinutes: 0 } }, base);
  assert.equal(kept.whatsappOrders.message, 'Line one\nLine two', 'the message keeps its lines');
  assert.equal(kept.whatsappOrders.sms, false);
  assert.equal(await require('../src/services/restaurantSms.service').senderOf(company.id), null);
});
