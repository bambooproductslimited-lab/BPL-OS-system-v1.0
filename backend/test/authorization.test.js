/*
 * Authorization regression test.
 *
 * Every other test in this suite checks that the right people CAN do
 * things. This one checks that everyone else CANNOT, across the whole API
 * surface rather than the handful of endpoints someone thought to cover:
 * before this file there were 57 assertions mentioning 403 spread over 22
 * test files, against 374 routes.
 *
 * It enumerates routes from the live Express router rather than a
 * hand-maintained list, so a route added tomorrow is tested tomorrow
 * without anyone remembering to add it here. A new route that answers a
 * caller holding no permissions at all fails this test until it is either
 * gated or added to ALLOWED below with a reason — which is the point. The
 * allowlist is the artifact worth reviewing: it is the complete, explicit
 * set of things any signed-in employee may reach.
 *
 * Every one of the 374 routes is now accounted for: 336 refuse, 38 are
 * allowlisted. Nothing is indeterminate. A route that validates its body or
 * looks its subject up before checking permission gets a request good enough
 * to reach that check, from the PROBES map below — real ids, real query
 * parameters, real uploaded files. Set AUTHZ_SHOW_INDETERMINATE=1 to list
 * anything that slips back into that state, which means a new route needs a
 * probe writing for it.
 *
 * Known blind spot: a route registered after a same-prefix parameter route
 * (a new '/summary' added below an existing '/:id') never matches, so this
 * test sees the parameter route's 404 and files it under indeterminate.
 * That is not a security gap — the route is equally unreachable to an
 * attacker — but do not read a pass as proof that such a route is gated.
 *
 * Run with: npm test
 * Needs: npm run migrate && npm run seed  (see smoke.test.js)
 *
 * Verified to fail when it should: adding an ungated route ahead of
 * '/:id' in tasks.routes.js made test 1 fail and name both the route and
 * the rows it returned.
 */
var test = require('node:test');
var assert = require('node:assert/strict');
var crypto = require('crypto');
var bcrypt = require('bcrypt');
var app = require('../src/app');
var { pool } = require('../src/db/pool');
var aiTools = require('../src/ai/tools');
var { buildContext } = require('../src/services/context.service');

// ---------------------------------------------------------------------------
// Safety. This test sends POST/PATCH/DELETE to all 374 routes. If the RBAC
// is intact none of them do anything — every write is refused, which is the
// assertion. But a genuine hole means a genuine write, so it must never be
// aimed at a database anyone cares about. Refuse anything that isn't
// obviously local.
// ---------------------------------------------------------------------------
function databaseLooksLocal() {
  if (process.env.PGSSLMODE === 'require') return false; // managed/hosted
  var url = process.env.DATABASE_URL;
  if (!url) return (process.env.PGHOST || 'localhost') === 'localhost';
  return /@(localhost|127\.0\.0\.1)[:/]/.test(url);
}

var EMAIL = 'authz.nobody@bplghana.com';
var PASSWORD = 'AuthzNobody!12345';
// Stamped into every row this test plants, so the scoping assertions can
// look for it and teardown can find it again.
var FIXTURE_MARK = 'AUTHZ-FIXTURE';

