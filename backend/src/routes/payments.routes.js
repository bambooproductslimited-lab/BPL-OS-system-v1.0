var express = require('express');
var { requireAuth } = require('../middleware/auth');
var paymentsService = require('../services/payments.service');

var router = express.Router();
router.use(requireAuth);

router.get('/', async function (req, res, next) {
  try { res.json(await paymentsService.list(req.ctx)); } catch (e) { next(e); }
});
// A payment on the wrong day moves to the day the money came in: { date, reason }.
router.patch('/:id', async function (req, res, next) {
  try { res.json(await paymentsService.changeDate(req.ctx, req.params.id, req.body)); } catch (e) { next(e); }
});
// A payment recorded by mistake, reversed: kept on record, the invoice owes it again ({ reason }).
router.post('/:id/reverse', async function (req, res, next) {
  try { res.json(await paymentsService.reverse(req.ctx, req.params.id, req.body)); } catch (e) { next(e); }
});
router.delete('/:id', async function (req, res, next) {
  try { res.json(await paymentsService.remove(req.ctx, req.params.id)); } catch (e) { next(e); }
});

module.exports = router;
