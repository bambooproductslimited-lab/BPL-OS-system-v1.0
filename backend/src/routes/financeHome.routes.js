var express = require('express');
var { requireAuth } = require('../middleware/auth');
var financeHome = require('../services/financeHome.service');

var router = express.Router();
router.use(requireAuth);

// What is waiting in Finance, for whoever may see each part (financeHome.service.js).
router.get('/', async function (req, res, next) {
  try { res.json(await financeHome.home(req.ctx)); } catch (e) { next(e); }
});

module.exports = router;