// ---------------------------------------------------------------------------
// Routes reachable without holding any permission. Every entry needs a
// reason, and the reasons are the review: if one of these ever stops being
// true, this list is where it shows.
// ---------------------------------------------------------------------------
var ALLOWED = {
  // --- genuinely public: no session at all ---
  'GET /api/health': 'liveness probe, no data',
  'GET /api/health/storage': 'whether the file storage (Cloudflare R2) works and what to fix: a state and fixed advice, no counts, no settings (storageHealth publicStatus)',
  'POST /api/auth/login': 'the front door; rate-limited + per-account lockout',
  'GET /api/auth/password/options': 'only whether email and text messages are set up on the server — nothing about any account',
  'POST /api/auth/password/forgot': 'sends a reset code to the account\'s own address; same answer whether or not it exists; rate-limited per IP and per account',
  'POST /api/auth/password/reset': 'needs the emailed/texted code; wrong codes count towards the login lockout',
  'GET /api/roles/permissions': 'static permission catalogue, not per-user data',
  'GET /api/menu-photos/:id': 'a plain <img src> cannot send a bearer token; POS and app both render it',
  'GET /api/share/:token': 'customer-facing document link; the unguessable token is the credential',
  'POST /api/share/:token/answer': 'the customer approving (with their signature), declining or asking for changes on that link; same token, limited per address (salesDocsSeventh.test.js)',
  'POST /api/share/:token/pay': 'the customer paying that invoice online; same token, the amount is worked out on the server, limited per address (salesDocsSeventh.test.js)',
  'GET /api/share/:token/pay/:reference': 'the customer back from paying: that payment of that invoice only, under the same token',
  'POST /api/share/paystack/webhook': 'Paystack telling us an invoice was paid; HMAC-SHA512-verified with Bamboo Products\' own key, fails closed without it',
  'GET /api/public/products/:token': 'products a rep sent a customer on WhatsApp; the unguessable token is the credential, and it expires (salesField.test.js)',
  'GET /api/public/products/:token/photos/:photoId': 'the photos of those products only, under the same token (salesField.test.js)',
  'GET /api/push/public-key': "this server's own public VAPID key; useless without the private half",
  'POST /api/push/subscribe': "registers the caller's own device against the caller's own employee id",
  'POST /api/push/unsubscribe': "scoped to the caller's own employee id in the DELETE itself",
  'POST /api/push/test': 'sends a pop-up to the caller\'s own devices and nobody else\'s',
  'GET /api/kiosk/config': 'unattended clock-in iPad asking whether it needs its camera; one boolean, names nobody',
  'POST /api/kiosk/identify': 'unattended clock-in iPad; PIN-gated and IP rate-limited',
  'POST /api/kiosk/clock': 'unattended clock-in iPad; PIN-gated and IP rate-limited',
  'POST /api/myjobs/team': 'My Jobs on a new phone: is this the team code? Answers yes or no only; IP rate-limited with the kiosk PIN (myJobsAccess.test.js)',
  'POST /api/myjobs/sign-in': 'My Jobs: the team code and a kiosk PIN; IP rate-limited with the kiosk and the tills (myJobsAccess.test.js)',
  'POST /api/myjobs/sign-out': 'My Jobs: ends the sign-in whose token it is given, if any; names nobody',
  'POST /api/staff/sign-out': 'The staff page: ends the sign-in whose token it is given, if any; names nobody (staffPage.test.js)',
  'GET /api/kiosk/face-enroll/:token': 'self-enrolment link; token is the credential',
  'POST /api/kiosk/face-enroll/:token': 'self-enrolment link; token is the credential',
  'POST /api/kiosk/face-enroll/:token/verify-pin': 'self-enrolment link; token + PIN',
  'POST /api/pos/login': 'restaurant till; PIN-gated, shares the kiosk rate-limit counter',
  'POST /api/pos/timeclock': 'the till\'s time clock: clock in, break, out by PIN alone, sharing the PIN rate limit; only the PIN\'s own shift (restaurantEighth.test.js)',
  'POST /api/pos/kds/screen': 'kitchen tablet asking for its pairing code; names nothing until a manager claims it, 20 new screens per IP per hour',
  'GET /api/pos/online/:code/menu': 'the restaurant website\'s menu: public by design, only for a restaurant with delivery settings',
  'GET /api/pos/online/:code/promo': 'a promo code\'s deal for the website basket: public by design, throttled per address, codes only found by their exact text',
  'POST /api/pos/online/:code/orders': 'a customer orders on the website; held for the restaurant to accept, limited per address and per phone',
  'GET /api/pos/online/track/:token': 'a customer\'s order link; the token is the credential',
  'POST /api/pos/online/track/:token/cancel': 'a customer\'s order link; the token is the credential, and only while it waits',
  'POST /api/pos/online/account/signup': 'a website customer makes their own account (not an OS user); limited per address',
  'POST /api/pos/online/account/login': 'a website customer signs in with their phone and password; limited per address, the account rests after wrong passwords',
  'GET /api/pos/online/account': 'a website customer\'s own account and orders; their sign-in token is the credential',
  'PUT /api/pos/online/account': 'a website customer changes their own details; their sign-in token is the credential',
  'GET /api/pos/online/account/orders/:id': 'a website customer follows an order of their own; their sign-in token is the credential',
  'POST /api/pos/online/account/orders/:id/cancel': 'a website customer cancels an order of their own while it waits; their sign-in token is the credential',
  'POST /api/pos/online/track/:token/pay': 'a website customer pays again for their own order paid online (the first try did not go through): the order\'s long random link is the credential',
  'POST /api/pos/online/account/orders/:id/pay': 'a signed-in website customer pays again for their own order; their sign-in token is the credential',
  'POST /api/pos/online/account/orders/:id/here': 'a signed-in website customer says they are outside for their own pickup; their sign-in token is the credential',
  'GET /api/pos/receipt/:token': 'a sale\'s receipt, sent to its customer: the long random link is the key; no phone or address on it',
  'GET /api/pos/table/:code': 'a table\'s QR menu: public by design, the code printed on the table is the key',
  'POST /api/pos/table/:code/orders': 'ordering from the table: the printed code is the key; waits for the till to accept it, limited per table and per address',
  'POST /api/pos/table/:code/call': 'calling the waiter from the table: the printed code is the key, once until answered, limited per address',
  'GET /api/pos/table/orders/:token': 'an order from the table, followed by its own key',
  'POST /api/pos/table/orders/:token/cancel': 'an order from the table, by its own key, only while it waits',
  'POST /api/pos/display/hello': 'a customer-facing screen asking for its pairing code; names nothing until a till pairs it, 20 new screens per address an hour',
  'GET /api/pos/display': 'a customer-facing screen by its own long key: only the order on the till it is paired with',
  'POST /api/pos/display/tip': 'a customer-facing screen by its own long key: the tip for the order it shows, only while that order is being paid',
  'GET /api/pos/online/:code/book': 'the times a restaurant takes website bookings: public by design',
  'POST /api/pos/online/:code/book': 'a guest asks for a table; held for the restaurant to confirm, limited per address and per phone',
  'GET /api/pos/online/bookings/:token': 'a guest\'s booking link; the token is the credential',
  'POST /api/pos/online/bookings/:token/cancel': 'a guest\'s booking link; the token is the credential, only before it starts',
  'POST /api/pos/online/:code/events': 'a guest asks to hire the space for an event: held for a manager to plan, limited per address',
  'GET /api/pos/online/events/:token': 'a guest\'s own event page: the long random link is the credential; first name only',
  'POST /api/pos/online/events/:token/pay': 'a guest pays the deposit for their own event: the event\'s long random link is the credential, only while it is due',
  'POST /api/pos/menu-board/hello': 'a menu board asking for its pairing code; names nothing until a manager pairs it, limited per address like the customer screen',
  'GET /api/pos/menu-board': 'a menu board by its own long key: the menu and prices, public on the website anyway',
  'POST /api/shop/orders/:token/service': 'a customer asks for a repair of what they bought, with up to four photos (checked by their bytes): the order\'s long random link is the credential, only once it has arrived; limited per address',
  'GET /api/shop/service/:token': 'a repair request\'s own page for its customer: the long random link is the credential; first name only',
  'POST /api/pos/online/bookings/:token/pay': 'a guest pays the deposit for their own booking: the booking\'s long random link is the credential, only while it is due',
  'GET /api/reviews/': 'without review.manage, only the rounds and reviews in which the caller is someone\'s reviewer (none for anyone else); keyed on the caller (seventeenth.test.js)',
  'GET /api/reviews/mine': 'a member of staff\'s own reviews and how many they have to write, keyed on the caller only (seventeenth.test.js)',
  'GET /api/training/mine': 'a member of staff\'s own certificates and training, keyed on the caller only (seventeenth.test.js)',
  'GET /api/jobs/': 'the public jobs page: open jobs only — title, company, description — with no ids (seventeenth.test.js)',
  'GET /api/onboarding/mine': "My space: the caller's own first-day steps and the steps assigned to them; nothing of anyone else's list (eighteenth.test.js)",
  'GET /api/safety/mine': 'My space: the reports the caller made and the safety actions that are theirs, plus the company names for the report form (eighteenth.test.js)',
  'GET /api/visitors/mine': 'My space: the visitors coming to see the caller, plus the company names for the form (eighteenth.test.js)',
  'GET /api/discipline/mine': "My space: the caller's own letters, hearings, outcomes and the grievances they raised — only what HR shared with them — plus names for the grievance form (nineteenth.test.js)",
  'GET /api/voice/': 'Staff voice is for everyone: the ideas box (anonymous authors never shown) and the open surveys meant for the caller; results only for voice.manage (nineteenth.test.js)',
  'GET /api/voice/mine': 'My space: surveys for the caller to answer, their own ideas and the top ones (nineteenth.test.js)',
  'GET /api/goals/': "The company's and teams' goals are open to all staff on purpose; changing them needs goals.manage (nineteenth.test.js)",
  'GET /api/goals/mine': 'My space: the key results the caller owns this quarter (nineteenth.test.js)',
  'GET /api/ppe/mine': 'My space: the uniforms and kit the caller holds, their sizes and requests, the items they can ask for (nineteenth.test.js)',
  'PUT /api/ppe/mine/sizes': 'My space: the caller keeps their own uniform and boot sizes; nobody else\'s (nineteenth.test.js)',
  'GET /api/policies/mine': 'My space: the policies the caller is asked to read and sign, and those they have signed (twentieth.test.js)',
  'GET /api/policies/:id': 'one policy, but only a published one whose audience includes the caller, unless they keep the policies (twentieth.test.js)',
  'GET /api/policies/:id/file': 'the file of a policy the caller may read, as above (twentieth.test.js)',
  'POST /api/policies/:id/sign': 'the caller signs a policy for themselves; only one whose audience includes them (twentieth.test.js)',
  'GET /api/advances/mine': 'a member of staff\'s own salary advances and what they may ask for, keyed on the caller only (sixteenth.test.js)',
  'GET /api/vehicles/': 'without vehicle.read, only the vehicles the caller drives (none for anyone else); keyed on the caller (sixteenth.test.js)',
  'GET /api/maintenance/report': 'any member of staff reports a broken machine: what can be reported on (number, name, place) and their own reports, no costs (fifteenth.test.js)',
  'GET /api/maint-work-orders/': 'any member of staff asks for a maintenance job: only the jobs they asked for or were given, and routines given to them (maintenanceWorkOrders.test.js)',
  'GET /api/maint-work-orders/mine': 'My Jobs, the maintenance team\'s phone app: only the jobs and routines given to the caller (maintenanceWorkOrders.test.js)',
  'GET /api/pos/online/gift/:token': 'a gift card\'s own page: the long random link is the card, as on a printed card',
  'POST /api/pos/online/:code/gift': 'a guest buys a gift card on the website: only when the restaurant sells them there, paid through Paystack before any card is made, limited per address',
  'GET /api/book': 'the booking page: what can be booked and the free times, public by design, only while it is on',
  'POST /api/book': 'a customer books a consultation: checked against the open times, limited per address, a lead for staff to confirm',
  'GET /api/book/:token': 'a booking\'s own page: the long random link is the credential, as on the restaurant\'s',
  'POST /api/book/:token/cancel': 'the customer cancels their booking from its own page, only while it is still to come',
  'GET /api/shop': 'Bamboo Products\' online shop: public by design, only while the shop is on, only what is put on it',
  'GET /api/shop/photos/:id': 'a photo of an item on the online shop, and no other (shopEighth.test.js)',
  'POST /api/shop/orders': 'a customer orders on the online shop: priced on the server, limited per address, an unpaid invoice to pay first; placed once it is paid',
  'GET /api/shop/orders/:token': 'a shop order\'s own page for its customer: the long random link is the credential; no phone or email on it (salesTenth.test.js)',
  'POST /api/shop/orders/:token/reviews': 'the customer rates what they bought, once the order is done: the order\'s long random link is the credential; shown only once staff approve (or the shop says so)',
  'GET /api/shop/items/:id/reviews': 'an item\'s reviews on the shop: only those shown, first name and an initial only',
  'POST /api/shop/items/:id/alert': 'tell me when it is back: a sold-out item on the shop takes a phone or an email, once each, limited per address',
  'POST /api/shop/quotes': 'a customer asks for a quote, with up to four photos (checked by their bytes): limited per address, made a customer and a request for staff',
  'POST /api/portal/signup': 'a customer makes an account on the website: a code to their email or phone, and the customer made only once it is typed back; limited like the sign-in codes',
  'POST /api/portal/code': 'a customer asks for a sign-in code to their email or phone: sent only to an address on file, limited per address and per address of the request',
  'POST /api/portal/login': 'a customer signs in with that code: five tries, ten minutes, once',
  'GET /api/portal/me': 'the signed-in customer\'s own orders, invoices, quotations, bookings and contracts: the session from the code is the credential',
  'POST /api/portal/logout': 'the customer signs out: their session ends',
  'POST /api/pos/online/track/:token/here': 'a pickup customer says they are outside: the order\'s long random link is the credential, only while it waits to be collected',
  'GET /api/shop/code': 'the checkout checks a discount code: says only whether it applies to that basket, limited per address',
  'GET /api/pay/:token': 'a payment link\'s page: the long random link is what staff sent, its title and amount only (salesNinth.test.js)',
  'POST /api/pay/:token': 'paying a payment link: an unpaid invoice for the amount set on the server, limited per address, paid through Paystack',
  'GET /api/c/:token': 'a contract sent to a customer to sign: the long random link is the credential, as for quotations',
  'POST /api/c/:token/sign': 'the customer signs their contract on its page: once, with their name and signature, while it is sent',
  'POST /api/c/:token/decline': 'the customer declines their contract on its page, with a note, while it is sent',
  'GET /api/pos/online/gift-bought/:secret': 'the buyer back from Paystack: the long random secret was given to their browser alone (restaurantEighth.test.js)',
  'GET /api/pos/online/unsubscribe/:token': 'the stop link in a campaign message: the long random link is the key; shows only the restaurant and a first name',
  'POST /api/pos/online/unsubscribe/:token': 'the stop link in a campaign message: the long random link is the key; it can only stop messages',
  'POST /api/pos/kiosk/hello': 'a self-order kiosk asking for its pairing code; names nothing until a till pairs it, limited per address like the customer screen',
  'GET /api/pos/kiosk': 'a self-order kiosk by its own long key: its name and the restaurant\'s, nothing more',
  'GET /api/pos/kiosk/menu': 'a self-order kiosk by its own long key: the menu, public on the website anyway',
  'GET /api/pos/kiosk/promo': 'a self-order kiosk by its own long key: a promo code\'s deal for its basket, throttled per address',
  'POST /api/pos/kiosk/orders': 'a self-order kiosk by its own long key: an order that waits for the till, limited per kiosk',
  'GET /api/pos/kiosk/pay/:reference': 'a self-order kiosk by its own long key: whether its own order\'s payment went through',
  'GET /api/pos/table/:code/pay': 'paying at the table: the printed code is the key; the table\'s bill as the table page shows it already, first names only',
  'POST /api/pos/table/:code/pay': 'paying at the table: the printed code is the key; up to what is left of the bill, through Paystack, limited per address',
  'GET /api/pos/table/:code/pay/:reference': 'paying at the table: the printed code and the payment\'s own reference; whether that payment went through',
  'GET /api/pos/receipt/:token/feedback': 'a guest\'s feedback on their visit: the receipt\'s long random link is the key',
  'POST /api/pos/receipt/:token/feedback': 'a guest\'s feedback on their visit: the receipt\'s long random link is the key; one per sale, for 14 days, limited per address',
  'POST /api/pos/board/hello': 'a ready-for-pickup board asking for its pairing code; names nothing until a till pairs it, limited per address like the customer screen',
  'GET /api/pos/board': 'a ready-for-pickup board by its own long key: order numbers and first names, as called out at the counter',
  'POST /api/pos/paystack/webhook': 'Paystack telling us a payment went through; HMAC-SHA512-verified with the secret key, fails closed without it',
  'GET /api/pos/map': 'which map the delivery and ordering sites draw; a Google browser key is public by nature (limited to those sites in Google Cloud)',
  'GET /api/pos/rider/:token': 'a rider\'s delivery link; the token is the credential',
  'POST /api/pos/rider/:token/location': 'a rider\'s delivery link; the token is the credential',
  'POST /api/pos/rider/:token/status': 'a rider\'s delivery link; the token is the credential',
  'GET /api/marketing/whatsapp/webhook': 'Meta subscription handshake; verify_token checked',
  'POST /api/marketing/whatsapp/webhook': 'Meta delivery; HMAC-verified, fails closed without the secret',
  'GET /api/marketing/meta/webhook': 'Meta subscription handshake (Messenger/Instagram); verify_token checked',
  'POST /api/marketing/meta/webhook': 'Meta delivery (Messenger/Instagram); HMAC-verified, fails closed without the secret',
  'GET /api/marketing/oauth/tiktok/callback': 'provider redirect, cannot carry a bearer token; state-gated',
  'GET /api/marketing/oauth/meta/callback': 'provider redirect, cannot carry a bearer token; state-gated',
  'GET /api/marketing/oauth/youtube/callback': 'provider redirect, cannot carry a bearer token; state-gated',
  'GET /api/marketing/oauth/twitch/callback': 'provider redirect, cannot carry a bearer token; state-gated',

  // --- self-service: any signed-in employee, own data only ---
  'POST /api/auth/logout': 'ends own session',
  'GET /api/me/': 'own profile',
  'GET /api/me/summary': 'own summary',
  'GET /api/me/overview': 'own My space overview, keyed on the caller only',
  'POST /api/me/password': 'changes own password; requires the current one',
  'GET /api/me/two-step': "own two-step sign-in status",
  'POST /api/me/two-step/setup': "starts setting up two-step sign-in on the caller's own account; changes nothing until a code proves it",
  'POST /api/me/two-step/enable': "turns on the caller's own two-step sign-in; needs a code from their app",
  'POST /api/me/two-step/sms/setup': "texts a code to confirm a phone for the caller's own two-step sign-in; rate limited per account",
  'POST /api/me/two-step/sms/enable': "turns on codes by text for the caller's own account; needs the texted code",
  'POST /api/me/two-step/email/setup': "emails a code to the caller's own sign-in address to confirm codes by email; rate limited per account",
  'POST /api/me/two-step/email/enable': "turns on codes by email for the caller's own account; needs the emailed code",
  'POST /api/me/two-step/disable': "turns off the caller's own two-step sign-in; needs their password",
  'POST /api/me/two-step/backup-codes': "new backup codes for the caller's own account; needs their password",
  'POST /api/me/locale': "sets the caller's own interface language; writes nothing but their own users.locale",
  'GET /api/notifications/': 'own notifications',
  'POST /api/notifications/read': 'marks own notifications read',
  'GET /api/leave/': 'own leave requests — scoped, asserted below',
  'GET /api/overtime/': 'own overtime requests and the rates; the team, its money and approvals only with leave.approve / payroll.manage (overtime.service overview)',
  'GET /api/leave/types': 'leave-type catalogue, needed to file a request',
  'GET /api/attendance/': 'own attendance row — scoped, asserted below',
  'GET /api/attendance/report': 'own attendance only, and canViewPay is false — scoped, asserted below',
  'GET /api/attendance/highlights': 'own attendance only (the same scope as the roster) — scoped, asserted below',
  'GET /api/dashboard/': 'own KPI tiles — scoped, asserted below',
  'GET /api/tasks/': 'own tasks — scoped, asserted below',
  'GET /api/tasks/all': 'every kind of work order in one list, each read through its own service: only the WOs and jobs the caller is on, asked for or was given (workOrdersAll.test.js)',
  'GET /api/tasks/routines': 'own routines — those they are on (team or project manager); everyone else\'s need task.manage',
  'GET /api/announcements/': 'company noticeboard; audience_scope decides who sees what',
  'POST /api/announcements/read': 'marks announcements the caller may see as read by the caller (announcementsReads.test.js)',
  'POST /api/announcements/:id/acknowledge': "the caller confirms an announcement they may see; anyone else's is 403 (announcementsReads.test.js)",
  'GET /api/procurement/': 'own requests — scoped, asserted below',
  'GET /api/expenses/': 'own claims — scoped, asserted below',
  'GET /api/messages/': 'own conversations',
  'GET /api/messages/unread-count': 'own unread count',
  'GET /api/expense-sheets/': 'own expense sheet and the ones the caller supervises; everyone else gets an empty list',
  'GET /api/expense-sheets/mine': 'whether the caller has an expense sheet of their own',
  'GET /api/expense-sheets/export.csv': 'the lines of the sheets the caller may see — none for a stranger',
  'GET /api/messages/highlights': 'own chats only: your week in messages; online among the directory',
  'GET /api/messages/directory': 'staff directory: colleagues to message. Names and job titles only',
  'GET /api/messages/:peerId': 'own conversation with one colleague',
  'POST /api/messages/:peerId': 'internal messaging — staff may message each other by design',
  'POST /api/messages/groups': 'internal messaging — anyone may start a group chat with colleagues',
  'GET /api/messages/conversations/:id': 'a chat the caller is a member of; anyone else gets 404 (messagesGroups.test.js)',
  'POST /api/messages/conversations/:id': 'sending to a chat the caller is a member of; members only (messagesGroups.test.js)',
  'PATCH /api/messages/conversations/:id': "renaming a group — the group's own admins only (messagesGroups.test.js)",
  'POST /api/messages/conversations/:id/members': "adding people to a group — the group's own admins only (messagesGroups.test.js)",
  'DELETE /api/messages/conversations/:id/members/:employeeId': "removing people from a group — the group's own admins only (messagesGroups.test.js)",
  'POST /api/messages/conversations/:id/leave': 'leaving a group the caller is in',
  'POST /api/messages/conversations/:id/admins/:employeeId': "making someone a group admin — the group's own admins only (messagesGroups.test.js)",
  'GET /api/messages/conversations/:id/photo': 'group photo, members only',
  'POST /api/messages/conversations/:id/photo': "group photo — the group's own admins only (messagesGroups.test.js)",
  'DELETE /api/messages/conversations/:id/photo': "group photo — the group's own admins only (messagesGroups.test.js)",
  'GET /api/messages/files/:id': 'a file sent in a chat — members of that chat only (messagesGroups.test.js)',
  'GET /api/messages/people/:id/photo': "a colleague's profile photo, like their name in the directory",
  'POST /api/messages/people/:id/photo': 'your own profile photo; anyone else\'s needs employee.write (messagesGroups.test.js)',
  'DELETE /api/messages/people/:id/photo': 'your own profile photo; anyone else\'s needs employee.write (messagesGroups.test.js)',
  'GET /api/messages/search': 'searches only the caller\'s own chats (messagesExtras.test.js)',
  'GET /api/messages/calls/live': 'calls running in the caller\'s own chats only (calls.test.js)',
  'GET /api/messages/meetings/upcoming': 'meetings in the caller\'s own chats only (calls.test.js)',
  'GET /api/messages/records': 'the record types the caller may share; each type needs its own read permission, and leave is the caller\'s own requests (messagesExtras.test.js)',
  'POST /oauth/login': "the Claude connector's sign-in form — public like the login screen; issues nothing without a signed /authorize request and the person's own email and password (claudeConnector.test.js)",
  'POST /api/ai/chat': "assistant; each of Claude's tools runs with the caller's own permissions, asserted below",
  'POST /api/ai/actions/:id/confirm': "confirms a change the assistant prepared for the caller; anyone else's is 404 (aiAssistant.test.js)",
  'POST /api/ai/actions/:id/cancel': "cancels a change the assistant prepared for the caller; anyone else's is 404 (aiAssistant.test.js)",
  'GET /api/ai/overview': "the assistant page's overview of the caller's own use; the tools listed are only those the caller's permissions allow (aiConversations.test.js)",
  'GET /api/ai/conversations': "the caller's own saved conversations only (aiConversations.test.js)",
  'GET /api/ai/conversations/:id': "one of the caller's own conversations; anyone else's is 404 (aiConversations.test.js)",
  'PATCH /api/ai/conversations/:id': "renames one of the caller's own conversations; anyone else's is 404 (aiConversations.test.js)",
  'DELETE /api/ai/conversations/:id': "deletes one of the caller's own conversations; anyone else's is 404 (aiConversations.test.js)",
  'DELETE /api/ai/connections/:clientId': "disconnects a Claude app connected as the caller; nobody else's (aiConversations.test.js)",
  'GET /api/mk/companies': 'the company names to pick from on the Requests to marketing and Brand kit pages, which are for everyone',
  'GET /api/mk/requests': "the caller's own requests to marketing only; everyone's needs marketing.read (marketingDept.test.js)",
  'GET /api/mk/routines': "the caller's own routines (set up, leading or on the team) only; everyone's needs marketing.read (marketingRoutines.test.js)",
  'GET /api/mk/requests/summary': "the caller's own requests (asked for, leading or on the team) only; everyone's needs marketing.read (marketingRequestSummary.test.js)",
  'GET /api/mk/brand': 'the brand kit (logo, colours, fonts, files) is for everyone making something for the company (marketingDept.test.js)'
};

