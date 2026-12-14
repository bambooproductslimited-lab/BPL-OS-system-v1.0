var express = require('express');
var { requireAuth } = require('../middleware/auth');
var poki = require('../services/poki.service');
var billing = require('../services/pokiBilling.service');
var estimates = require('../services/pokiEstimates.service');
var reminders = require('../services/pokiReminders.service');
var pokiInvoices = require('../services/pokiInvoices.service');
var rentSideMove = require('../services/rentSideMove.service');
var recurring = require('../services/pokiRecurring.service');
var invoiceCleanup = require('../services/invoiceCleanup.service');
var fileStore = require('../lib/fileStore');

// Poki (property rentals) — mounted at /api/poki. Every route is behind
// requireAuth; the poki.read / poki.manage gates live in the services so
// they apply however a handler is reached.

var router = express.Router();
router.use(requireAuth);

// ── overview & reports ──────────────────────────────────────────────────
router.get('/overview', async function (req, res, next) {
  try {
    await reminders.sweep();
    res.json(await poki.overview(req.ctx));
  } catch (e) { next(e); }
});
router.get('/rent-roll', async function (req, res, next) {
  try { res.json(await poki.rentRoll(req.ctx)); } catch (e) { next(e); }
});
router.get('/arrears', async function (req, res, next) {
  try { res.json(await billing.arrears(req.ctx)); } catch (e) { next(e); }
});

// ── properties ──────────────────────────────────────────────────────────
router.get('/properties', async function (req, res, next) {
  try { res.json(await poki.listProperties(req.ctx)); } catch (e) { next(e); }
});
router.post('/properties', async function (req, res, next) {
  try { res.status(201).json(await poki.createProperty(req.ctx, req.body)); } catch (e) { next(e); }
});
router.patch('/properties/:id', async function (req, res, next) {
  try { res.json(await poki.updateProperty(req.ctx, req.params.id, req.body)); } catch (e) { next(e); }
});
router.delete('/properties/:id', async function (req, res, next) {
  try { res.json(await poki.removeProperty(req.ctx, req.params.id)); } catch (e) { next(e); }
});

// ── units ───────────────────────────────────────────────────────────────
router.get('/units', async function (req, res, next) {
  try { res.json(await poki.listUnits(req.ctx, { propertyId: req.query.propertyId, status: req.query.status })); } catch (e) { next(e); }
});
// One unit's file: everything about it in one place (pokiUnitFile.service.js).
router.get('/units/:id/file', async function (req, res, next) {
  try { res.json(await require('../services/pokiUnitFile.service').unitFile(req.ctx, req.params.id)); } catch (e) { next(e); }
});
router.post('/units', async function (req, res, next) {
  try { res.status(201).json(await poki.createUnit(req.ctx, req.body)); } catch (e) { next(e); }
});
router.patch('/units/:id', async function (req, res, next) {
  try { res.json(await poki.updateUnit(req.ctx, req.params.id, req.body)); } catch (e) { next(e); }
});
router.delete('/units/:id', async function (req, res, next) {
  try { res.json(await poki.removeUnit(req.ctx, req.params.id)); } catch (e) { next(e); }
});

// ── tenants ─────────────────────────────────────────────────────────────
router.get('/tenants', async function (req, res, next) {
  try { res.json(await poki.listTenants(req.ctx)); } catch (e) { next(e); }
});
// A tenant's refunds (money given back), for their file; each with its receipt.
router.get('/tenants/:id/refunds', async function (req, res, next) {
  try { res.json(await pokiInvoices.tenantRefunds(req.ctx, req.params.id)); } catch (e) { next(e); }
});
router.post('/tenants', async function (req, res, next) {
  try { res.status(201).json(await poki.createTenant(req.ctx, req.body)); } catch (e) { next(e); }
});
router.patch('/tenants/:id', async function (req, res, next) {
  try { res.json(await poki.updateTenant(req.ctx, req.params.id, req.body)); } catch (e) { next(e); }
});
router.delete('/tenants/:id', async function (req, res, next) {
  try { res.json(await poki.removeTenant(req.ctx, req.params.id)); } catch (e) { next(e); }
});

