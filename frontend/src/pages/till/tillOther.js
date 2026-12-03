import { methodName } from './tillShared';

// Other ways of paying (backend migration 0234, restaurantTillMoney
// planPayments): always with a name, kept on the payment. The manager names
// some in the till settings (settings.otherMethods: Bank transfer…), each a
// button of its own on the pay screen ('other:Bank transfer'); 'other' is
// one the cashier types. Reports count each under its name ('other:…').

// A payment, or a sale, by how it was paid: an "Other" one by its name.
export function payName(p) { return p && p.method === 'other' && p.label ? p.label : methodName(p ? p.method : null); }
export function saleWay(o) { return o.paymentLabel || methodName(o.paymentMethod); }
// The pay screen's buttons for the named ones.
export function otherMethodsOf(settings) { return (settings && Array.isArray(settings.otherMethods) ? settings.otherMethods : []).map((n) => 'other:' + n); }
// What is sent for a payment: a named one with its name, Other with what was typed.
export function wireMethod(m, typed) {
  if (typeof m === 'string' && m.indexOf('other:') === 0) return { method: 'other', label: m.slice(6) };
  if (m === 'other') return { method: 'other', label: String(typed || '').trim() };
  return { method: m };
}