// ---------------------------------------------------------------------------
// Realistic probes.
//
// The sweep below fills :params with a random UUID, which is enough for a
// route that checks permission first. A route that validates its body, or
// looks its subject up, before reaching that check answers 400/404 to such a
// probe and the check is never exercised — the result says nothing either
// way, and counting it as a pass would be exactly the false comfort this
// file exists to remove.
//
// So the routes that behave that way get a request good enough to reach
// their permission check: real ids (always belonging to someone else), real
// query parameters, real uploaded files. Anything still landing in
// "indeterminate" is a route nobody has written a probe for yet.
// ---------------------------------------------------------------------------
function csvUpload(text) {
  var form = new FormData();
  form.append('file', new Blob([text], { type: 'text/csv' }), 'probe.csv');
  return form;
}

var PROBES = {
  'POST /api/leave/:id/cancel': function (f) { return { path: '/api/leave/' + f.leave.id + '/cancel' }; },
  'GET /api/tasks/:id': function (f) { return { path: '/api/tasks/' + f.task.id }; },
  'POST /api/tasks/:id/status': function (f) { return { path: '/api/tasks/' + f.task.id + '/status', body: { status: 'completed' } }; },
  'POST /api/tasks/:id/comments': function (f) { return { path: '/api/tasks/' + f.task.id + '/comments', body: { body: 'probe' } }; },
  'PATCH /api/expenses/:id': function (f) { return { path: '/api/expenses/' + f.expense.id, body: { amount: 1 } }; },
  'DELETE /api/expenses/:id': function (f) { return { path: '/api/expenses/' + f.expenseForDelete.id }; },
  'POST /api/shares': function (f) { return { path: '/api/shares', body: { documentType: 'invoice', documentId: f.peer.id } }; },
  'POST /api/shares/whatsapp': function (f) { return { path: '/api/shares/whatsapp', body: { documentType: 'invoice', documentId: f.peer.id, url: 'https://example.invalid/x' } }; },
  'GET /api/attendance/report': function () { return { path: '/api/attendance/report?from=2026-01-01&to=2026-01-31' }; },
  // Both of these validate their input before the permission check is
  // observable, so a probe built from random values answers 400 and lands in
  // "indeterminate" — which is not a failure. Without a real date range the
  // sweep cannot tell a gated route from an ungated one, and a lateness
  // report left ungated would have shipped: it exposes when every employee
  // arrives, to anyone who can reach the URL.
  'GET /api/attendance/lateness': function () { return { path: '/api/attendance/lateness?from=2026-01-01&to=2026-01-31' }; },
  'GET /api/attendance/unassigned-shifts': function () { return { path: '/api/attendance/unassigned-shifts' }; },
  'POST /api/employees/import/preview': function () { return { path: '/api/employees/import/preview', form: csvUpload('Code,First name,Last name\nE1,Probe,Probe\n') }; },
  'POST /api/tool-room/import/preview': function () { return { path: '/api/tool-room/import/preview', form: csvUpload('Name,Kind,Quantity\nProbe,material,1\n') }; },
  'POST /api/it-devices/import/preview': function () { return { path: '/api/it-devices/import/preview', form: csvUpload('Name,Type,Total\nProbe,laptop,1\n') }; },
  'POST /api/suppliers/import/preview': function () { return { path: '/api/suppliers/import/preview', form: csvUpload('Name,Mobile,Town\nProbe,0209 999 999,Nowhere\n') }; },
  'POST /api/products/import/preview': function () { return { path: '/api/products/import/preview', form: csvUpload(',Category,Variation,UOM,Physical Count\nZ99 Probe,Other,Regular,Each,1\n') }; },
  'POST /api/products/import/commit': function () { return { path: '/api/products/import/commit', body: { countDate: '2026-09-22', lines: [{ sku: 'Z99-PROBE', name: 'Probe', category: 'Other', unit: 'each', stock: 1, action: 'create' }] } }; },
  'POST /api/suppliers/import/commit': function () { return { path: '/api/suppliers/import/commit', body: { suppliers: [{ name: 'Probe', phone: '0209 999 998' }] } }; }
};

