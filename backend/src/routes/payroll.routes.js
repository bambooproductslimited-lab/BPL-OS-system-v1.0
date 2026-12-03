var express = require('express');
var { requireAuth } = require('../middleware/auth');
var payrollService = require('../services/payroll.service');

var router = express.Router();
router.use(requireAuth);

router.get('/runs', async function (req, res, next) {
  try { res.json(await payrollService.list(req.ctx, { companyId: req.query.companyId })); } catch (e) { next(e); }
});

// Who pays PAYE: the staff, or (company policy) the company itself.
router.get('/paye-policy', async function (req, res, next) {
  try { res.json(await payrollService.payePolicy(req.ctx)); } catch (e) { next(e); }
});
router.put('/paye-policy/:companyId', async function (req, res, next) {
  try { res.json(await payrollService.setPayePolicy(req.ctx, req.params.companyId, req.body && req.body.paysStaffPaye)); } catch (e) { next(e); }
});
// The payroll sheet's rules: the monthly period's first day, the days in
// that earn transport, the communication allowance.
router.get('/settings', async function (req, res, next) {
  try { res.json(await payrollService.settings(req.ctx)); } catch (e) { next(e); }
});
router.put('/settings', async function (req, res, next) {
  try { res.json(await payrollService.setSettings(req.ctx, req.body)); } catch (e) { next(e); }
});
// Who could be on a new run, with their pay cycle and any run already
// paying them for those days.
router.get('/eligible', async function (req, res, next) {
  try { res.json(await payrollService.eligible(req.ctx, req.query)); } catch (e) { next(e); }
});
router.get('/payslips', async function (req, res, next) {
  try { res.json(await payrollService.payslipHistory(req.ctx, req.query.employeeId, req.query.from, req.query.to)); } catch (e) { next(e); }
});

// A share of a restaurant's sales as pay (salesShares.service.js): a
// person's shares, the restaurants and their menus to pick from, what a
// share would come to, and adding, changing or taking one away.
var salesShares = require('../services/salesShares.service');
router.get('/sales-shares/restaurants', async function (req, res, next) {
  try { res.json(await salesShares.restaurants(req.ctx, req.query.companyId || null)); } catch (e) { next(e); }
});
router.post('/sales-shares/preview', async function (req, res, next) {
  try { res.json(await salesShares.preview(req.ctx, req.body)); } catch (e) { next(e); }
});
router.get('/employees/:id/sales-shares', async function (req, res, next) {
  try { res.json(await salesShares.ofEmployee(req.ctx, req.params.id)); } catch (e) { next(e); }
});
router.post('/employees/:id/sales-shares', async function (req, res, next) {
  try { res.json(await salesShares.save(req.ctx, req.params.id, req.body)); } catch (e) { next(e); }
});
router.delete('/employees/:id/sales-shares/:shareId', async function (req, res, next) {
  try { res.json(await salesShares.remove(req.ctx, req.params.id, req.params.shareId)); } catch (e) { next(e); }
});

router.get('/runs/:id', async function (req, res, next) {
  try { res.json(await payrollService.get(req.ctx, req.params.id)); } catch (e) { next(e); }
});

router.post('/runs', async function (req, res, next) {
  try { res.status(201).json(await payrollService.create(req.ctx, req.body)); } catch (e) { next(e); }
});

router.put('/runs/:id/payslips/:employeeId', async function (req, res, next) {
  try { res.json(await payrollService.editSlip(req.ctx, req.params.id, req.params.employeeId, req.body.daysWorked, req.body)); } catch (e) { next(e); }
});

// A draft run counted again from Attendance: everyone, or some people.
router.post('/runs/:id/recount', async function (req, res, next) {
  try { res.json(await payrollService.recount(req.ctx, req.params.id, req.body && (req.body.employeeIds || req.body.employeeId))); } catch (e) { next(e); }
});

router.delete('/runs/:id', async function (req, res, next) {
  try { res.json(await payrollService.remove(req.ctx, req.params.id)); } catch (e) { next(e); }
});
router.post('/runs/:id/approve', async function (req, res, next) {
  try { res.json(await payrollService.approve(req.ctx, req.params.id)); } catch (e) { next(e); }
});

router.post('/runs/:id/paid', async function (req, res, next) {
  try { res.json(await payrollService.markPaid(req.ctx, req.params.id)); } catch (e) { next(e); }
});

module.exports = router;
