// Practice mode for the restaurants (staff training on the real till).
//
// A request made in practice runs with practice "on" for every database
// call it makes (db/pool.js passes it to Postgres as app.practice), and the
// database itself keeps practice and real apart (migration 0249): the rows a
// practice till writes are marked practice and only practice requests see
// them, so every report, stock count, drawer and figure the OS shows stays
// real without any of them having to know about practice. Practice may not
// change the restaurant's own settings, menu or stock either.
//
// Kitchen screens and the kitchen printers run in "kitchen" mode: they see
// real and practice tickets alike, practice ones marked as such.
var { AsyncLocalStorage } = require('async_hooks');

var store = new AsyncLocalStorage();
var REAL = Object.freeze({ practice: false, kitchen: false });
var PRACTICE = Object.freeze({ practice: true, kitchen: false });
var KITCHEN = Object.freeze({ practice: false, kitchen: true });

function current() { return store.getStore() || REAL; }
function isPractice() { return current().practice; }
function isKitchen() { return current().kitchen; }
function run(mode, fn) { return store.run(mode || REAL, fn); }

// Nothing leaves the building in practice: no Mobile Money or card charge,
// no WhatsApp, SMS, e-mail or phone pop-up. Any call out of the server made
// while a practice request is running is refused.
var installed = false;
function local(url) {
  try {
    var h = new URL(String(url && url.url ? url.url : url)).hostname;
    return h === 'localhost' || h === '127.0.0.1' || h === '::1';
  } catch (e) { return false; }
}
function practiceRefusal() {
  var e = new Error('Nothing is sent or charged in practice.');
  e.status = 400; e.code = 'practice';
  return e;
}
function installOutboundGuard() {
  if (installed) return;
  installed = true;
  if (typeof globalThis.fetch === 'function') {
    var realFetch = globalThis.fetch;
    globalThis.fetch = function (url, opts) {
      if (isPractice() && !local(url)) return Promise.reject(practiceRefusal());
      return realFetch.call(this, url, opts);
    };
  }
  ['http', 'https'].forEach(function (name) {
    var mod = require(name);
    ['request', 'get'].forEach(function (fn) {
      var orig = mod[fn];
      mod[fn] = function (a) {
        if (isPractice()) {
          var host = a && typeof a === 'object' && !(a instanceof URL) ? (a.hostname || a.host || '') : '';
          if (!(host ? /^(localhost|127\.0\.0\.1|::1)(:\d+)?$/.test(host) : local(a))) throw practiceRefusal();
        }
        return orig.apply(this, arguments);
      };
    });
  });
}

module.exports = { REAL: REAL, PRACTICE: PRACTICE, KITCHEN: KITCHEN, current: current, isPractice: isPractice, isKitchen: isKitchen, run: run, installOutboundGuard: installOutboundGuard, practiceRefusal: practiceRefusal };
