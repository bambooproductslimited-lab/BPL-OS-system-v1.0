var express = require('express');
var cors = require('cors');
var helmet = require('helmet');
var rateLimit = require('express-rate-limit');
var config = require('./config');
var { AppError } = require('./utils/errors');

var authRoutes = require('./routes/auth.routes');
var meRoutes = require('./routes/me.routes');
var leaveRoutes = require('./routes/leave.routes');
var approvalsRoutes = require('./routes/approvals.routes');
var employeesRoutes = require('./routes/employees.routes');
var departmentsRoutes = require('./routes/departments.routes');
var companiesRoutes = require('./routes/companies.routes');
var shiftsRoutes = require('./routes/shifts.routes');
var rolesRoutes = require('./routes/roles.routes');
var usersRoutes = require('./routes/users.routes');
var attendanceRoutes = require('./routes/attendance.routes');
var notificationsRoutes = require('./routes/notifications.routes');
var auditRoutes = require('./routes/audit.routes');
var settingsRoutes = require('./routes/settings.routes');
var dashboardRoutes = require('./routes/dashboard.routes');
var tasksRoutes = require('./routes/tasks.routes');
var attendanceRegisterRoutes = require('./routes/attendanceRegister.routes');
var projectsRoutes = require('./routes/projects.routes');
var announcementsRoutes = require('./routes/announcements.routes');
var documentsRoutes = require('./routes/documents.routes');
var messagesRoutes = require('./routes/messages.routes');
var warehousesRoutes = require('./routes/warehouses.routes');
var suppliersRoutes = require('./routes/suppliers.routes');
var rawBatchesRoutes = require('./routes/rawBatches.routes');
var productsRoutes = require('./routes/products.routes');
var stockSheetRoutes = require('./routes/stockSheet.routes');
var remindersRoutes = require('./routes/reminders.routes');
var documentEmailsRoutes = require('./routes/documentEmails.routes');
var smsRoutes = require('./routes/sms.routes');
var mailRoutes = require('./routes/mail.routes');
var productionRoutes = require('./routes/production.routes');
var procurementRoutes = require('./routes/procurement.routes');
var assetsRoutes = require('./routes/assets.routes');
var waybillsRoutes = require('./routes/waybills.routes');
var toolRoomRoutes = require('./routes/toolRoom.routes');
var restaurantRoutes = require('./routes/restaurant.routes');
var restaurantPosRoutes = require('./routes/restaurantPos.routes');
var cloudprntRoutes = require('./routes/cloudprnt.routes');
var printHubRoutes = require('./routes/printHub.routes');
var restaurantDeliveryRoutes = require('./routes/restaurantDelivery.routes');
var restaurantFrontRoutes = require('./routes/restaurantFront.routes');
var menuPhotosRoutes = require('./routes/menuPhotos.routes');
var restaurantCrmRoutes = require('./routes/restaurantCrm.routes');
var itDevicesRoutes = require('./routes/itDevices.routes');
var payrollRoutes = require('./routes/payroll.routes');
var maintenanceRoutes = require('./routes/maintenance.routes');
var maintenanceWorkOrdersRoutes = require('./routes/maintenanceWorkOrders.routes');
var purchaseOrdersRoutes = require('./routes/purchaseOrders.routes');
var customersRoutes = require('./routes/customers.routes');
var crmRoutes = require('./routes/crm.routes');
var crmHubRoutes = require('./routes/crmHub.routes');
var catalogRoutes = require('./routes/catalog.routes');
var quotationsRoutes = require('./routes/quotations.routes');
var estimatesRoutes = require('./routes/estimates.routes');
var salesOrdersRoutes = require('./routes/salesOrders.routes');
var invoicesRoutes = require('./routes/invoices.routes');
var paymentsRoutes = require('./routes/payments.routes');
var receiptsRoutes = require('./routes/receipts.routes');
var expensesRoutes = require('./routes/expenses.routes');
var expenseSheetsRoutes = require('./routes/expenseSheets.routes');
var commercialSettingsRoutes = require('./routes/commercialSettings.routes');
var reportsRoutes = require('./routes/reports.routes');
var aiRoutes = require('./routes/ai.routes');
var marketingRoutes = require('./routes/marketing.routes');
var oauthRoutes = require('./routes/oauth.routes');
var attendanceFeedsRoutes = require('./routes/attendanceFeeds.routes');
var whatsappRoutes = require('./routes/whatsapp.routes');
var kioskRoutes = require('./routes/kiosk.routes');
var myJobsRoutes = require('./routes/myJobs.routes');
var meetRoutes = require('./routes/meet.routes');
var pushRoutes = require('./routes/push.routes');
var squareRoutes = require('./routes/square.routes');
var timestationRoutes = require('./routes/timestation.routes');
var sharesRoutes = require('./routes/shares.routes');
var pokiRoutes = require('./routes/poki.routes');
var { connectorRouter } = require('./mcp');