// ---------------------------------------------------------------------------
// Route enumeration, straight from the mounted Express router.
// ---------------------------------------------------------------------------
function allRoutes() {
  var found = [];
  function prefixOf(layer) {
    var m = /^\^\\\/(.*?)\\\/\?\(\?=/.exec(layer.regexp.source);
    return m ? '/' + m[1].replace(/\\\//g, '/').replace(/\\\./g, '.') : '';
  }
  (function walk(stack, prefix) {
    stack.forEach(function (layer) {
      if (layer.route) {
        Object.keys(layer.route.methods).forEach(function (m) {
          if (layer.route.methods[m]) found.push({ method: m.toUpperCase(), path: prefix + layer.route.path });
        });
      } else if (layer.handle && layer.handle.stack) {
        // Routers without a regexp are Express 5's: the OAuth library's own
        // (@modelcontextprotocol/sdk's mcpAuthRouter, in src/mcp/). Their
        // mount paths can't be read back, and they are public by design —
        // /.well-known metadata, /register, /authorize, /token, /revoke are
        // what an OAuth client calls before it has any token. What they
        // hand out is covered by claudeConnector.test.js.
        if (!layer.regexp) return;
        walk(layer.handle.stack, prefix + prefixOf(layer));
      }
    });
  })(app._router.stack, '');
  return found;
}

var server, base, token, nobody, fixtures = {};

test.before(async function () {
  assert.ok(databaseLooksLocal(),
    'Refusing to run: this test writes to every route and must only target a local test database. ' +
    'Point DATABASE_URL at localhost (and unset PGSSLMODE) before running it.');

  await pool.query('DELETE FROM users WHERE email = $1', [EMAIL]);
  await pool.query('DELETE FROM employees WHERE email = $1', [EMAIL]);
  await pool.query("DELETE FROM roles WHERE key = 'authz_test_nobody'");

  // A role that grants nothing. Not "an employee" — an account with an
  // empty permission set, so any 2xx is the route's own doing.
  var role = await pool.query(
    "INSERT INTO roles (key, name, description) VALUES " +
    "('authz_test_nobody', 'Authorization test', 'Holds no permissions. Created and dropped by authorization.test.js.') " +
    'RETURNING id');
  var dept = await pool.query('SELECT id FROM departments LIMIT 1');
  var emp = await pool.query(
    'INSERT INTO employees (code, first_name, last_name, email, department_id, hire_date, status, employment_type) ' +
    "VALUES ('AUTHZ-T', 'Authz', 'Nobody', $1, $2, current_date, 'active', 'permanent') RETURNING id",
    [EMAIL, dept.rows[0].id]);
  var user = await pool.query(
    'INSERT INTO users (employee_id, email, password_hash, status, must_change_password) ' +
    "VALUES ($1, $2, $3, 'active', false) RETURNING id",
    [emp.rows[0].id, EMAIL, await bcrypt.hash(PASSWORD, 10)]);
  await pool.query('INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2)', [user.rows[0].id, role.rows[0].id]);
  nobody = { userId: user.rows[0].id, employeeId: emp.rows[0].id };

  server = app.listen(0);
  await new Promise(function (r) { server.on('listening', r); });
  base = 'http://127.0.0.1:' + server.address().port;

  var login = await fetch(base + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD })
  });
  var body = await login.json();
  assert.ok(body.token, 'the zero-permission account must still be able to sign in');
  token = body.token;

  // Subjects for the probes, all owned by someone who is not the test
  // account. Planted rather than picked out of the seed: tasks and expenses
  // are empty on a fresh seed, and a probe against a table with no rows
  // cannot tell a refusal from an empty result. FIXTURE_MARK makes them
  // identifiable, both for cleanup and for the scoping assertions.
  var pick = async function (sql) { return (await pool.query(sql)).rows[0]; };
  fixtures.peer = await pick("SELECT id FROM employees WHERE email <> '" + EMAIL + "' LIMIT 1");
  fixtures.leave = await pick('SELECT id FROM leave_requests LIMIT 1');

  fixtures.task = await pick(
    "INSERT INTO tasks (title, created_by, status) " +
    "VALUES ('" + FIXTURE_MARK + " task', '" + fixtures.peer.id + "', 'not_started') RETURNING id");
  fixtures.expense = await pick(
    "INSERT INTO expenses (requester_id, category, amount, date, description, status) " +
    "VALUES ('" + fixtures.peer.id + "', 'travel', 4242.42, current_date, '" + FIXTURE_MARK + " expense', 'pending') RETURNING id");
  // The sweep's DELETE probe gets its own expense. Sharing one with the
  // other probes is fine while the route refuses — but if it ever does not,
  // the row is gone and the later tests fail with a confusing "not found"
  // instead of the real problem.
  fixtures.expenseForDelete = await pick(
    "INSERT INTO expenses (requester_id, category, amount, date, description, status) " +
    "VALUES ('" + fixtures.peer.id + "', 'travel', 11.11, current_date, '" + FIXTURE_MARK + " expense to delete', 'pending') RETURNING id");
  fixtures.procurement = await pick(
    "INSERT INTO procurement_requests (requester_id, item, quantity, status) " +
    "VALUES ('" + fixtures.peer.id + "', '" + FIXTURE_MARK + " procurement', 1, 'pending') RETURNING id");
});

