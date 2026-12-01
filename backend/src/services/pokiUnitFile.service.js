var poki = require('./poki.service');
var billing = require('./pokiBilling.service');
var recurring = require('./pokiRecurring.service');
var { fail } = require('../utils/errors');

// One unit's file (GET /api/poki/units/:id/file; frontend PokiUnitPage.jsx):
// everything about a unit in one place, so the team works from the place —
// "what is going on at 7C?" — instead of going round the Properties,
// Tenants, Bookings, Rent & utilities and Maintenance screens. The unit and
// who is in it; its bookings, newest first; every bill raised for it (rent,
// service charge, utilities, repairs; to the tenant, or to Poki itself while
// it stood empty) and what is owed; the charges that repeat; its meters with
// their last readings; and its repairs. Read with poki.read, as each of
// those screens is.
var LAST_READINGS = 6;

async function unitFile(ctx, id) {
  poki.canRead(ctx);
  var unit = (await poki.listUnits(ctx, {})).find(function (u) { return u.id === id; });
  if (!unit) fail('notfound', 'Unit not found.');
  var bookings = await poki.listBookings(ctx, { unitId: id });
  var invoices = await billing.listInvoices(ctx, { unitId: id });
  var meters = await billing.listMeters(ctx, { unitId: id });
  for (var i = 0; i < meters.length; i++) {
    meters[i].readings = (await billing.listReadings(ctx, { meterId: meters[i].id })).slice(0, LAST_READINGS);
  }
  var repairs = await billing.listRequests(ctx, { unitId: id });
  var bookingIds = bookings.map(function (b) { return b.id; });
  var charges = (await recurring.list(ctx)).filter(function (c) { return bookingIds.indexOf(c.bookingId) >= 0; });

  // What the tenants owe on this unit, and how much of it is late; Poki's own
  // bills for the unit while it stood empty are a cost, not money owed.
  var today = new Date().toISOString().slice(0, 10);
  var owed = {}, overdue = {}, overdueCount = 0;
  invoices.forEach(function (inv) {
    if (inv.ownAccount || inv.status === 'void' || inv.status === 'paid' || !(inv.balanceDue > 0)) return;
    owed[inv.currency] = (owed[inv.currency] || 0) + inv.balanceDue;
    if (inv.dueDate && String(inv.dueDate).slice(0, 10) < today) {
      overdue[inv.currency] = (overdue[inv.currency] || 0) + inv.balanceDue;
      overdueCount++;
    }
  });
  return {
    unit: unit, bookings: bookings, invoices: invoices, meters: meters, repairs: repairs, charges: charges,
    money: { owed: owed, overdue: overdue, overdueCount: overdueCount },
    openRepairs: repairs.filter(function (r) { return r.status !== 'resolved' && r.status !== 'cancelled' && r.status !== 'closed'; }).length
  };
}

module.exports = { unitFile: unitFile };