var app = express();

// Render sits its own proxy in front of this app — without trust proxy,
// req.ip would be that proxy's address for every request, not the real
// client's, which would put every kiosk/API caller in the same bucket for
// kiosk.routes.js's per-IP PIN-attempt rate limiting.
app.set('trust proxy', 1);

app.use(helmet());
// An attendance feed's own website may read it from the browser
// (attendanceFeeds.routes.js); everything else keeps the app's CORS rule.
app.use('/api/feeds/attendance', attendanceFeedsRoutes.browsers);
// The OS, and the sales team's own app (config.salesSiteOrigins).
var appCors = cors({ origin: config.corsOrigin.concat(config.salesSiteOrigins), credentials: true });
// The till and the kitchen screen on their own websites reach their API only.
var posCors = cors({ origin: config.corsOrigin.concat(config.restaurantSiteOrigins, config.reportSiteOrigins), credentials: true });
// Bamboo Products' customer website (config.bplSiteOrigins) reaches its
// public pages only: the shop, the bookings and a shared document's page.
var bplCors = cors({ origin: config.corsOrigin.concat(config.salesSiteOrigins, config.bplSiteOrigins), credentials: true });
function bplPublic(path) {
  return path === '/api/shop' || path.indexOf('/api/shop/') === 0 || path === '/api/book' || path.indexOf('/api/book/') === 0 || path.indexOf('/api/share/') === 0 ||
    path.indexOf('/api/pay/') === 0 || path.indexOf('/api/c/') === 0 || path.indexOf('/api/portal/') === 0 ||
    path.indexOf('/api/statement/') === 0 || path === '/api/jobs' || path.indexOf('/api/jobs/') === 0;
}
app.use(function (req, res, next) {
  if (req.path.indexOf('/api/feeds/attendance') === 0) return next();
  if (bplPublic(req.path)) return bplCors(req, res, next);
  return (req.path === '/api/pos' || req.path.indexOf('/api/pos/') === 0 ? posCors : appCors)(req, res, next);
});
// verify captures the raw request bytes onto req.rawBody before JSON
// parsing discards them — whatsapp.routes.js's webhook needs the exact
// raw bytes (not a re-serialized object) to check Meta's HMAC signature.
// limit raised from Express's 100kb default — bulk-commit bodies (e.g. a
// TimeStation attendance sync's preview rows posted back for writing) can
// legitimately run into the low single-digit MB for a large batch; every
// route here is behind requireAuth, so this isn't opening up an anonymous
// abuse surface.
app.use(express.json({ limit: '5mb', verify: function (req, res, buf) { req.rawBody = buf; } }));