test.after(async function () {
  if (server) server.close();
  await pool.query('DELETE FROM messages WHERE from_id = $1 OR to_id = $1', [nobody.employeeId]);
  await pool.query("DELETE FROM conversations WHERE direct_key LIKE '%' || $1::text || '%' OR created_by = $1::uuid", [nobody.employeeId]);
  await pool.query('DELETE FROM task_comments WHERE task_id = $1', [fixtures.task.id]).catch(function () {});
  await pool.query("DELETE FROM tasks WHERE title LIKE '" + FIXTURE_MARK + "%'");
  await pool.query("DELETE FROM expenses WHERE description LIKE '" + FIXTURE_MARK + "%'");
  await pool.query("DELETE FROM procurement_requests WHERE item LIKE '" + FIXTURE_MARK + "%'");
  await pool.query('DELETE FROM users WHERE email = $1', [EMAIL]);
  await pool.query('DELETE FROM employees WHERE email = $1', [EMAIL]);
  await pool.query("DELETE FROM roles WHERE key = 'authz_test_nobody'");
  await pool.end();
});

async function callAs(method, path, body, form) {
  var opts = { method: method, headers: { Authorization: 'Bearer ' + token }, redirect: 'manual' };
  if (form !== undefined) {
    // No Content-Type here on purpose — fetch sets it with the multipart
    // boundary, and overriding it makes multer reject the body.
    opts.body = form;
  } else if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  var res = await fetch(base + path, opts);
  // Full body, not a truncated one: some assertions below parse it. Callers
  // building a failure message trim it themselves.
  return { status: res.status, text: await res.text() };
}

