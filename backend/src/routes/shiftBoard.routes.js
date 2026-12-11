var express = require('express');
var { requireAuth } = require('../middleware/auth');
var board = require('../services/shiftBoard.service');

// The shift board, management's side (shiftBoard.service.js). The staff
// pick theirs on the staff page (/api/staff/shifts, staffPage.routes.js).
function h(fn) { return function (req, res, next) { Promise.resolve(fn(req)).then(function (out) { res.json(out); }).catch(next); }; }

var router = express.Router();
router.use(requireAuth);
router.get('/companies', h(function (req) { return board.companies(req.ctx); }));
router.get('/', h(function (req) { return board.board(req.ctx, req.query.company, req.query.week); }));
router.put('/settings', h(function (req) { return board.saveSettings(req.ctx, req.body); }));
router.post('/shifts', h(function (req) { return board.saveShift(req.ctx, null, req.body); }));
router.put('/shifts/:id', h(function (req) { return board.saveShift(req.ctx, req.params.id, req.body); }));
router.delete('/shifts/:id', h(function (req) { return board.removeShift(req.ctx, req.params.id); }));
router.post('/slots/:id/assign', h(function (req) { return board.assign(req.ctx, req.params.id, req.body && req.body.employeeId); }));
router.post('/copy-week', h(function (req) { return board.copyWeek(req.ctx, req.body); }));

module.exports = router;