// ── bookings ──────────────────────────────────────────────────────────────
router.get('/bookings', async function (req, res, next) {
  try {
    await poki.autoExpireBookings();
    await reminders.sweep();
    res.json(await poki.listBookings(req.ctx, { status: req.query.status, tenantId: req.query.tenantId, unitId: req.query.unitId }));
  } catch (e) { next(e); }
});
// Ahead of '/bookings/:id' deliberately: registered after it, this would
// never match — Express would take "quote" as the id.
// The currencies a booking's rent may be in (Company settings).
router.get('/currencies', async function (req, res, next) {
  try { res.json(await poki.currencies(req.ctx)); } catch (e) { next(e); }
});

router.post('/bookings/quote', async function (req, res, next) {
  try { res.json(await poki.quoteBooking(req.ctx, req.body)); } catch (e) { next(e); }
});

router.get('/bookings/:id', async function (req, res, next) {
  try { res.json(await poki.getBooking(req.ctx, req.params.id)); } catch (e) { next(e); }
});
router.post('/bookings', async function (req, res, next) {
  try { res.status(201).json(await poki.createBooking(req.ctx, req.body)); } catch (e) { next(e); }
});
router.patch('/bookings/:id', async function (req, res, next) {
  try { res.json(await poki.updateBooking(req.ctx, req.params.id, req.body)); } catch (e) { next(e); }
});
router.post('/bookings/:id/activate', async function (req, res, next) {
  try { res.json(await poki.activateBooking(req.ctx, req.params.id)); } catch (e) { next(e); }
});
router.post('/bookings/:id/end', async function (req, res, next) {
  try { res.json(await poki.endBooking(req.ctx, req.params.id, req.body)); } catch (e) { next(e); }
});
// A booking ended by mistake, put back (poki.service.js reopenBooking).
router.post('/bookings/:id/reopen', async function (req, res, next) {
  try { res.json(await poki.reopenBooking(req.ctx, req.params.id, req.body)); } catch (e) { next(e); }
});
// A tenant moving to another unit (poki.service.js moveBooking): what it
// would do, then doing it.
router.post('/bookings/:id/move/quote', async function (req, res, next) {
  try { res.json(await poki.quoteMove(req.ctx, req.params.id, req.body || {})); } catch (e) { next(e); }
});
router.post('/bookings/:id/move', async function (req, res, next) {
  try { res.status(201).json(await poki.moveBooking(req.ctx, req.params.id, req.body || {})); } catch (e) { next(e); }
});
router.post('/bookings/:id/renew', async function (req, res, next) {
  try { res.status(201).json(await poki.renewBooking(req.ctx, req.params.id, req.body)); } catch (e) { next(e); }
});
router.post('/bookings/:id/deposit', async function (req, res, next) {
  try { res.json(await poki.recordDeposit(req.ctx, req.params.id, req.body)); } catch (e) { next(e); }
});
router.post('/bookings/:id/deposit-refund', async function (req, res, next) {
  try { res.json(await poki.refundDeposit(req.ctx, req.params.id, req.body)); } catch (e) { next(e); }
});

// ── booking agreements ────────────────────────────────────────────────────
// The standard letting-offer terms, so the offer form can pre-fill them and
// put them back after they have been edited away.
router.get('/offer-terms', async function (req, res, next) {
  try { res.json(await estimates.standardTerms(req.ctx)); } catch (e) { next(e); }
});

router.get('/agreement-templates', async function (req, res, next) {
  try {
    await billing.ensureDefaultTemplate(req.ctx);
    res.json(await billing.listTemplates(req.ctx));
  } catch (e) { next(e); }
});
router.post('/agreement-templates', async function (req, res, next) {
  try { res.status(201).json(await billing.saveTemplate(req.ctx, null, req.body)); } catch (e) { next(e); }
});
router.patch('/agreement-templates/:id', async function (req, res, next) {
  try { res.json(await billing.saveTemplate(req.ctx, req.params.id, req.body)); } catch (e) { next(e); }
});
router.post('/bookings/:id/agreement', async function (req, res, next) {
  try { res.json(await billing.generateAgreement(req.ctx, req.params.id, req.body)); } catch (e) { next(e); }
});
router.put('/bookings/:id/agreement', async function (req, res, next) {
  try { res.json(await billing.saveAgreement(req.ctx, req.params.id, req.body.body)); } catch (e) { next(e); }
});

