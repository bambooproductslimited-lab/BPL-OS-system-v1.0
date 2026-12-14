var { pool } = require('../db/pool');
var { fail } = require('../utils/errors');

// A restaurant's texts come from the restaurant's own name, not the
// company's (Till settings > Guests > "Texts come from"): the sender ID kept
// in its till settings as smsSender, with mNotify's last word on it as
// smsSenderCheck. Until one is chosen, its texts come from the company's
// sender ID as before. mNotify sends only from a sender ID it has approved,
// so the screen can check it and ask for approval.

function sms() { return require('./sms.service'); }
function access() { return require('./restaurantTillAccess.service'); }

async function senderOf(companyId) {
  if (!companyId) return null;
  return (await access().settingsOf(companyId)).smsSender || null;
}

async function noteCheck(companyId, check) {
  await pool.query(
    "INSERT INTO restaurant_till_settings (company_id, settings) VALUES ($1, jsonb_build_object('smsSenderCheck', $2::jsonb)) " +
    "ON CONFLICT (company_id) DO UPDATE SET settings = jsonb_set(restaurant_till_settings.settings, '{smsSenderCheck}', $2::jsonb), updated_at = now()",
    [companyId, JSON.stringify(check)]);
  return check;
}

// Whether a text can go for this restaurant now.
async function ready(companyId) {
  if (await senderOf(companyId)) return sms().apiKeySet();
  return sms().configured();
}

// sms.service send(), from the restaurant's own name when it has one.
async function send(companyId, opts) {
  var sender = await senderOf(companyId);
  if (!sender) return sms().send(opts);
  return sms().send(Object.assign({}, opts, {
    sender: sender,
    onSenderCheck: async function (state, said) {
      if (!state) return;
      var now = (await access().settingsOf(companyId)).smsSenderCheck;
      if (now && now.name === sender && now.state === state) return;
      await noteCheck(companyId, { name: sender, state: state, said: said ? String(said).slice(0, 300) : null, at: new Date().toISOString() });
    }
  }));
}

// POST /api/pos/settings/sms-sender { managerPin, ask: true?, purpose }:
// where the restaurant's sender ID stands with mNotify, or asks mNotify to
// approve it. Returns the check kept.
async function senderCheck(token, p, ip) {
  p = p || {};
  var m = await access().settingsManager(token, p.managerPin, ip);
  var companyId = m.session.posCompanyId;
  var name = await senderOf(companyId);
  if (!name) fail('invalid', 'Save the restaurant\'s name for texts first.');
  var r = p.ask ? await sms().askApprovalOf(name, p.purpose) : await sms().senderStatusOf(name);
  return noteCheck(companyId, { name: name, state: r.state, said: r.said ? String(r.said).slice(0, 300) : null, at: new Date().toISOString() });
}

// Texts in plain letters: a bullet or a curly quote makes a text Unicode,
// which holds 70 letters instead of 160 (and costs more).
function plain(t) {
  return String(t || '').replace(/•/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...');
}

module.exports = { senderOf: senderOf, ready: ready, send: send, senderCheck: senderCheck, plain: plain };
