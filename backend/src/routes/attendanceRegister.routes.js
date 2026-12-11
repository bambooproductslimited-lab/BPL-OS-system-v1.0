var express = require('express');
var multer = require('multer');
var { requireAuth } = require('../middleware/auth');
var { allowlistFilter } = require('../lib/uploadFilters');
var reg = require('../services/attendanceRegister.service');

// A supervisor's attendance register, held up against the kiosk
// (services/attendanceRegister.service.js, migration 0240).
var router = express.Router();
router.use(requireAuth);

var sheetUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: allowlistFilter(['xlsx'], 'Download the Google Sheet as Microsoft Excel (.xlsx) and upload that file.')
});

function run(fn) { return async function (req, res, next) { try { res.json(await fn(req)); } catch (e) { next(e); } }; }

router.get('/', run(function (req) { return reg.registers(req.ctx); }));
router.post('/', run(function (req) { return reg.save(req.ctx, null, req.body); }));
router.put('/:id', run(function (req) { return reg.save(req.ctx, req.params.id, req.body); }));
router.delete('/:id', run(function (req) { return reg.remove(req.ctx, req.params.id); }));
router.get('/:id/month', run(function (req) { return reg.month(req.ctx, req.params.id, req.query.month); }));
router.get('/:id/day', run(function (req) { return reg.day(req.ctx, req.params.id, req.query.date); }));
router.post('/:id/marks', run(function (req) { return reg.setMarks(req.ctx, req.params.id, req.body); }));
router.post('/:id/check', run(function (req) { return reg.check(req.ctx, req.params.id, req.body); }));
router.post('/:id/import/preview', sheetUpload.single('file'), run(function (req) { return reg.importPreview(req.ctx, req.params.id, req.file); }));
router.post('/:id/import', sheetUpload.single('file'), run(function (req) { return reg.importRun(req.ctx, req.params.id, req.file); }));

module.exports = router;