// Rent has no run of its own: a booking is paid up front and its invoice is
// raised with the booking, so there is nothing periodic to sweep. Utilities
// below still are periodic.

// ── utilities ───────────────────────────────────────────────────────────
router.get('/meters', async function (req, res, next) {
  try { res.json(await billing.listMeters(req.ctx, { unitId: req.query.unitId })); } catch (e) { next(e); }
});
router.post('/meters', async function (req, res, next) {
  try { res.status(201).json(await billing.createMeter(req.ctx, req.body)); } catch (e) { next(e); }
});
router.patch('/meters/:id', async function (req, res, next) {
  try { res.json(await billing.updateMeter(req.ctx, req.params.id, req.body)); } catch (e) { next(e); }
});
router.get('/readings', async function (req, res, next) {
  try {
    res.json(await billing.listReadings(req.ctx, { unbilledOnly: req.query.unbilled === 'true', meterId: req.query.meterId }));
  } catch (e) { next(e); }
});
router.post('/readings', async function (req, res, next) {
  try { res.status(201).json(await billing.recordReading(req.ctx, req.body)); } catch (e) { next(e); }
});
router.put('/readings/:id/photo', async function (req, res, next) {
  try { res.json(await billing.setReadingPhoto(req.ctx, req.params.id, req.body)); } catch (e) { next(e); }
});
router.get('/readings/:id/photo', async function (req, res, next) {
  try { var f = await billing.readingPhoto(req.ctx, req.params.id); await fileStore.send(res, f.key, f.name, true); } catch (e) { next(e); }
});
router.delete('/readings/:id', async function (req, res, next) {
  try { res.json(await billing.deleteReading(req.ctx, req.params.id)); } catch (e) { next(e); }
});
router.post('/readings/bill/preview', async function (req, res, next) {
  try { res.json(await billing.previewReadingsBill(req.ctx, req.body)); } catch (e) { next(e); }
});
router.post('/readings/bill', async function (req, res, next) {
  try { res.json(await billing.billReadings(req.ctx, req.body)); } catch (e) { next(e); }
});

router.get('/master-bills', async function (req, res, next) {
  try { res.json(await billing.listMasterBills(req.ctx)); } catch (e) { next(e); }
});
router.post('/master-bills', async function (req, res, next) {
  try { res.status(201).json(await billing.createMasterBill(req.ctx, req.body)); } catch (e) { next(e); }
});
router.get('/master-bills/:id/split', async function (req, res, next) {
  try { res.json(await billing.masterBillSplit(req.ctx, req.params.id)); } catch (e) { next(e); }
});
router.post('/master-bills/:id/bill', async function (req, res, next) {
  try { res.json(await billing.billMasterBill(req.ctx, req.params.id)); } catch (e) { next(e); }
});

// ── invoices (Poki's side of the shared invoices table) ────────────────
// Recurring charges (CAM, flat utility fees): set up, change, pause, end,
// and bill what is due (pokiRecurring.service.js).
router.get('/recurring-charges', async function (req, res, next) {
  try { res.json(await recurring.list(req.ctx)); } catch (e) { next(e); }
});
router.post('/recurring-charges', async function (req, res, next) {
  try { res.status(201).json(await recurring.create(req.ctx, req.body)); } catch (e) { next(e); }
});
router.post('/recurring-charges/run', async function (req, res, next) {
  try { res.json(await recurring.run(req.ctx, {})); } catch (e) { next(e); }
});
router.put('/recurring-charges/:id', async function (req, res, next) {
  try { res.json(await recurring.update(req.ctx, req.params.id, req.body)); } catch (e) { next(e); }
});
router.post('/recurring-charges/:id/status', async function (req, res, next) {
  try { res.json(await recurring.setStatus(req.ctx, req.params.id, req.body.status)); } catch (e) { next(e); }
});
router.post('/recurring-charges/:id/bill-now', async function (req, res, next) {
  try { res.json(await recurring.run(req.ctx, { chargeId: req.params.id })); } catch (e) { next(e); }
});
router.delete('/recurring-charges/:id', async function (req, res, next) {
  try { res.json(await recurring.remove(req.ctx, req.params.id)); } catch (e) { next(e); }
});

