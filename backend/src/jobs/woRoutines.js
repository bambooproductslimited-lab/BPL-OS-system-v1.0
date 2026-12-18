var routines = require('../services/woRoutines.service');

// Routines of BPL's and Marketing's work orders (woRoutines.service.js): a
// minute after start, then every half hour, each routine whose next day is
// close becomes a work order for its team.
var EVERY_MS = 30 * 60 * 1000;

async function run() {
  try {
    var n = await routines.runDue();
    if (n) console.log('[wo] routines made ' + n + ' work order(s)');
  } catch (err) {
    console.error('[wo] routines failed:', err.message);
  }
}

function start() {
  setTimeout(run, 60 * 1000).unref();
  setInterval(run, EVERY_MS).unref();
}

module.exports = { start: start, run: run };
