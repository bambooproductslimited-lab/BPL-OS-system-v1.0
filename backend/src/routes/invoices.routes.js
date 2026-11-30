var express = require('express');
var { requireAuth } = require('../middleware/auth');
var invoicesService = require('../services/invoices.service');
var creditNotes = require('../services/creditNotes.service');
var invoiceCleanup = require('../services/invoiceCleanup.service');

var router = express.Router();
router.use(requireAuth);

// kernel.js: handlers['invoices.list'] -> GET /api/invoices
router.get('/', async function (req, res, next) {
  try { res.json(await invoicesService.list(req.ctx)); } catch (e) { next(e); }
});

// The bank account printed at the foot of every invoice.
router.get('/bank-details', async function (req, res, next) {
  try { res.json(await invoicesService.bankDetails(req.ctx)); } catch (e) { next(e); }
});

// kernel.js: handlers['invoices.createManual'] -> POST /api/invoices
router.post('/', async function (req, res, next) {
  try { res.status(201).json(await invoicesService.createManual(req.ctx, req.body)); } catch (e) { next(e); }
});

// kernel.js: handlers['invoices.createFromOrder'] -> POST /api/invoices/from-order
router.post('/from-order', async function (req, res, next) {
  try { res.status(201).json(await invoicesService.createFromOrder(req.ctx, req.body.salesOrderId)); } catch (e) { next(e); }
});

// kernel.js: handlers['invoices.createFromQuotation'] -> POST /api/invoices/from-quotation
router.post('/from-quotation', async function (req, res, next) {
  try { res.status(201).json(await invoicesService.createFromQuotation(req.ctx, req.body.quotationId, req.body.poReference)); } catch (e) { next(e); }
});

// Old invoices cleared in one go: paid, written off or voided, with a
// reason (invoiceCleanup.service.js).
router.post('/cleanup', async function (req, res, next) {
  try { res.json(await invoiceCleanup.apply(req.ctx, req.body)); } catch (e) { next(e); }
});

// kernel.js: handlers['invoices.update'] -> PATCH /api/invoices/:id
// Repeating invoices (invoiceSeries.service.js).
var invoiceSeries = require('../services/invoiceSeries.service');
router.get('/series', async function (req, res, next) {
  try { res.json(await invoiceSeries.list(req.ctx)); } catch (e) { next(e); }
});
router.patch('/series/:id', async function (req, res, next) {
  try { res.json(await invoiceSeries.update(req.ctx, req.params.id, req.body)); } catch (e) { next(e); }
});
router.post('/:id/repeat', async function (req, res, next) {
  try { res.status(201).json(await invoiceSeries.create(req.ctx, req.params.id, req.body)); } catch (e) { next(e); }
});

router.patch('/:id', async function (req, res, next) {
  try { res.json(await invoicesService.update(req.ctx, req.params.id, req.body)); } catch (e) { next(e); }
});

// kernel.js: handlers['invoices.delete'] -> DELETE /api/invoices/:id
router.delete('/:id', async function (req, res, next) {
  try { res.json(await invoicesService.remove(req.ctx, req.params.id)); } catch (e) { next(e); }
});

// kernel.js: handlers['invoices.void'] -> POST /api/invoices/:id/void
// Its customer link open again for 30 days, and a new due date if given.
router.post('/:id/revive', async function (req, res, next) {
  try { res.json(await invoicesService.revive(req.ctx, req.params.id, req.body)); } catch (e) { next(e); }
});
router.post('/:id/void', async function (req, res, next) {
  var body = req.body || {};
  try { res.json(await invoicesService.voidInvoice(req.ctx, req.params.id, body.reason, body.money)); } catch (e) { next(e); }
});

// kernel.js: handlers['invoices.markPaid'] -> POST /api/invoices/:id/mark-paid
router.post('/:id/mark-paid', async function (req, res, next) {
  try { res.json(await invoicesService.markPaid(req.ctx, req.params.id)); } catch (e) { next(e); }
});

// kernel.js: handlers['invoices.recordPayment'] -> POST /api/invoices/:id/payments
// Credit notes (creditNotes.service.js): take some of an invoice back, and
// refund what the customer then overpaid.
router.get('/:id/credit-notes', async function (req, res, next) {
  try { res.json(await creditNotes.list(req.ctx, req.params.id)); } catch (e) { next(e); }
});
router.post('/:id/credit-notes', async function (req, res, next) {
  try { res.status(201).json(await creditNotes.create(req.ctx, req.params.id, req.body)); } catch (e) { next(e); }
});

router.post('/:id/payments', async function (req, res, next) {
  try { res.status(201).json(await invoicesService.recordPayment(req.ctx, req.params.id, req.body)); } catch (e) { next(e); }
});

module.exports = router;