router.get('/invoices', async function (req, res, next) {
  try { res.json(await billing.listInvoices(req.ctx, { docKind: req.query.docKind, bookingId: req.query.bookingId, unitId: req.query.unitId })); } catch (e) { next(e); }
});
// A one-off charge outside rent/utilities/maintenance (service charge, late
// fee, damages).
router.post('/invoices', async function (req, res, next) {
  try { res.status(201).json(await pokiInvoices.create(req.ctx, req.body)); } catch (e) { next(e); }
});
router.get('/invoices/:id', async function (req, res, next) {
  try { res.json(await pokiInvoices.get(req.ctx, req.params.id)); } catch (e) { next(e); }
});
router.put('/invoices/:id', async function (req, res, next) {
  try { res.json(await pokiInvoices.update(req.ctx, req.params.id, req.body)); } catch (e) { next(e); }
});
// Old bills cleared in one go: paid, written off or voided, with a reason
// (invoiceCleanup.service.js applyPoki).
router.post('/invoices/cleanup', async function (req, res, next) {
  try { res.json(await invoiceCleanup.applyPoki(req.ctx, req.body)); } catch (e) { next(e); }
});
// Every payment on a booking's bills, reversed ones included.
router.get('/bookings/:id/payments', async function (req, res, next) {
  try { res.json(await pokiInvoices.bookingPayments(req.ctx, req.params.id)); } catch (e) { next(e); }
});
// A booking's bills and the refunds made on them (made as credit notes).
router.get('/bookings/:id/refunds', async function (req, res, next) {
  try { res.json(await pokiInvoices.bookingRefunds(req.ctx, req.params.id)); } catch (e) { next(e); }
});
// The refund receipt for the tenant, to print or share (a credit note on a Poki bill).
router.get('/credit-notes/:id/refund-receipt', async function (req, res, next) {
  try { res.json(await pokiInvoices.refundReceipt(req.ctx, req.params.id)); } catch (e) { next(e); }
});
// A payment recorded by mistake, reversed: the tenant owes it again ({ reason }).
router.post('/payments/:id/reverse', async function (req, res, next) {
  try { res.json(await pokiInvoices.reversePayment(req.ctx, req.params.id, req.body)); } catch (e) { next(e); }
});
router.post('/invoices/:id/payments', async function (req, res, next) {
  try { res.status(201).json(await pokiInvoices.recordPayment(req.ctx, req.params.id, req.body)); } catch (e) { next(e); }
});
// Rent-side invoices sitting in Bamboo Products' invoices, and moving the
// ticked ones to Poki (rentSideMove.service.js).
router.get('/rent-side-invoices', async function (req, res, next) {
  try { res.json(await rentSideMove.candidates(req.ctx)); } catch (e) { next(e); }
});
router.post('/rent-side-invoices/move', async function (req, res, next) {
  try { res.json(await rentSideMove.move(req.ctx, req.body)); } catch (e) { next(e); }
});
router.get('/invoices/:id/credit-notes', async function (req, res, next) {
  try { res.json(await pokiInvoices.listCreditNotes(req.ctx, req.params.id)); } catch (e) { next(e); }
});
router.post('/invoices/:id/credit-notes', async function (req, res, next) {
  try { res.status(201).json(await pokiInvoices.createCreditNote(req.ctx, req.params.id, req.body)); } catch (e) { next(e); }
});
// A bill raised by mistake, deleted (pokiInvoices.remove).
router.delete('/invoices/:id', async function (req, res, next) {
  try { res.json(await pokiInvoices.remove(req.ctx, req.params.id)); } catch (e) { next(e); }
});
// The service charge (CAM) of units nobody was booked into, billed to Poki itself.
router.get('/empty-units/cam', async function (req, res, next) {
  try { res.json(await require('../services/pokiRecurring.service').emptyUnits(req.ctx, req.query.month)); } catch (e) { next(e); }
});
router.post('/empty-units/cam', async function (req, res, next) {
  try { res.json(await require('../services/pokiRecurring.service').billEmptyUnits(req.ctx, req.body)); } catch (e) { next(e); }
});
router.post('/invoices/:id/void', async function (req, res, next) {
  try { res.json(await pokiInvoices.voidInvoice(req.ctx, req.params.id)); } catch (e) { next(e); }
});
router.post('/invoices/:id/share', async function (req, res, next) {
  try { res.status(201).json(await pokiInvoices.createShareLink(req.ctx, req.params.id, req.body.expiresInDays)); } catch (e) { next(e); }
});
router.post('/invoices/:id/share/whatsapp', async function (req, res, next) {
  try { res.json(await pokiInvoices.shareViaWhatsApp(req.ctx, req.params.id, req.body.url)); } catch (e) { next(e); }
});