// Practice mode (db/mode.js): a till signed in for practice, the OS's
// Restaurants page in its practice view (X-Practice: 1), and the kitchen
// (its screens and printers see practice tickets too) — set here, after the
// body is read, so it holds for everything the request then does.
var practiceMode = require('./db/mode');
practiceMode.installOutboundGuard();
var jwtForMode = require('jsonwebtoken');
app.use(function (req, res, next) {
  var p = req.path, m = null;
  if (p.indexOf('/api/cloudprnt/') === 0 || p.indexOf('/api/print-hub/') === 0) m = practiceMode.KITCHEN;
  else if (p.indexOf('/api/pos/') === 0) {
    var h = req.headers.authorization || '';
    if (h.indexOf('Bearer ') === 0) {
      var c = null;
      try { c = jwtForMode.verify(h.slice(7), config.jwt.secret); } catch (e) { c = null; }
      if (c && c.posEmployeeId) m = c.practice ? practiceMode.PRACTICE : c.kdsScreenId ? practiceMode.KITCHEN : null;
    }
  } else if (p.indexOf('/api/restaurant/') === 0 && req.get('X-Practice') === '1') m = practiceMode.PRACTICE;
  if (m === practiceMode.KITCHEN && p.indexOf('/api/pos/kds/reports') === 0) m = null; // the kitchen's figures are real ones
  if (!m) return next();
  // A cook working a practice ticket (done, served, called back) works it in
  // practice: what that does to the order and the activity log stays practice.
  var k = m === practiceMode.KITCHEN && /^\/api\/pos\/kds\/(tickets|items)\/([0-9a-f-]{36})(\/|$)/i.exec(p);
  if (!k) return practiceMode.run(m, next);
  practiceMode.run(m, function () {
    return require('./db/pool').pool.query('SELECT practice FROM ' + (k[1] === 'items' ? 'restaurant_kitchen_items' : 'restaurant_kitchen_tickets') + ' WHERE id = $1', [k[2]]);
  }).then(function (r) {
    practiceMode.run(r.rows[0] && r.rows[0].practice ? practiceMode.PRACTICE : m, next);
  }, function () { practiceMode.run(m, next); });
});

app.get('/api/health', function (req, res) { res.json({ ok: true }); });

// General abuse backstop for every other endpoint — previously only
// /api/auth/login (auth.routes.js) and /api/kiosk/clock (its own
// in-memory limiter) were throttled, so a valid-but-compromised token
// could otherwise hit any other route as fast as the network allowed.
// Generous enough not to bother a shared office IP during normal use;
// health checks and the WhatsApp webhook (which needs to accept bursts
// from Meta, verified separately by HMAC signature) are excluded. Menu
// photos have their own, much higher allowance: a till scrolling a menu of
// a thousand dishes asks for hundreds, and every till in a restaurant
// shares one address — counted here they used up the allowance and the
// tills' own calls were refused.
function apiPath(req) { return req.baseUrl + req.path; } // mounted at /api, so req.path alone is '/health'
var apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 900,
  standardHeaders: true,
  legacyHeaders: false,
  skip: function (req) {
    var path = apiPath(req);
    return config.nodeEnv === 'test' || path === '/api/health' || path === '/api/marketing/whatsapp/webhook' || path === '/api/marketing/meta/webhook' ||
      path.indexOf('/api/menu-photos/') === 0 || path.indexOf('/api/cloudprnt/') === 0 || path.indexOf('/api/print-hub/') === 0;
  },
  message: { error: { code: 'rate_limited', message: 'Too many requests. Please slow down and try again shortly.' } }
});
var photoLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 8000,
  standardHeaders: true,
  legacyHeaders: false,
  skip: function () { return config.nodeEnv === 'test'; },
  message: { error: { code: 'rate_limited', message: 'Too many requests. Please slow down and try again shortly.' } }
});
app.use('/api/menu-photos', photoLimiter);
// The restaurants' network printers ask every 5 seconds each, all from the
// restaurant's one address: an allowance of their own (routes/cloudprnt.routes.js).
var printerLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 6000,
  standardHeaders: true,
  legacyHeaders: false,
  skip: function () { return config.nodeEnv === 'test'; },
  message: { error: { code: 'rate_limited', message: 'Too many requests.' } }
});
app.use('/api/cloudprnt', printerLimiter, cloudprntRoutes);
app.use('/api/print-hub', printerLimiter, printHubRoutes);
app.use('/api', apiLimiter);
// Is the file storage working (every photo comes through it)? The state
// and what to do, for anyone to open — no numbers, no settings.
app.get('/api/health/storage', async function (req, res) {
  try { res.json(await require('./services/storageHealth.service').publicStatus()); } catch (e) { res.status(500).json({ storage: 'error', ok: false }); }
});