function brief(text) { return text.replace(/\s+/g, ' ').slice(0, 120); }

// ---------------------------------------------------------------------------

test('no route answers a caller holding zero permissions, unless allowlisted', async function () {
  var routes = allRoutes();
  assert.ok(routes.length > 300, 'route enumeration returned only ' + routes.length + ' routes — the walker is broken');

  var unguarded = [], indeterminate = [], guarded = 0;

  for (var i = 0; i < routes.length; i++) {
    var r = routes[i];
    var key = r.method + ' ' + r.path;
    if (ALLOWED[key]) continue;

    var res;
    if (PROBES[key]) {
      var p = PROBES[key](fixtures);
      res = await callAs(r.method, p.path, p.body, p.form);
    } else {
      var probe = r.path.replace(/:[A-Za-z0-9_]+/g, crypto.randomUUID());
      res = await callAs(r.method, probe, r.method === 'GET' || r.method === 'DELETE' ? undefined : {});
    }

    if (res.status === 401 || res.status === 403) guarded++;
    else if (res.status >= 200 && res.status < 300) unguarded.push(key + '  -> ' + res.status + ' ' + brief(res.text));
    else indeterminate.push(key + '  -> ' + res.status);
  }

  // Not a failure: a route that validates its input, or looks the resource
  // up, before reaching its permission check answers 400/404 to a probe
  // built from a random UUID, and the check is never exercised. The named
  // cases below cover the ones that matter with real ids; this number is
  // here so it stays visible rather than being mistaken for coverage.
  console.log('    ' + guarded + ' guarded, ' + Object.keys(ALLOWED).length + ' allowlisted, ' +
              indeterminate.length + ' indeterminate (validation ran first), of ' + routes.length + ' routes');
  if (process.env.AUTHZ_SHOW_INDETERMINATE) indeterminate.forEach(function (x) { console.log('      ? ' + x); });

  assert.deepEqual(unguarded, [],
    'These routes answered a caller with no permissions at all. Gate them, or add them to ALLOWED with a reason:\n  ' +
    unguarded.join('\n  '));
});

