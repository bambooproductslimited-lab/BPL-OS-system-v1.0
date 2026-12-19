require('dotenv').config();

function required(name, fallback) {
  var v = process.env[name];
  if (v === undefined || v === '') {
    if (fallback !== undefined) return fallback;
    throw new Error('Missing required environment variable: ' + name);
  }
  return v;
}

// The test suite seeds its own data, and seed.js TRUNCATEs every table to do
// it. Pointing that at the development database would wipe whatever the
// developer was working on, so under NODE_ENV=test every connection is
// redirected to a sibling database with a _test suffix — created once by
// hand, since the app role deliberately has no CREATEDB right. This is what
// makes `npm test` repeatable: the suite is reseeded from scratch before
// every run, so run 2 starts from exactly the same state as run 1.
//
// Applies to DATABASE_URL and the discrete PG* vars alike, and only ever
// when NODE_ENV is exactly 'test' — production is 'production'.
var IS_TEST = process.env.NODE_ENV === 'test';

function testDatabaseUrl(url) {
  if (!url) return url;
  // Rewrite only the path segment; a database name can appear in the
  // password or host otherwise and a blind replace would corrupt it.
  return url.replace(/^(.*:\/\/[^/]+\/)([^/?#]+)(.*)$/, function (_, head, name, tail) {
    return head + (/_test$/.test(name) ? name : name + '_test') + tail;
  });
}

function testDatabaseName(name) {
  return /_test$/.test(name) ? name : name + '_test';
}

module.exports = {
  port: Number(process.env.PORT || 4000),
  nodeEnv: process.env.NODE_ENV || 'development',
  isTest: IS_TEST,
  databaseUrl: IS_TEST ? testDatabaseUrl(process.env.DATABASE_URL || null) : (process.env.DATABASE_URL || null),
  // Managed Postgres (Render, Railway, Neon, Supabase, ...) requires TLS and
  // typically presents a cert `pg` won't validate against a default CA
  // bundle; PGSSLMODE=require opts in without pinning a specific CA, fine
  // for these providers' own infra. Leave unset for a local/self-hosted DB.
  pgSsl: process.env.PGSSLMODE === 'require',
  pg: {
    host: process.env.PGHOST || 'localhost',
    port: Number(process.env.PGPORT || 5432),
    user: process.env.PGUSER || 'bamboo',
    password: process.env.PGPASSWORD || 'bamboo',
    database: IS_TEST ? testDatabaseName(process.env.PGDATABASE || 'bamboo_os') : (process.env.PGDATABASE || 'bamboo_os')
  },
  jwt: {
    // No insecure fallback here on purpose — a security review flagged that
    // a previous "dev-only-insecure-secret-change-me" default let the app
    // start (and silently sign forgeable session tokens for any user) even
    // in production if this env var was ever left unset. In test/development
    // a fixed fallback is fine (nothing real is at stake), but production
    // must refuse to boot rather than run with a secret anyone who's read
    // this source file already knows.
    secret: (process.env.NODE_ENV === 'production') ? required('JWT_SECRET') : required('JWT_SECRET', 'dev-only-insecure-secret-change-me'),
    expiresIn: process.env.JWT_EXPIRES_IN || '8h'
  },
  // HMAC key for kiosk.service.js's PIN hashing — see migration 0025's
  // comment for why a keyed hash rather than bcrypt. Never stored in the
  // database; a DB dump alone can't be used to reverse a PIN without it.
  // Same fail-fast-in-production reasoning as JWT_SECRET above.
  // Web Push signing keys. Optional: when unset, push.service.js generates
  // a pair on first use and keeps it in the database, so this needs no
  // setup. Set both to manage the pair yourself — and never change them on
  // a live deployment without expecting every subscribed device to go
  // quiet until it re-subscribes.
  vapidPublicKey: process.env.VAPID_PUBLIC_KEY || null,
  vapidPrivateKey: process.env.VAPID_PRIVATE_KEY || null,
  kioskPinPepper: (process.env.NODE_ENV === 'production') ? required('KIOSK_PIN_PEPPER') : required('KIOSK_PIN_PEPPER', 'dev-only-insecure-pepper-change-me'),
  corsOrigin: (process.env.CORS_ORIGIN || 'http://localhost:5173').split(',').map(function (s) { return s.trim(); }),
  // The restaurant till and kitchen screen also run as websites of their
  // own (frontend: npm run build:pos / build:kds); those addresses may call
  // the till's API (/api/pos) and nothing else. RESTAURANT_SITE_ORIGINS
  // replaces the list.
  restaurantSiteOrigins: (process.env.RESTAURANT_SITE_ORIGINS || 'https://pos.starbartema.com,https://kds.starbartema.com,https://delivery.starbartema.com,https://online.starbartema.com')
    .split(',').map(function (s) { return s.trim().replace(/\/+$/, ''); }).filter(Boolean),
  // The restaurants' reports website (frontend: npm run build:topitem), signed
  // in with a manager's PIN: it calls the till's API (/api/pos) like the
  // till. REPORT_SITE_ORIGINS replaces the list.
  reportSiteOrigins: (process.env.REPORT_SITE_ORIGINS || 'https://topitem2.starbartema.com,https://topitem2.bamboogarden.biz')
    .split(',').map(function (s) { return s.trim().replace(/\/+$/, ''); }).filter(Boolean),
  // The restaurants whose top items report the website shows to anyone with
  // its address, as the Square one is (restaurantTopItems publicReport):
  // their company codes. REPORT_PUBLIC_COMPANIES replaces the list.
  // The clock the top items report keeps days and weeks by: the Square
  // accounts' (New York time, not Ghana's), as their Square Top Items pages
  // do — so the till's figures for Square's sales are the same as theirs.
  reportTimeZone: (process.env.REPORT_TIME_ZONE || 'America/New_York').trim(),
  reportPublicCompanies: (process.env.REPORT_PUBLIC_COMPANIES || 'SBR,BGN').split(',').map(function (s) { return s.trim().toUpperCase(); }).filter(Boolean),
  // The restaurants whose kitchen screen opens with no code (restaurantPos.service.js openKds).
  kdsOpenCompanies: (process.env.KDS_OPEN_COMPANIES || 'SBR,BGN').split(',').map(function (s) { return s.trim().toUpperCase(); }).filter(Boolean),
  // The sales team's own app (frontend: npm run build:sales): Sales &
  // CRM alone, signed in with the person's OS account. It calls the OS's API
  // like the OS does (its account's permissions apply); links in emails and
  // shared documents still go to the OS's own address (corsOrigin).
  // SALES_SITE_URL replaces the address (a comma list for more than one).
  salesSiteOrigins: (process.env.SALES_SITE_URL || 'https://sales.oseitutu.com')
    .split(',').map(function (s) { return s.trim().replace(/\/+$/, ''); }).filter(Boolean),
  // Bamboo Products' own customer website (frontend: npm run build:bpl):
  // the online shop, booking a consultation or a site visit, a booking's
  // own page and an invoice's page to pay it. Links sent to customers from
  // the shop and the bookings point there; that address may call those
  // public pages' API and nothing else. BPL_SITE_URL replaces it.
  bplSiteUrl: (process.env.BPL_SITE_URL || 'https://online.bplghana.com').split(',')[0].trim().replace(/\/+$/, ''),
  bplSiteOrigins: (process.env.BPL_SITE_URL || 'https://online.bplghana.com')
    .split(',').map(function (s) { return s.trim().replace(/\/+$/, ''); }).filter(Boolean),
  // The delivery screen (riders' links point there) and the website
  // customers order on (restaurantDelivery / restaurantOnline services).
  deliverySiteUrl: (process.env.DELIVERY_SITE_URL || 'https://delivery.starbartema.com').replace(/\/+$/, ''),
  onlineSiteUrl: (process.env.ONLINE_SITE_URL || 'https://online.starbartema.com').replace(/\/+$/, ''),
  // The restaurant the ordering website opens on (frontend ONLINE_COMPANY);
  // any other restaurant's menu is that address with ?r=<its code>.
  onlineSiteCompany: (process.env.ONLINE_SITE_COMPANY || 'SBR').trim().toUpperCase(),
  // A restaurant with sites of its own (Bamboo Garden on bamboogarden.biz):
  // ONLINE_SITE_URL_<code> and DELIVERY_SITE_URL_<code>, by any of its codes
  // (restaurantOnline siteUrlFor). Without them, the shared sites above.
  restaurantSiteUrl: function (kind, codes) {
    var prefix = kind === 'delivery' ? 'DELIVERY_SITE_URL_' : 'ONLINE_SITE_URL_';
    for (var i = 0; i < codes.length; i++) {
      var v = (process.env[prefix + String(codes[i]).toUpperCase()] || '').trim().replace(/\/+$/, '');
      if (/^https?:\/\//.test(v)) return v;
    }
    return null;
  },
  // The maps on those sites: Google's own map (its Map Tiles API: streets,
  // places, satellite, traffic) with this key — a browser key, limited in
  // Google Cloud to those addresses and to that API. Without it, OpenStreetMap.
  googleMapsKey: (process.env.GOOGLE_MAPS_KEY || '').trim(),
  // The roads a delivery takes, with the traffic on them (Google's Routes
  // API), asked by the server: a server key of its own, limited in Google
  // Cloud to the Routes API. Without it, the maps draw the way as a curve.
  googleRoutesKey: (process.env.GOOGLE_ROUTES_KEY || '').trim(),
  // Where the OS itself is served, for links in emails the server sends on
  // its own (a customer's invoice link in a payment reminder). APP_URL, or
  // the first https address in CORS_ORIGIN.
  get appUrl() {
    var set = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
    if (set) return set;
    var list = this.corsOrigin.filter(function (o) { return /^https:\/\//.test(o); });
    return (list[0] || this.corsOrigin[0] || '').replace(/\/+$/, '');
  },
  bcryptRounds: Number(process.env.BCRYPT_ROUNDS || 12),
  // Where this backend is reached from outside — the Claude connector's
  // sign-in addresses are built from it (src/mcp/). Render sets
  // RENDER_EXTERNAL_URL itself; PUBLIC_URL overrides it (e.g. a custom domain).
  publicUrl: (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || ('http://localhost:' + (process.env.PORT || 4000))).trim().replace(/\/+$/, ''),
  ai: {
    // .trim() guards against a trailing newline/space from copy-pasting the
    // key into Render's environment UI — Anthropic rejects the key outright
    // (invalid x-api-key) rather than trimming it for you.
    apiKey: (process.env.ANTHROPIC_API_KEY || '').trim(),
    model: (process.env.ANTHROPIC_MODEL || '').trim() || 'claude-opus-5-5',
    // How hard the model thinks before answering — see src/ai/claude.js.
    effort: (process.env.ANTHROPIC_EFFORT || '').trim() || 'medium',
    baseUrl: process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com'
  },
  // Cloudflare R2 (S3-compatible) storage for real Documents uploads — see
  // src/lib/storage.js. All four must be set or uploads are refused with a
  // clear "not configured" error instead of a confusing SDK crash.
  r2: (function () {
    var accountId = process.env.R2_ACCOUNT_ID || '';
    var accessKeyId = process.env.R2_ACCESS_KEY_ID || '';
    var secretAccessKey = process.env.R2_SECRET_ACCESS_KEY || '';
    var bucket = process.env.R2_BUCKET || '';
    return {
      accountId: accountId, accessKeyId: accessKeyId, secretAccessKey: secretAccessKey, bucket: bucket,
      configured: !!(accountId && accessKeyId && secretAccessKey && bucket)
    };
  }()),
  // TikTok Login Kit + Content Posting API (see services/tiktokOAuth.service.js).
  // clientKey is not secret (it's sent to the browser as part of the
  // authorize URL, same as any OAuth client id); clientSecret never leaves
  // the server — it's only used server-side in the authorization-code and
  // refresh-token exchanges.
  tiktok: (function () {
    var clientKey = (process.env.TIKTOK_CLIENT_KEY || '').trim();
    var clientSecret = (process.env.TIKTOK_CLIENT_SECRET || '').trim();
    return {
      clientKey: clientKey,
      clientSecret: clientSecret,
      redirectUri: process.env.TIKTOK_REDIRECT_URI || 'https://bamboo-os-backend.onrender.com/api/marketing/oauth/tiktok/callback',
      configured: !!(clientKey && clientSecret)
    };
  }()),
  // Meta (Facebook + Instagram) Login — one app/one OAuth flow covers both,
  // since an Instagram professional account is only ever reachable via its
  // linked Facebook Page. appId is not secret (sent to the browser as part
  // of the authorize URL); appSecret never leaves the server — only used in
  // the code/long-lived-token exchanges in services/metaOAuth.service.js.
  meta: (function () {
    var appId = (process.env.META_APP_ID || '').trim();
    var appSecret = (process.env.META_APP_SECRET || '').trim();
    return {
      appId: appId,
      appSecret: appSecret,
      redirectUri: process.env.META_REDIRECT_URI || 'https://bamboo-os-backend.onrender.com/api/marketing/oauth/meta/callback',
      // The Embedded Signup configuration for WhatsApp (Facebook Login for
      // Business → Configurations), used by Integrations → WhatsApp. Not a
      // secret: it is sent to the browser to open Meta's sign-up window.
      waConfigId: (process.env.META_WA_CONFIG_ID || '').trim(),
      // Optional: a Facebook Login for Business configuration for the
      // Facebook/Instagram Connect button (Pages, Instagram, messages). When
      // set, the login asks with it instead of a list of permissions.
      pagesConfigId: (process.env.META_PAGES_CONFIG_ID || '').trim(),
      // The phrase Meta's Facebook/Instagram messages webhook is checked
      // with (routes/metaWebhook.routes.js) — WhatsApp's unless set apart.
      verifyToken: (process.env.META_VERIFY_TOKEN || process.env.WHATSAPP_VERIFY_TOKEN || '').trim(),
      configured: !!(appId && appSecret)
    };
  }()),
  // YouTube (Google OAuth) — clientId is not secret; clientSecret never
  // leaves the server, used only in services/youtubeOAuth.service.js's
  // code/refresh-token exchanges.
  youtube: (function () {
    var clientId = (process.env.YOUTUBE_CLIENT_ID || '').trim();
    var clientSecret = (process.env.YOUTUBE_CLIENT_SECRET || '').trim();
    return {
      clientId: clientId,
      clientSecret: clientSecret,
      redirectUri: process.env.YOUTUBE_REDIRECT_URI || 'https://bamboo-os-backend.onrender.com/api/marketing/oauth/youtube/callback',
      configured: !!(clientId && clientSecret)
    };
  }()),
  // Twitch — clientId is not secret; clientSecret never leaves the server,
  // used only in services/twitchOAuth.service.js's code/refresh-token
  // exchanges.
  twitch: (function () {
    var clientId = (process.env.TWITCH_CLIENT_ID || '').trim();
    var clientSecret = (process.env.TWITCH_CLIENT_SECRET || '').trim();
    return {
      clientId: clientId,
      clientSecret: clientSecret,
      redirectUri: process.env.TWITCH_REDIRECT_URI || 'https://bamboo-os-backend.onrender.com/api/marketing/oauth/twitch/callback',
      configured: !!(clientId && clientSecret)
    };
  }()),
  // WhatsApp Business Cloud API — unlike the other social platforms this
  // isn't a per-user OAuth redirect: a WhatsApp Business phone number and
  // its permanent access token are set up once in Meta Business Suite (as a
  // product under the same Meta app used for Facebook Login) and configured
  // here as server env vars, not a "Connect" button click. verifyToken is a
  // string *we* invent and paste into Meta's webhook config screen so
  // handleWebhookVerify can confirm the handshake request really came from
  // that config, not a secret Meta issues.
  whatsapp: (function () {
    var phoneNumberId = (process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim();
    var businessAccountId = (process.env.WHATSAPP_BUSINESS_ACCOUNT_ID || '').trim();
    var accessToken = (process.env.WHATSAPP_ACCESS_TOKEN || '').trim();
    var verifyToken = (process.env.WHATSAPP_VERIFY_TOKEN || '').trim();
    return {
      phoneNumberId: phoneNumberId,
      businessAccountId: businessAccountId,
      accessToken: accessToken,
      verifyToken: verifyToken,
      configured: !!(phoneNumberId && accessToken && verifyToken)
    };
  }()),
  // Text messages through mNotify (services/sms.service.js), paid for with
  // the company's mNotify SMS credit. The API key is from the mNotify
  // dashboard (API → API keys); the sender ID is the name texts come from,
  // up to 11 characters, and must already be approved by mNotify.
  sms: (function () {
    var apiKey = (process.env.MNOTIFY_API_KEY || '').trim();
    var senderId = (process.env.MNOTIFY_SENDER_ID || '').trim();
    return {
      provider: 'mnotify',
      apiKey: apiKey,
      senderId: senderId,
      baseUrl: (process.env.MNOTIFY_BASE_URL || 'https://api.mnotify.com').replace(/\/+$/, ''),
      get configured() { return !!(this.apiKey && this.senderId); }
    };
  }()),
  // Card and Mobile Money paid by the customer's phone (a QR code on the
  // till) or on the self-order kiosk, through Paystack (paystack.com): the
  // secret key from Paystack's Settings → API Keys & Webhooks (live or
  // test), set on the server only. Paystack asks for an email with each
  // payment: PAYSTACK_EMAIL, the restaurant's (else payments@ the ordering
  // website's domain). Its webhook URL is <the API>/api/pos/paystack/webhook.
  paystack: (function () {
    var secretKey = (process.env.PAYSTACK_SECRET_KEY || '').trim();
    return {
      secretKey: secretKey,
      email: (process.env.PAYSTACK_EMAIL || '').trim(),
      baseUrl: (process.env.PAYSTACK_BASE_URL || 'https://api.paystack.co').replace(/\/+$/, ''),
      get configured() { return !!this.secretKey; }
    };
  }()),
  // Bamboo Products' own invoices paid online from their link
  // (invoicePay.service.js), by card or Mobile Money, through BPL's own
  // Paystack account — not the restaurants' (PAYSTACK_SECRET_KEY), so the
  // money lands in the right company's account. PAYSTACK_BPL_SECRET_KEY from
  // that account's Settings → API Keys & Webhooks; PAYSTACK_BPL_EMAIL the
  // email Paystack asks for when the customer has none. Its webhook URL is
  // <the API>/api/share/paystack/webhook.
  paystackBpl: (function () {
    var secretKey = (process.env.PAYSTACK_BPL_SECRET_KEY || '').trim();
    return {
      secretKey: secretKey,
      email: (process.env.PAYSTACK_BPL_EMAIL || '').trim(),
      baseUrl: (process.env.PAYSTACK_BASE_URL || 'https://api.paystack.co').replace(/\/+$/, ''),
      get configured() { return !!this.secretKey; }
    };
  }()),
  // Voice and video calls (services/calls.service.js) go through LiveKit, a
  // calling service: LiveKit Cloud (livekit.io, a free tier) or a LiveKit
  // server of our own. From the project's Settings → Keys: the WebSocket URL
  // (wss://….livekit.cloud), an API key and its secret. The OS signs each
  // caller's short-lived pass itself; the secret never leaves the server.
  livekit: (function () {
    var url = (process.env.LIVEKIT_URL || '').trim().replace(/\/+$/, '');
    var apiKey = (process.env.LIVEKIT_API_KEY || '').trim();
    var apiSecret = (process.env.LIVEKIT_API_SECRET || '').trim();
    return {
      url: url, apiKey: apiKey, apiSecret: apiSecret,
      get configured() { return !!(this.url && this.apiKey && this.apiSecret); }
    };
  }()),
  // The CRM's email inbox (services/crmEmail.service.js): the sales
  // mailbox it reads over IMAP, so customers' emails land on their CRM
  // profiles. Gmail or Google Workspace: imap.gmail.com with an app password
  // (Google account → Security → App passwords); Hostinger: imap.hostinger.com.
  // CRM_IMAP_SENT is the sent-mail folder, so replies written in the mail app
  // are kept too ("[Gmail]/Sent Mail" on Gmail, "Sent" or "INBOX.Sent"
  // elsewhere). Without CRM_IMAP_USER and CRM_IMAP_PASS nothing is read.
  crmImap: (function () {
    var port = Number(process.env.CRM_IMAP_PORT || 993);
    return {
      host: (process.env.CRM_IMAP_HOST || '').trim() || 'imap.gmail.com',
      port: port,
      secure: process.env.CRM_IMAP_SECURE ? process.env.CRM_IMAP_SECURE === 'true' : port === 993,
      user: (process.env.CRM_IMAP_USER || '').trim(),
      pass: process.env.CRM_IMAP_PASS || '',
      inbox: (process.env.CRM_IMAP_INBOX || '').trim() || 'INBOX',
      sent: (process.env.CRM_IMAP_SENT || '').trim(),
      get configured() { return !!(this.user && this.pass); }
    };
  })(),

  // Outgoing email over SMTP (services/mail.service.js) — two-step sign-in
  // codes by email. Any mailbox the company already has works: Hostinger
  // email (smtp.hostinger.com, port 465), Google Workspace or Gmail with an
  // app password (smtp.gmail.com, 465), and so on. MAIL_FROM is the address
  // the codes come from; it defaults to SMTP_USER.
  mail: (function () {
    var host = (process.env.SMTP_HOST || '').trim();
    var user = (process.env.SMTP_USER || '').trim();
    var pass = process.env.SMTP_PASS || '';
    var port = Number(process.env.SMTP_PORT || 465);
    return {
      host: host,
      port: port,
      // 465 is TLS from the first byte; 587 upgrades with STARTTLS.
      secure: process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : port === 465,
      user: user,
      pass: pass,
      from: (process.env.MAIL_FROM || '').trim() || (user ? 'Bamboo OS <' + user + '>' : ''),
      get configured() { return !!(this.host && this.user && this.pass); }
    };
  }()),
  // Google Drive (services/googleDrive.service.js) — "Import from Google
  // Drive" on Products & inventory reads the Finish Inventory sheets
  // straight from Drive. Server to server with a Google Cloud service
  // account, like the Website analytics below: the sheets (or their folder)
  // are shared with the service account's email as Viewer. Easiest is
  // GOOGLE_SERVICE_ACCOUNT_JSON — the whole JSON key file pasted in; the
  // email and key can also be given separately, and the Website analytics
  // service account is used if neither is set.
  googleDrive: (function () {
    var fromJson = {};
    var raw = (process.env.GOOGLE_SERVICE_ACCOUNT_JSON || '').trim();
    if (raw) {
      try { fromJson = JSON.parse(raw); } catch (e) { fromJson = { invalid: true }; }
    }
    var email = (fromJson.client_email || process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL || process.env.GA4_SERVICE_ACCOUNT_EMAIL || '').trim();
    var key = (fromJson.private_key || process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY || process.env.GA4_SERVICE_ACCOUNT_PRIVATE_KEY || '').trim().replace(/\\n/g, '\n');
    return {
      serviceAccountEmail: email,
      privateKey: key,
      jsonInvalid: !!fromJson.invalid,
      tokenUrl: process.env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token',
      apiBase: (process.env.GOOGLE_DRIVE_API_BASE || 'https://www.googleapis.com').replace(/\/+$/, ''),
      get configured() { return !!(this.serviceAccountEmail && this.privateKey); }
    };
  }()),
  // Website analytics (GA4 Data API) — a service account granted Viewer
  // access on the GA4 property, authenticated server-to-server via a
  // signed JWT (see services/googleAnalytics.service.js), not a per-user
  // OAuth redirect either. privateKey commonly arrives from a hosting
  // panel's env var UI with literal "\n" sequences instead of real
  // newlines (copy-pasting a multi-line PEM into a single-line field) —
  // normalized back to real newlines here so crypto.createSign() accepts it.
  website: (function () {
    var propertyId = (process.env.GA4_PROPERTY_ID || '').trim();
    var serviceAccountEmail = (process.env.GA4_SERVICE_ACCOUNT_EMAIL || '').trim();
    var privateKey = (process.env.GA4_SERVICE_ACCOUNT_PRIVATE_KEY || '').trim().replace(/\\n/g, '\n');
    return {
      propertyId: propertyId,
      serviceAccountEmail: serviceAccountEmail,
      privateKey: privateKey,
      configured: !!(propertyId && serviceAccountEmail && privateKey),
      // Each company's own website (social tracker, per company): Bamboo
      // Products' is GA4_PROPERTY_ID; any other company's is
      // GA4_PROPERTY_ID_<its company code> (GA4_PROPERTY_ID_SB …) — read
      // with the same service account, which needs Viewer access on each.
      forCompanyCode: function (code) {
        var id = code === 'BPL' ? this.propertyId : (process.env['GA4_PROPERTY_ID_' + code] || '').trim();
        return { propertyId: id, configured: !!(id && this.serviceAccountEmail && this.privateKey) };
      }
    };
  }()),
  // Square (POS/payments platform) — a one-time historical data import only
  // (services/squareImport.service.js), not a live sync. A single Production
  // Access Token for the seller's own account is enough: no OAuth
  // app/client-secret dance, since we're not acting on behalf of other
  // Square sellers.
  square: (function () {
    var accessToken = (process.env.SQUARE_ACCESS_TOKEN || '').trim();
    return {
      accessToken: accessToken,
      baseUrl: process.env.SQUARE_API_BASE_URL || 'https://connect.squareup.com',
      configured: !!accessToken
    };
  }()),
  // Restaurant module, Phase 4: each restaurant's Square data, keyed by the
  // business's companies.code column (SQUARE_ACCESS_TOKEN_SBR,
  // SQUARE_ACCESS_TOKEN_BGN, ...) so a future third restaurant needs only a
  // new env var, no code change — same "scoped by company_id" pattern the
  // rest of the restaurant module already uses.
  //
  // Two real-world shapes both need to work here: a restaurant with its own
  // separate Square merchant account (its own token is enough — nothing
  // else to filter, since everything the token can see belongs to that one
  // restaurant), and — as turned out to be the actual case for Star Bar
  // Restaurant / Bamboo Garden — two restaurants that are just two
  // *locations* under one shared Square merchant account. For the latter,
  // SQUARE_ACCESS_TOKEN_SBR and SQUARE_ACCESS_TOKEN_BGN can be set to the
  // same token, with SQUARE_LOCATION_ID_<code> added to say which Square
  // location that company's import should be restricted to — the importer
  // uses it both to scope orders/search's location_ids and to filter which
  // catalog items count as that restaurant's menu (see
  // restaurantSquareImport.service.js's itemPresentAtLocation).
  restaurantSquare: (function () {
    var baseUrl = process.env.SQUARE_API_BASE_URL || 'https://connect.squareup.com';
    return {
      forCompanyCode: function (code) {
        var accessToken = (process.env['SQUARE_ACCESS_TOKEN_' + code] || '').trim();
        var locationId = (process.env['SQUARE_LOCATION_ID_' + code] || '').trim();
        return { accessToken: accessToken, baseUrl: baseUrl, configured: !!accessToken, locationId: locationId || null };
      }
    };
  }()),
  // TimeStation (time & attendance) employee sync — services/timestation.service.js.
  // A single API key authenticates as HTTP Basic Auth username with no
  // password (per TimeStation's own API v1.2 docs). One-way pull only: we
  // never write anything back to TimeStation.
  timestation: (function () {
    var apiKey = (process.env.TIMESTATION_API_KEY || '').trim();
    return {
      apiKey: apiKey,
      baseUrl: process.env.TIMESTATION_API_BASE_URL || 'https://api.mytimestation.com/v1.2',
      configured: !!apiKey
    };
  }())
};
