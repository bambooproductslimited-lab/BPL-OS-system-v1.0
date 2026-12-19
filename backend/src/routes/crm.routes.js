var express = require('express');
var multer = require('multer');
var { requireAuth } = require('../middleware/auth');
var { allowlistFilter } = require('../lib/uploadFilters');
var crm = require('../services/crm.service');
var crmImport = require('../services/crmImport.service');
var crmExecutive = require('../services/crmExecutive.service');
var crmBoard = require('../services/crmBoard.service');
var crmWeekly = require('../services/crmWeekly.service');
var crmRoute = require('../services/crmRoute.service');
var productSheets = require('../services/crmProductSheets.service');
var groups = require('../services/crmLeadGroups.service');

// The CRM (services/crm.service.js) and its spreadsheet import
// (services/crmImport.service.js).
var router = express.Router();
router.use(requireAuth);

var sheetUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: allowlistFilter(['xlsx'], 'Download the Google Sheet as Microsoft Excel (.xlsx) and upload that file.')
});

// Contacts for a lead group: a spreadsheet, a phone's contacts, or a CSV.
var contactsUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: allowlistFilter(['xlsx', 'csv', 'vcf', 'txt'], 'Choose an Excel (.xlsx), CSV (.csv) or contacts (.vcf) file.')
});
function importOptions(req) {
  try { return req.body && req.body.options ? JSON.parse(req.body.options) : {}; } catch (e) { return {}; }
}

function h(fn) {
  return async function (req, res, next) { try { res.json(await fn(req)); } catch (e) { next(e); } };
}

router.get('/overview', h(function (req) { return crm.overview(req.ctx, req.query); }));
// The same page's figures for the CEO or a sales manager (crmExecutive.service.js).
router.get('/executive', h(function (req) { return crmExecutive.summary(req.ctx, req.query); }));
// A rep's board: leads, prospects and customers ranked by what needs them (crmBoard.service.js).
// The Saturday sales review: one week's new leads, what moved, who bought (counted, no amounts) and the team (crmWeekly.service.js).
router.get('/week', h(function (req) { return crmWeekly.week(req.ctx, req.query); }));
router.get('/board', h(function (req) { return crmBoard.board(req.ctx, req.query); }));
router.get('/board/day', h(function (req) { return crmBoard.myDay(req.ctx, req.query); }));
router.get('/settings', h(function (req) { return crm.getSettings(req.ctx); }));
router.put('/settings', h(function (req) { return crm.saveSettings(req.ctx, req.body); }));
router.get('/people', h(function (req) { return crm.people(req.ctx); }));
// Names from the spreadsheet that aren't linked to staff yet, and linking one.
router.get('/unmatched-names', h(function (req) { return crm.unmatchedNames(req.ctx); }));
router.post('/unmatched-names', h(function (req) { return crm.assignName(req.ctx, req.body); }));

router.get('/leads', h(function (req) { return crm.listLeads(req.ctx, req.query); }));
router.post('/leads', async function (req, res, next) { try { res.status(201).json(await crm.createLead(req.ctx, req.body)); } catch (e) { next(e); } });
router.get('/leads/:id', h(function (req) { return crm.getLead(req.ctx, req.params.id); }));
// What a customer wants, read from their chats (crmInterests.service.js).
router.get('/interests/:customerId', h(function (req) { return require('../services/crmInterests.service').getFor(req.ctx, req.params.customerId); }));
router.post('/interests/:customerId/read', h(function (req) { return require('../services/crmInterests.service').readNow(req.ctx, req.params.customerId); }));
router.put('/interests/:customerId/typed', h(function (req) { return require('../services/crmInterests.service').saveTyped(req.ctx, req.params.customerId, req.body); }));
router.put('/leads/:id', h(function (req) { return crm.updateLead(req.ctx, req.params.id, req.body); }));
router.post('/leads/:id/stage', h(function (req) { return crm.setStage(req.ctx, req.params.id, req.body); }));
router.put('/leads/:id/priority', h(function (req) { return crm.setPriority(req.ctx, req.params.id, req.body); }));
// Not a lead at all ({on, reason, note}); not to be followed up ({on, reason, note}).
router.put('/leads/:id/not-lead', h(function (req) { return crm.setNotLead(req.ctx, req.params.id, req.body || {}); }));
router.put('/leads/:id/no-follow-up', h(function (req) { return crm.setLeadNoFollowUp(req.ctx, req.params.id, req.body || {}); }));
router.post('/leads/:id/notes', h(function (req) { return crm.addNote(req.ctx, req.params.id, req.body); }));
router.post('/leads/:id/customer', h(function (req) { return crm.toCustomer(req.ctx, req.params.id); }));
router.post('/leads/:id/deals', h(function (req) { return crm.linkInvoice(req.ctx, req.params.id, req.body); }));
router.delete('/leads/:id', h(function (req) { return crm.removeLead(req.ctx, req.params.id); }));