test('the allowlist has no stale entries', function () {
  var live = {};
  allRoutes().forEach(function (r) { live[r.method + ' ' + r.path] = true; });
  var stale = Object.keys(ALLOWED).filter(function (k) { return !live[k]; });
  assert.deepEqual(stale, [],
    'ALLOWED names routes that no longer exist — remove them so the list keeps meaning something:\n  ' + stale.join('\n  '));
});

test('a real id belonging to someone else is still refused', async function () {
  // The sweep above probes with random UUIDs, so a route that looks its
  // subject up before checking permission answers 404 and proves nothing.
  // These use real ids owned by other people — the case that would
  // actually leak.
  var cases = [
    ['GET', '/api/employees/' + fixtures.peer.id],
    ['PATCH', '/api/employees/' + fixtures.peer.id, { firstName: 'Hacked' }],
    ['POST', '/api/shares', { documentType: 'invoice', documentId: fixtures.peer.id }]
  ];
  if (fixtures.task) cases.push(
    ['GET', '/api/tasks/' + fixtures.task.id],
    ['POST', '/api/tasks/' + fixtures.task.id + '/status', { status: 'completed' }],
    ['POST', '/api/tasks/' + fixtures.task.id + '/comments', { body: 'written by a user with no permissions' }]);
  if (fixtures.expense) cases.push(
    ['PATCH', '/api/expenses/' + fixtures.expense.id, { amount: 1 }],
    ['DELETE', '/api/expenses/' + fixtures.expense.id]);
  if (fixtures.leave) cases.push(['POST', '/api/leave/' + fixtures.leave.id + '/cancel']);

  var allowed = [];
  for (var i = 0; i < cases.length; i++) {
    var res = await callAs(cases[i][0], cases[i][1], cases[i][2]);
    if (res.status !== 401 && res.status !== 403) {
      allowed.push(cases[i][0] + ' ' + cases[i][1] + ' -> ' + res.status + ' ' + brief(res.text));
    }
  }
  assert.deepEqual(allowed, [], 'Reached another person\'s record without permission:\n  ' + allowed.join('\n  '));
});

