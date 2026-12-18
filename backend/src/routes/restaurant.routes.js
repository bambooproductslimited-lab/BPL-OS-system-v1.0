var express = require('express');
var multer = require('multer');
var { requireAuth } = require('../middleware/auth');
var { allowlistFilter } = require('../lib/uploadFilters');
var restaurantService = require('../services/restaurant.service');
var restaurantOverviewService = require('../services/restaurantOverview.service');
var restaurantPosService = require('../services/restaurantPos.service');
var restaurantSquareImportService = require('../services/restaurantSquareImport.service');
var restaurantReportService = require('../services/restaurantReport.service');
var restaurantKitchenService = require('../services/restaurantKitchen.service');

var MENU_PHOTO_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp'];
var photoUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: allowlistFilter(MENU_PHOTO_EXTENSIONS, 'That file type isn’t supported for menu photos.')
});

var router = express.Router();
router.use(requireAuth);

router.get('/companies', async function (req, res, next) {
  try { res.json(await restaurantOverviewService.companies(req.ctx)); } catch (e) { next(e); }
});
router.get('/overview', async function (req, res, next) {
  try { res.json(await restaurantOverviewService.overview(req.ctx, req.query.companyId)); } catch (e) { next(e); }
});

// The monthly report (restaurantReport.service.js) and its settings.
router.get('/report', async function (req, res, next) {
  try { res.json(await restaurantReportService.report(req.ctx, req.query.companyId, { month: req.query.month })); } catch (e) { next(e); }
});
router.put('/report/settings', async function (req, res, next) {
  try { res.json(await restaurantReportService.saveSettings(req.ctx, req.body.companyId, req.body)); } catch (e) { next(e); }
});

// Downloads in Square's layouts (restaurantSquareExport): the item library
// (.xlsx) and the item sales (.csv) — of one restaurant, or all of them.
router.get('/export/:kind', async function (req, res, next) {
  try {
    if (!req.ctx.can('restaurant.read')) return res.status(403).json({ error: { code: 'forbidden', message: 'Your role does not allow this action (restaurant.read).' } });
    if (req.query.companyId && !/^[0-9a-f-]{36}$/i.test(String(req.query.companyId))) return res.status(400).json({ error: { code: 'invalid', message: 'Pick a restaurant.' } });
    var exp = require('../services/restaurantSquareExport.service');
    var ids = req.query.companyId ? [String(req.query.companyId)]
      : (await require('../db/pool').pool.query('SELECT DISTINCT company_id FROM restaurant_menu_items')).rows.map(function (r) { return r.company_id; });
    if (req.params.kind === 'catalog') res.json(await exp.catalogFile(ids));
    else if (req.params.kind === 'items') res.json(await exp.itemSalesFile(ids, req.query));
    else res.status(404).json({ error: { code: 'notfound', message: 'Not found.' } });
  } catch (e) { next(e); }
});
// The owner's phone (/owner): every restaurant today against last week, and now.
router.get('/owner', async function (req, res, next) {
  try {
    // The restaurants: a company with a menu, or sales lately.
    var ids = (await restaurantOverviewService.companies(req.ctx)).filter(function (c) { return c.menuItems > 0 || c.orders30 > 0; }).map(function (c) { return c.id; });
    res.json(await require('../services/ownerView.service').view(req.ctx, ids));
  } catch (e) { next(e); }
});
router.get('/menu-items', async function (req, res, next) {
  try { res.json(await restaurantService.listMenuItems(req.ctx, req.query.companyId)); } catch (e) { next(e); }
});
router.post('/menu-items', async function (req, res, next) {
  try { res.status(201).json(await restaurantService.createMenuItem(req.ctx, req.body)); } catch (e) { next(e); }
});
router.put('/menu-items/:id', async function (req, res, next) {
  try { res.json(await restaurantService.updateMenuItem(req.ctx, req.params.id, req.body)); } catch (e) { next(e); }
});
router.post('/menu-items/:id/active', async function (req, res, next) {
  try { res.json(await restaurantService.setMenuItemActive(req.ctx, req.params.id, req.body.active)); } catch (e) { next(e); }
});
router.delete('/menu-items/:id', async function (req, res, next) {
  try { res.json(await restaurantService.removeMenuItem(req.ctx, req.params.id)); } catch (e) { next(e); }
});
router.post('/menu-items/:id/photo', photoUpload.single('file'), async function (req, res, next) {
  try { res.json(await restaurantService.setMenuItemPhoto(req.ctx, req.params.id, req.file)); } catch (e) { next(e); }
});
router.delete('/menu-items/:id/photo', async function (req, res, next) {
  try { res.json(await restaurantService.removeMenuItemPhoto(req.ctx, req.params.id)); } catch (e) { next(e); }
});
router.post('/menu-items/:id/variations', async function (req, res, next) {
  try { res.status(201).json(await restaurantService.createVariation(req.ctx, req.params.id, req.body)); } catch (e) { next(e); }
});
router.put('/menu-items/:id/variations/:variationId', async function (req, res, next) {
  try { res.json(await restaurantService.updateVariation(req.ctx, req.params.id, req.params.variationId, req.body)); } catch (e) { next(e); }
});
router.delete('/menu-items/:id/variations/:variationId', async function (req, res, next) {
  try { res.json(await restaurantService.removeVariation(req.ctx, req.params.id, req.params.variationId)); } catch (e) { next(e); }
});

