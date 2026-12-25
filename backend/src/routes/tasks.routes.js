var express = require('express');
var { fail } = require('../utils/errors');
var multer = require('multer');
var { requireAuth } = require('../middleware/auth');
var { allowlistFilter } = require('../lib/uploadFilters');
var tasksService = require('../services/tasks.service');
var woImport = require('../services/workOrderImport.service');
var woRoutines = require('../services/woRoutines.service');
var woAll = require('../services/workOrdersAll.service');
var fileStore = require('../lib/fileStore');

// Work orders (the tasks table, migration 0136).
var router = express.Router();
router.use(requireAuth);

var sheetUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: allowlistFilter(['xlsx'], 'Download the Google Sheet as Microsoft Excel (.xlsx) and upload that file.')
});

// What the WO form offers to pick from (our companies, customers).
router.get('/options', async function (req, res, next) {
  try { res.json(await tasksService.options(req.ctx)); } catch (e) { next(e); }
});

// Several WOs to another project manager: { ids, projectManagerId, sheetName? }.
router.post('/manager', async function (req, res, next) {
  try { res.json(await tasksService.setManager(req.ctx, req.body.ids, req.body.projectManagerId, req.body.sheetName)); } catch (e) { next(e); }
});

// Several WOs into a project at once, or out of their project: { ids, projectId }.
router.post('/project', async function (req, res, next) {
  try { res.json(await tasksService.setProject(req.ctx, req.body.ids, req.body.projectId || null)); } catch (e) { next(e); }
});

// Routines (woRoutines.service.js): work that comes round every so many
// days, each board its own (?board=bpl|marketing).
router.get('/routines', async function (req, res, next) {
  try { res.json(await woRoutines.list(req.ctx, req.query.board)); } catch (e) { next(e); }
});
router.post('/routines', async function (req, res, next) {
  try { res.status(201).json(await woRoutines.save(req.ctx, null, req.body)); } catch (e) { next(e); }
});
router.patch('/routines/:id', async function (req, res, next) {
  try { res.json(await woRoutines.save(req.ctx, req.params.id, req.body)); } catch (e) { next(e); }
});
router.delete('/routines/:id', async function (req, res, next) {
  try { res.json(await woRoutines.remove(req.ctx, req.params.id)); } catch (e) { next(e); }
});
router.post('/routines/:id/done', async function (req, res, next) {
  try { res.json(await woRoutines.done(req.ctx, req.params.id, req.body)); } catch (e) { next(e); }
});
router.post('/routines/:id/order', async function (req, res, next) {
  try { res.status(201).json(await woRoutines.order(req.ctx, req.params.id)); } catch (e) { next(e); }
});
router.post('/routines/:id/archive', async function (req, res, next) {
  try { res.json(await woRoutines.archive(req.ctx, req.params.id, !!req.body.archived)); } catch (e) { next(e); }
});

// The WO sheet: preview what a workbook holds, then import it.
router.post('/import/preview', sheetUpload.single('file'), async function (req, res, next) {
  try { res.json(await woImport.preview(req.ctx, req.file, req.body)); } catch (e) { next(e); }
});
router.post('/import', sheetUpload.single('file'), async function (req, res, next) {
  try { res.json(await woImport.run(req.ctx, req.file, req.body)); } catch (e) { next(e); }
});

// Every kind of work order in one list (Factory, Property, Marketing): ?kind=&scope=mine|all.
// Open WOs that look like a new one before it is saved (woDuplicates.js),
// for the New WO form of those who issue them (task.manage):
// ?board=bpl|marketing|property|garden|starbar&title=…&location=…
router.get('/similar', async function (req, res, next) {
  try {
    if (!req.ctx.can('task.manage')) fail('forbidden', 'Your role does not allow this action (task.manage).');
    res.json({ items: await require('../services/woDuplicates').find(String(req.query.board || ''), String(req.query.title || '').slice(0, 2000), { location: String(req.query.location || '') }) });
  } catch (e) { next(e); }
});

router.get('/all', async function (req, res, next) {
  try { res.json(await woAll.list(req.ctx, req.query)); } catch (e) { next(e); }
});

// kernel.js: handlers['tasks.list'] -> GET /api/tasks?scope=&status=&q=
router.get('/', async function (req, res, next) {
  try { res.json(await tasksService.list(req.ctx, req.query)); } catch (e) { next(e); }
});

// kernel.js: handlers['tasks.create'] -> POST /api/tasks
router.post('/', async function (req, res, next) {
  try { res.status(201).json(await tasksService.create(req.ctx, req.body)); } catch (e) { next(e); }
});

// kernel.js: handlers['tasks.get'] -> GET /api/tasks/:id
router.get('/:id', async function (req, res, next) {
  try { res.json(await tasksService.get(req.ctx, req.params.id)); } catch (e) { next(e); }
});

// kernel.js: handlers['tasks.update'] -> PATCH /api/tasks/:id
router.patch('/:id', async function (req, res, next) {
  try { res.json(await tasksService.update(req.ctx, req.params.id, req.body)); } catch (e) { next(e); }
});

// kernel.js: handlers['tasks.delete'] -> DELETE /api/tasks/:id
router.delete('/:id', async function (req, res, next) {
  try { res.json(await tasksService.remove(req.ctx, req.params.id)); } catch (e) { next(e); }
});

// A photo of a WO's finished work (taken when it was completed).
router.get('/:id/photos/:n', async function (req, res, next) {
  try { var f = await tasksService.photoOf(req.ctx, req.params.id, req.params.n); await fileStore.send(res, f.key, f.name, req.query.inline === '1'); } catch (e) { next(e); }
});

// kernel.js: handlers['tasks.setStatus'] -> POST /api/tasks/:id/status { status, photos? }
router.post('/:id/status', async function (req, res, next) {
  try { res.json(await tasksService.setStatus(req.ctx, req.params.id, req.body.status, req.body)); } catch (e) { next(e); }
});

// The completed date of a completed WO, changed with a reason (task.manage).
router.post('/:id/completed-on', async function (req, res, next) {
  try { res.json(await tasksService.setCompletedOn(req.ctx, req.params.id, req.body)); } catch (e) { next(e); }
});

// kernel.js: handlers['tasks.addComment'] -> POST /api/tasks/:id/comments
router.post('/:id/comments', async function (req, res, next) {
  try { res.status(201).json(await tasksService.addComment(req.ctx, req.params.id, req.body.body)); } catch (e) { next(e); }
});

module.exports = router;