// ── maintenance ─────────────────────────────────────────────────────────
router.get('/maintenance', async function (req, res, next) {
  try { res.json(await billing.listRequests(req.ctx, { status: req.query.status, unitId: req.query.unitId })); } catch (e) { next(e); }
});
router.post('/maintenance', async function (req, res, next) {
  try { res.status(201).json(await billing.createRequest(req.ctx, req.body)); } catch (e) { next(e); }
});
router.patch('/maintenance/:id', async function (req, res, next) {
  try { res.json(await billing.updateRequest(req.ctx, req.params.id, req.body)); } catch (e) { next(e); }
});
router.post('/maintenance/:id/charge', async function (req, res, next) {
  try { res.json(await billing.chargeRequestToTenant(req.ctx, req.params.id)); } catch (e) { next(e); }
});

// ── estimates (letting offers, on the shared estimates table) ──────────
router.get('/estimates', async function (req, res, next) {
  try { res.json(await estimates.list(req.ctx, { status: req.query.status, unitId: req.query.unitId })); } catch (e) { next(e); }
});
router.get('/estimates/:id', async function (req, res, next) {
  try { res.json(await estimates.get(req.ctx, req.params.id)); } catch (e) { next(e); }
});
// Costed offer for a unit, computed but not saved — the screen calls this
// when a unit is picked so the operator edits real figures, not a blank form.
router.post('/estimates/letting-draft', async function (req, res, next) {
  try { res.json(await estimates.lettingDraft(req.ctx, req.body)); } catch (e) { next(e); }
});
router.post('/estimates', async function (req, res, next) {
  try { res.status(201).json(await estimates.create(req.ctx, req.body)); } catch (e) { next(e); }
});
router.patch('/estimates/:id', async function (req, res, next) {
  try { res.json(await estimates.update(req.ctx, req.params.id, req.body)); } catch (e) { next(e); }
});
router.post('/estimates/:id/status', async function (req, res, next) {
  try { res.json(await estimates.setStatus(req.ctx, req.params.id, req.body.status)); } catch (e) { next(e); }
});
router.post('/estimates/:id/share', async function (req, res, next) {
  try { res.status(201).json(await estimates.createShareLink(req.ctx, req.params.id, req.body.expiresInDays)); } catch (e) { next(e); }
});
router.post('/estimates/:id/share/whatsapp', async function (req, res, next) {
  try { res.json(await estimates.shareViaWhatsApp(req.ctx, req.params.id, req.body.url)); } catch (e) { next(e); }
});
router.post('/estimates/:id/convert-to-booking', async function (req, res, next) {
  try { res.status(201).json(await estimates.convertToBooking(req.ctx, req.params.id, req.body)); } catch (e) { next(e); }
});
router.delete('/estimates/:id', async function (req, res, next) {
  try { res.json({ ok: await estimates.remove(req.ctx, req.params.id) }); } catch (e) { next(e); }
});

module.exports = router;