// Groups of leads: a fair or an event's contacts, a list, a campaign (crmLeadGroups.service.js).
router.get('/groups', h(function (req) { return groups.list(req.ctx); }));
router.post('/groups', async function (req, res, next) { try { res.status(201).json(await groups.save(req.ctx, null, req.body)); } catch (e) { next(e); } });
router.put('/groups/:id', h(function (req) { return groups.save(req.ctx, req.params.id, req.body); }));
router.delete('/groups/:id', h(function (req) { return groups.remove(req.ctx, req.params.id); }));
router.post('/groups/:id/leads', h(function (req) { return groups.addLeads(req.ctx, req.params.id, req.body); }));
router.post('/groups/:id/leads/remove', h(function (req) { return groups.removeLeads(req.ctx, req.params.id, req.body); }));
router.post('/groups/:id/import/preview', contactsUpload.single('file'), h(function (req) { return groups.importPreview(req.ctx, req.params.id, req.file, req.body && req.body.text); }));
router.post('/groups/:id/import', contactsUpload.single('file'), h(function (req) { return groups.importRun(req.ctx, req.params.id, req.file, req.body && req.body.text, importOptions(req)); }));

router.get('/invoices-to-link', h(function (req) { return crm.invoicesToLink(req.ctx, req.query); }));
router.get('/deals', h(function (req) { return crm.listDeals(req.ctx, req.query); }));
router.put('/deals/:id', h(function (req) { return crm.updateDeal(req.ctx, req.params.id, req.body); }));
router.post('/deals/:id/status', h(function (req) { return crm.setDealStatus(req.ctx, req.params.id, req.body.status); }));
router.delete('/deals/:id', h(function (req) { return crm.unlinkDeal(req.ctx, req.params.id); }));

router.get('/referrals', h(function (req) { return crm.listReferrals(req.ctx); }));
router.post('/referrals', h(function (req) { return crm.saveReferral(req.ctx, null, req.body); }));
router.put('/referrals/:id', h(function (req) { return crm.saveReferral(req.ctx, req.params.id, req.body); }));
router.post('/referrals/:id/status', h(function (req) { return crm.setReferralStatus(req.ctx, req.params.id, req.body.status); }));
router.delete('/referrals/:id', h(function (req) { return crm.removeReferral(req.ctx, req.params.id); }));


router.get('/visits', h(function (req) { return crm.listVisits(req.ctx, req.query); }));
router.get('/visits/day', h(function (req) { return crmRoute.day(req.ctx, req.query); }));
router.post('/visits/:id/place', h(function (req) { return crmRoute.place(req.ctx, req.params.id, req.body); }));
router.get('/product-sheets', h(function (req) { return productSheets.list(req.ctx, req.query); }));
router.post('/product-sheets', h(function (req) { return productSheets.create(req.ctx, req.body); }));
router.post('/visits', h(function (req) { return crm.saveVisit(req.ctx, null, req.body); }));
router.put('/visits/:id', h(function (req) { return crm.saveVisit(req.ctx, req.params.id, req.body); }));
router.delete('/visits/:id', h(function (req) { return crm.removeVisit(req.ctx, req.params.id); }));

// The import: preview what a workbook holds, then import it.
router.post('/import/preview', sheetUpload.single('file'), h(function (req) { return crmImport.preview(req.ctx, req.file); }));
router.post('/import', sheetUpload.single('file'), h(function (req) { return crmImport.run(req.ctx, req.file); }));

module.exports = router;