router.get('/supplies', async function (req, res, next) {
  try { res.json(await restaurantService.listSupplies(req.ctx, req.query.companyId)); } catch (e) { next(e); }
});
router.post('/supplies', async function (req, res, next) {
  try { res.status(201).json(await restaurantService.createSupply(req.ctx, req.body)); } catch (e) { next(e); }
});
router.put('/supplies/:id', async function (req, res, next) {
  try { res.json(await restaurantService.updateSupply(req.ctx, req.params.id, req.body)); } catch (e) { next(e); }
});
router.post('/supplies/:id/stock', async function (req, res, next) {
  try { res.json(await restaurantService.moveStock(req.ctx, 'supply', req.params.id, req.body)); } catch (e) { next(e); }
});
router.get('/supplies/:id/history', async function (req, res, next) {
  try { res.json(await restaurantService.stockHistory(req.ctx, 'supply', req.params.id)); } catch (e) { next(e); }
});
router.delete('/supplies/:id', async function (req, res, next) {
  try { res.json(await restaurantService.removeSupply(req.ctx, req.params.id)); } catch (e) { next(e); }
});

router.get('/ingredients', async function (req, res, next) {
  try { res.json(await restaurantService.listIngredients(req.ctx, req.query.companyId)); } catch (e) { next(e); }
});
router.post('/ingredients', async function (req, res, next) {
  try { res.status(201).json(await restaurantService.createIngredient(req.ctx, req.body)); } catch (e) { next(e); }
});
router.put('/ingredients/:id', async function (req, res, next) {
  try { res.json(await restaurantService.updateIngredient(req.ctx, req.params.id, req.body)); } catch (e) { next(e); }
});
router.post('/ingredients/:id/stock', async function (req, res, next) {
  try { res.json(await restaurantService.moveStock(req.ctx, 'ingredient', req.params.id, req.body)); } catch (e) { next(e); }
});
router.get('/ingredients/:id/history', async function (req, res, next) {
  try { res.json(await restaurantService.stockHistory(req.ctx, 'ingredient', req.params.id)); } catch (e) { next(e); }
});
router.delete('/ingredients/:id', async function (req, res, next) {
  try { res.json(await restaurantService.removeIngredient(req.ctx, req.params.id)); } catch (e) { next(e); }
});

// The kitchen display: its stations and how the kitchen is doing today.
router.get('/kitchen', async function (req, res, next) {
  try { res.json(await restaurantKitchenService.kitchenOverview(req.ctx, req.query.companyId)); } catch (e) { next(e); }
});
router.post('/kitchen/stations', async function (req, res, next) {
  try { res.status(201).json(await restaurantKitchenService.createStation(req.ctx, req.body || {})); } catch (e) { next(e); }
});
router.put('/kitchen/stations/:id', async function (req, res, next) {
  try { res.json(await restaurantKitchenService.updateStation(req.ctx, req.params.id, req.body || {})); } catch (e) { next(e); }
});
router.delete('/kitchen/stations/:id', async function (req, res, next) {
  try { res.json(await restaurantKitchenService.removeStation(req.ctx, req.params.id)); } catch (e) { next(e); }
});

