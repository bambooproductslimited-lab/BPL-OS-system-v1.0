var waOrders = require('../services/restaurantWhatsAppOrders.service');

// The order on WhatsApp (restaurantWhatsAppOrders.service.js sendDue):
// every minute, what is due goes by WhatsApp Business when it is set up;
// what it cannot send waits on the till. Reminders whose food has left the
// kitchen are not sent.
var INTERVAL_MS = 60 * 1000;

async function runOnce() {
  try {
    var r = await waOrders.sendDue(null);
    if (r.sent || r.toTill) console.log('WhatsApp orders: ' + r.sent + ' sent, ' + r.toTill + ' left for the till, ' + r.skipped + ' reminders not needed.');
  } catch (e) {
    // Tried again on the next round; it must never take the server down.
    console.error('WhatsApp orders failed:', e.message);
  }
}

function start() {
  setTimeout(runOnce, 30 * 1000).unref();
  setInterval(runOnce, INTERVAL_MS).unref();
}

module.exports = { start: start, runOnce: runOnce };
