var app = require('./app');
var config = require('./config');
var autoClockOut = require('./jobs/autoClockOut');
var meetingReminders = require('./jobs/meetingReminders');
var morningDigest = require('./jobs/morningDigest');
var dailyAlerts = require('./jobs/dailyAlerts');
var attendanceFeeds = require('./jobs/attendanceFeeds');
var crmJobs = require('./jobs/crm');
var mkRoutines = require('./jobs/mkRoutines');
var onlineScheduled = require('./jobs/onlineScheduled');
var guestCampaigns = require('./jobs/campaigns');
var closeDayJob = require('./jobs/closeDay');
var whatsappOrdersJob = require('./jobs/whatsappOrders');
var invoiceSeriesJob = require('./jobs/invoiceSeries');
var remindersJob = require('./jobs/reminders');
var paymentLinksJob = require('./jobs/paymentLinks');
var maintRoutines = require('./jobs/maintRoutines');
var woRoutines = require('./jobs/woRoutines');

app.listen(config.port, function () {
  console.log('Bamboo OS backend listening on port ' + config.port + ' (' + config.nodeEnv + ')');
  // The file storage, checked once: a line in the log says if photos can be shown.
  setTimeout(function () { require('./services/storageHealth.service').logAtStart(); }, 5000);
  autoClockOut.start();
  meetingReminders.start();
  morningDigest.start();
  dailyAlerts.start();
  attendanceFeeds.start();
  crmJobs.start();
  mkRoutines.start();
  onlineScheduled.start();
  guestCampaigns.start();
  closeDayJob.start();
  whatsappOrdersJob.start();
  invoiceSeriesJob.start();
  remindersJob.start();
  paymentLinksJob.start();
  maintRoutines.start();
  woRoutines.start();
  require('./services/whatsappAccess').load();
  // The sender ID chosen in Company settings, ready before the first text.
  require('./services/sms.service').loadSender().catch(function () {});
});