router.get('/tables', async function (req, res, next) {
  try { res.json(await restaurantService.listTables(req.ctx, req.query.companyId)); } catch (e) { next(e); }
});
router.post('/tables', async function (req, res, next) {
  try { res.status(201).json(await restaurantService.createTable(req.ctx, req.body)); } catch (e) { next(e); }
});
router.put('/tables/:id', async function (req, res, next) {
  try { res.json(await restaurantService.updateTable(req.ctx, req.params.id, req.body)); } catch (e) { next(e); }
});
router.post('/tables/:id/active', async function (req, res, next) {
  try { res.json(await restaurantService.setTableActive(req.ctx, req.params.id, req.body.active)); } catch (e) { next(e); }
});
router.delete('/tables/:id', async function (req, res, next) {
  try { res.json(await restaurantService.removeTable(req.ctx, req.params.id)); } catch (e) { next(e); }
});

router.get('/guests', async function (req, res, next) {
  try { res.json(await restaurantService.listGuests(req.ctx, req.query.companyId, req.query.q)); } catch (e) { next(e); }
});
router.post('/guests', async function (req, res, next) {
  try { res.status(201).json(await restaurantService.createGuest(req.ctx, req.body)); } catch (e) { next(e); }
});
router.put('/guests/:id', async function (req, res, next) {
  try { res.json(await restaurantService.updateGuest(req.ctx, req.params.id, req.body)); } catch (e) { next(e); }
});
router.delete('/guests/:id', async function (req, res, next) {
  try { res.json(await restaurantService.removeGuest(req.ctx, req.params.id)); } catch (e) { next(e); }
});

router.get('/orders', async function (req, res, next) {
  try {
    res.json(await restaurantPosService.listOrders(req.ctx, req.query.companyId, {
      limit: req.query.limit, offset: req.query.offset, from: req.query.from, to: req.query.to
    }));
  } catch (e) { next(e); }
});
// The till's own sales (not Square's): how many, and voiding them as tests.
router.get('/orders/till', async function (req, res, next) {
  try { res.json(await restaurantPosService.tillSales(req.ctx, req.query.companyId)); } catch (e) { next(e); }
});
router.post('/orders/till/void', async function (req, res, next) {
  try { res.json(await restaurantPosService.voidTillSales(req.ctx, req.body.companyId, req.body.last)); } catch (e) { next(e); }
});
router.get('/orders/:id', async function (req, res, next) {
  try { res.json(await restaurantPosService.getOrder(req.ctx, req.params.id)); } catch (e) { next(e); }
});
router.post('/orders/:id/void', async function (req, res, next) {
  try { res.json(await restaurantPosService.voidOrder(req.ctx, req.params.id)); } catch (e) { next(e); }
});

router.get('/drawer-sessions', async function (req, res, next) {
  try {
    res.json(await restaurantPosService.listDrawerSessions(req.ctx, req.query.companyId, {
      limit: req.query.limit, offset: req.query.offset, from: req.query.from, to: req.query.to
    }));
  } catch (e) { next(e); }
});
// Removes the restaurant's own till drawers, keeping Square's drawer reports.
router.delete('/drawer-sessions', async function (req, res, next) {
  try { res.json(await restaurantPosService.removeTillDrawers(req.ctx, req.query.companyId)); } catch (e) { next(e); }
});
// Practice on the till (restaurantPractice.service.js): how much, and clearing it.
router.get('/practice', async function (req, res, next) {
  try { res.json(await require('../services/restaurantPractice.service').summary(req.ctx, req.query.companyId)); } catch (e) { next(e); }
});
router.delete('/practice', async function (req, res, next) {
  try { res.json(await require('../services/restaurantPractice.service').clear(req.ctx, req.query.companyId)); } catch (e) { next(e); }
});
router.get('/drawer-sessions/:id', async function (req, res, next) {
  try { res.json(await restaurantPosService.getDrawerSession(req.ctx, req.params.id)); } catch (e) { next(e); }
});

// One-time historical import trigger, run per restaurant — see
// restaurantSquareImport.service.js. Safe to call more than once: every row
// it writes is upserted by external_id.
// Starts the Square import in the background and answers at once (202);
// GET shows the latest import's progress (restaurantSquareImport.service.js).
router.post('/square-import', async function (req, res, next) {
  try { res.status(202).json(await restaurantSquareImportService.startImport(req.ctx, req.body.companyId, { full: !!req.body.full })); } catch (e) { next(e); }
});
router.get('/square-import', async function (req, res, next) {
  try { res.json(await restaurantSquareImportService.jobStatus(req.ctx, req.query.companyId)); } catch (e) { next(e); }
});

module.exports = router;
