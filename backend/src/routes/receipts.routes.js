var express = require('express');
var { requireAuth } = require('../middleware/auth');
var receiptsService = require('../services/receipts.service');

var router = express.Router();
router.use(requireAuth);

router.get('/', async function (req, res, next) {
  try { res.json(await receiptsService.list(req.ctx)); } catch (e) { next(e); }
});

// Refund receipts: money given back to a customer or tenant (credit notes with a refund).
router.get('/refunds', async function (req, res, next) {
  try { res.json(await receiptsService.refunds(req.ctx)); } catch (e) { next(e); }
});
router.get('/refunds/:id', async function (req, res, next) {
  try { res.json(await receiptsService.refundReceipt(req.ctx, req.params.id)); } catch (e) { next(e); }
});

module.exports = router;