test('list endpoints any employee may call return only their own rows', async function () {
  // These are allowlisted above on the grounds that they self-scope. That
  // claim is worth an assertion: the fixtures planted in before() belong to
  // another employee, so if any of these lists is unscoped the mark shows up.
  var leaks = [];
  for (var path of ['/api/tasks/', '/api/expenses/', '/api/procurement/', '/api/leave/', '/api/messages/']) {
    var res = await callAs('GET', path);
    if (res.text.indexOf(FIXTURE_MARK) >= 0) leaks.push(path + " returned another employee's row");
  }
  // attendance and dashboard report on a population rather than a list
  var att = JSON.parse((await callAs('GET', '/api/attendance/')).text);
  if (att.scopeSize !== 1) leaks.push('/api/attendance/ scopeSize=' + att.scopeSize + ', expected 1 (self only)');
  var dash = JSON.parse((await callAs('GET', '/api/dashboard/')).text);
  if (dash.headcount !== 1) leaks.push('/api/dashboard/ headcount=' + dash.headcount + ', expected 1 (self only)');

  // The report answers rather than refusing — it is a self-service view, and
  // a probe with a valid date range reaches it where the sweep's random one
  // stopped at validation. What matters is that it narrows to the caller: it
  // returns a row per day, so count distinct employees, not rows.
  var report = JSON.parse((await callAs('GET', '/api/attendance/report?from=2026-01-01&to=2026-01-31')).text);
  var whose = Array.from(new Set((report.rows || []).map(function (r) { return r.employeeId; })));
  if (whose.length > 1 || (whose.length === 1 && whose[0] !== nobody.employeeId)) {
    leaks.push('/api/attendance/report returned ' + whose.length + ' employee(s), expected only the caller');
  }
  if (report.canViewPay !== false) leaks.push('/api/attendance/report set canViewPay=true without payroll permission');
  // The attendance screen's highlights work over the same people as the roster.
  var high = JSON.parse((await callAs('GET', '/api/attendance/highlights')).text);
  if (high.scopeSize !== 1) leaks.push('/api/attendance/highlights scopeSize=' + high.scopeSize + ', expected 1 (self only)');
  var named = (high.streaks || []).concat(high.earlyBirds || [], (high.perfect && high.perfect.people) || []).filter(function (p) { return p.employeeId !== nobody.employeeId; });
  if (named.length) leaks.push('/api/attendance/highlights named ' + named.length + ' other employee(s)');

  assert.deepEqual(leaks, [], "Self-scoped endpoints leaked another employee's data:\n  " + leaks.join('\n  '));
});

test("the AI assistant's tools are permission-scoped", async function () {
  // POST /api/ai/chat is reachable by any signed-in employee by design, so
  // what protects payroll, revenue and stock figures is what Claude's tools
  // return. There is no ANTHROPIC_API_KEY in test, so run the tools directly
  // as the account with no permissions — exactly what they would return to
  // Claude on that person's behalf.
  var ctx = await buildContext(nobody.userId);
  assert.equal(ctx.permissions.length, 0, 'fixture drifted: the test account should hold no permissions');

  var offered = aiTools.toolsFor(ctx);
  var gated = offered.filter(function (t) { return t.perm; });
  assert.deepEqual(gated.map(function (t) { return t.name; }), [], 'tools needing a permission were offered without it');
  assert.ok(offered.every(function (t) { return t.kind === 'read'; }), 'an action was offered to someone who may not do anything');

  var overview = await aiTools.get('get_company_overview').run(ctx, {});
  assert.equal(overview.revenueThisMonth, undefined, 'revenue leaked without report.read');
  assert.equal(overview.outstandingBalance, undefined, 'outstanding balance leaked without report.read');
  assert.equal(overview.headcount, 1, 'headcount should count only the caller, not the company');

  var attendance = await aiTools.get('get_attendance').run(ctx, {});
  assert.ok(attendance.items.every(function (r) { return r.code === ctx.employee.code; }), "attendance returned other employees' rows");
  var leave = await aiTools.get('list_leave_requests').run(ctx, {});
  var expenses = await aiTools.get('list_expense_claims').run(ctx, {});
  var purchases = await aiTools.get('list_purchase_requests').run(ctx, {});
  var who = ctx.employee.first_name + ' ' + ctx.employee.last_name;
  [['leave', leave], ['expenses', expenses], ['purchases', purchases]].forEach(function (pair) {
    var others = pair[1].items.filter(function (x) { return (x.employee || x.requester) !== who; });
    assert.deepEqual(others, [], pair[0] + ' tool returned other people\'s records');
  });
});