app.use('/api/auth', authRoutes);
app.use('/api/me', meRoutes);
app.use('/api/leave', leaveRoutes);
app.use('/api/approvals', approvalsRoutes);
app.use('/api/employees', employeesRoutes);
app.use('/api/departments', departmentsRoutes);
app.use('/api/companies', companiesRoutes);
app.use('/api/shifts', shiftsRoutes);
app.use('/api/roles', rolesRoutes);
app.use('/api/users', usersRoutes);
app.use('/api/attendance-register', attendanceRegisterRoutes);
app.use('/api/attendance', attendanceRoutes);
app.use('/api/notifications', notificationsRoutes);
app.use('/api/audit', auditRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/tasks', tasksRoutes);
app.use('/api/projects', projectsRoutes);
app.use('/api/announcements', announcementsRoutes);
app.use('/api/documents', documentsRoutes);
app.use('/api/messages', messagesRoutes);
app.use('/api/meet', meetRoutes); // public: a meeting's guest link
app.use('/api/warehouses', warehousesRoutes);
app.use('/api/suppliers', suppliersRoutes);
app.use('/api/raw-batches', rawBatchesRoutes);
app.use('/api/products', productsRoutes);
app.use('/api/stock-sheet', stockSheetRoutes);
app.use('/api/reminders', remindersRoutes);
app.use('/api/document-emails', documentEmailsRoutes);
app.use('/api/sms', smsRoutes);
app.use('/api/mail', mailRoutes);
app.use('/api/production', productionRoutes);
app.use('/api/procurement', procurementRoutes);
app.use('/api/assets', assetsRoutes);
app.use('/api/waybills', waybillsRoutes);
// Bamboo Products' deliveries, fitting and repairs (migration 0195).
app.use('/api/visits', require('./routes/bplVisits.routes'));
app.use('/api/tool-room', toolRoomRoutes);
app.use('/api/restaurant', restaurantRoutes);
app.use('/api/restaurant-crm', restaurantCrmRoutes);
app.use('/api/restaurant-inbox', require('./routes/restaurantInbox.routes'));
app.use('/api/pos', restaurantPosRoutes);
app.use('/api/pos', restaurantDeliveryRoutes);
app.use('/api/pos', restaurantFrontRoutes);
app.use('/api/menu-photos', menuPhotosRoutes);
// Products a rep sent a customer, for the customer (no account) — see publicProducts.routes.js.
app.use('/api/public/products', require('./routes/publicProducts.routes'));
app.use('/api/it-devices', itDevicesRoutes);
app.use('/api/payroll', payrollRoutes);
app.use('/api/timestation', timestationRoutes);
app.use('/api/maintenance', maintenanceRoutes);
app.use('/api/maint-work-orders', maintenanceWorkOrdersRoutes);
// Purchase orders to suppliers and bamboo farmers (purchaseOrders.service.js).
app.use('/api/purchase-orders', purchaseOrdersRoutes);
app.use('/api/bills', require('./routes/bills.routes'));
app.use('/api/finance-home', require('./routes/financeHome.routes'));
app.use('/api/statements', require('./routes/statements.routes'));
app.use('/api/cashflow', require('./routes/cashflow.routes'));
app.use('/api/advances', require('./routes/advances.routes'));
app.use('/api/vehicles', require('./routes/vehicles.routes'));
app.use('/api/bank', require('./routes/bank.routes'));
app.use('/api/budgets', require('./routes/budgets.routes'));
app.use('/api/reviews', require('./routes/reviews.routes'));
app.use('/api/recruitment', require('./routes/recruitment.routes'));
app.use('/api/jobs', require('./routes/recruitment.routes').publicRouter);
app.use('/api/training', require('./routes/training.routes'));
app.use('/api/onboarding', require('./routes/onboarding.routes'));
app.use('/api/safety', require('./routes/safety.routes'));
app.use('/api/returns', require('./routes/returns.routes'));
app.use('/api/depreciation', require('./routes/depreciation.routes'));
app.use('/api/visitors', require('./routes/visitors.routes'));
app.use('/api/visit', require('./routes/visitors.routes').publicRouter);
app.use('/api/discipline', require('./routes/discipline.routes'));
app.use('/api/quality', require('./routes/quality.routes'));
app.use('/api/voice', require('./routes/voice.routes'));
app.use('/api/goals', require('./routes/goals.routes'));
app.use('/api/ppe', require('./routes/ppe.routes'));
app.use('/api/licences', require('./routes/licences.routes'));
app.use('/api/kilns', require('./routes/kilns.routes'));
app.use('/api/bom', require('./routes/bom.routes'));
app.use('/api/scorecards', require('./routes/scorecards.routes'));
app.use('/api/production-jobs', require('./routes/productionJobs.routes'));
app.use('/api/outgrowers', require('./routes/outgrowers.routes'));
app.use('/api/power', require('./routes/power.routes'));
app.use('/api/rfqs', require('./routes/rfqs.routes'));
app.use('/api/management-report', require('./routes/managementReport.routes'));
app.use('/api/exports', require('./routes/exports.routes'));
app.use('/api/agreements', require('./routes/agreements.routes'));
app.use('/api/overtime', require('./routes/overtime.routes'));
app.use('/api/staff-cards', require('./routes/staffCards.routes'));
app.use('/api/warranty', require('./routes/warranty.routes'));
app.use('/api/policies', require('./routes/policies.routes'));
app.use('/api/statement', require('./routes/statements.routes').publicRouter);
app.use('/api/customers', customersRoutes);
app.use('/api/crm', crmRoutes);
app.use('/api/crm', crmHubRoutes); // profiles, inbox, follow-ups, data health, marketing
app.use('/api/whatsapp-connect', require('./routes/whatsappConnect.routes'));
app.use('/api/catalog', catalogRoutes);
app.use('/api/quotations', quotationsRoutes);
app.use('/api/estimates', estimatesRoutes);
app.use('/api/sales-orders', salesOrdersRoutes);
app.use('/api/invoices', invoicesRoutes);
app.use('/api/payments', paymentsRoutes);
app.use('/api/receipts', receiptsRoutes);
app.use('/api/expenses', expensesRoutes);
app.use('/api/expense-sheets', expenseSheetsRoutes);
app.use('/api/commercial-settings', commercialSettingsRoutes);
// Defines POST /shares (requireAuth, staff generating a link) and GET
// /share/:token (deliberately public) — see shares.routes.js.
app.use('/api', sharesRoutes);
// Bamboo Products' online shop: its page and orders public, the rest for staff (shop.routes.js).
app.use('/api', require('./routes/shop.routes'));
// Booking a consultation: the booking page public, the appointments for staff (bookings.routes.js).
app.use('/api', require('./routes/bookings.routes'));
// Payment links: a link's page and paying it public, the links for staff (paymentLinks.routes.js).
app.use('/api', require('./routes/paymentLinks.routes'));
// Contracts signed online: a contract's page public, the rest for staff (contracts.routes.js).
app.use('/api', require('./routes/contracts.routes'));
// "My account" on Bamboo Products' website: a code, then the customer's own things (portal.routes.js).
app.use('/api', require('./routes/portal.routes'));
app.use('/api/reports', reportsRoutes);
app.use('/api/ai', aiRoutes);
// oauthRoutes and whatsappRoutes are mounted first and at a more specific
// prefix than marketingRoutes so their public (non-requireAuth) routes are
// reached before marketingRoutes' router.use(requireAuth) can intercept
// them — Express matches mounts in registration order, not by specificity.
app.use('/api/marketing/oauth', oauthRoutes);
app.use('/api/marketing/whatsapp', whatsappRoutes);
app.use('/api/marketing/meta', require('./routes/metaWebhook.routes'));
app.use('/api/marketing', marketingRoutes);
// The marketing department: campaigns, budget, requests, events, promotions,
// brand kit, market and audiences (routes/mk.routes.js).
app.use('/api/mk', require('./routes/mk.routes'));
app.use('/api/kiosk', kioskRoutes);
// My Jobs signed in with a kiosk code: its own sign-in, the person's own jobs only.
app.use('/api/myjobs', myJobsRoutes);
// The staff page: each employee's own attendance, leave and work, signed in
// with a code texted to their phone (staffPage.service.js); HR's side inside the OS.
app.use('/api/staff', require('./routes/staffPage.routes').page);
app.use('/api/staff-page', require('./routes/staffPage.routes').hr);
// The shift board: management sets restaurant shifts with their pay; staff pick theirs on the staff page.
app.use('/api/shift-board', require('./routes/shiftBoard.routes'));
app.use('/api/push', pushRoutes);
app.use('/api/poki', pokiRoutes);
app.use('/api/square', squareRoutes);
app.use('/api/attendance-feeds', attendanceFeedsRoutes.manage);
// Public, but only with a feed's read-only key (attendanceFeeds.service.js).
app.use('/api/feeds/attendance', attendanceFeedsRoutes.read);

// The Claude connector (src/mcp/): OAuth sign-in at the root, where OAuth
// clients look for it, and the MCP endpoint at /mcp.
app.use(connectorRouter());

app.use(function (req, res) {
  res.status(404).json({ error: { code: 'notfound', message: 'Unknown endpoint: ' + req.method + ' ' + req.path } });
});

// Central error handler — mirrors kernel.js's api.call() catch block, mapping
// AppError's kernel-style codes (auth/forbidden/invalid/notfound/conflict) to
// real HTTP status codes instead of an always-200 { ok:false } envelope.
app.use(function (err, req, res, next) { // eslint-disable-line no-unused-vars
  if (err instanceof AppError) {
    return res.status(err.status).json({ error: { code: err.code, message: err.message } });
  }

  // A malformed id in a URL (/api/anything/not-a-uuid) reaches Postgres and
  // comes back as 22P02 invalid_text_representation. Left alone that surfaces
  // as a 500, which is wrong twice over: it reports a server fault for what
  // is really a bad request, and it makes genuine faults harder to spot in
  // the logs because they sit among noise anyone can generate at will. The
  // response body already gave nothing away — the DB detail stays in the log
  // — so this is about answering honestly, not about disclosure.
  if (err && err.code === '22P02') {
    return res.status(404).json({ error: { code: 'notfound', message: 'Not found.' } });
  }
  // Practice mode may not change the restaurant's setup (migration 0249).
  if (err && err.code === '42501' && /row-level security/.test(err.message || '')) {
    return res.status(400).json({ error: { code: 'practice', message: 'This is not changed in practice. Sign in to the real till to change it.' } });
  }
  if (err && err.code === 'practice') {
    return res.status(400).json({ error: { code: 'practice', message: err.message } });
  }
  // An upload refused by multer (routes set their own size limits) —
  // otherwise it would reach the person as "Something went wrong."
  if (err && err.name === 'MulterError') {
    return res.status(400).json({ error: { code: 'invalid', message: err.code === 'LIMIT_FILE_SIZE'
      ? 'That file is too big to upload here. Choose a smaller one — a photo can be shrunk or taken at a lower size.'
      : 'That upload couldn\'t be read (' + err.message + '). Try again with one file.' } });
  }
  // Payload too large for a JSON body — express.json's own error.
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({ error: { code: 'invalid', message: 'That request is too large.' } });
  }

  console.error(err);
  res.status(500).json({ error: { code: 'error', message: 'Something went wrong.' } });
});

module.exports = app;
