# Standalone restaurant POS from this codebase (e.g. Royal Sports Bar)

This file is for the session that will build a separate till, kitchen
screen, delivery screen and ordering website for a new restaurant. That
system gets its own backend and its own empty database, and is not part of
Bamboo OS. Everything below comes from this repository and its hosting as
of 3 December 2026. It holds no passwords, keys, tokens or connection
strings: those live only in Render's environment settings and the
Hostinger account.

Where this file says "reconstructed", the original Star Bar / Bamboo
Garden setup was done in earlier sessions whose notes are not in this
repository. The steps are then read back from the code and from the
hosting as it stands now.

---

## 1. Source code

| | |
|---|---|
| GitHub repository | `bambooproductslimited-lab/BPL-OS-system-v1.0` (private) — https://github.com/bambooproductslimited-lab/BPL-OS-system-v1.0 |
| Branch in use | `claude/bamboo-backend-api-flwxej`. Render deploys from it, and every push redeploys the backend. |
| Where it is checked out | A Claude Code cloud container (not a personal computer), at `/home/user/BPL-OS-system-v1.0`. The GitHub repository is the copy to start from. |
| Live backend | `https://bamboo-os-backend.onrender.com` (API under `/api`) |
| Live OS (staff web app) | `https://oseitutu.com` (Hostinger) |

For a fully separate system, copy the repository into a new one (GitHub
"Use this template", or clone and push to a new repo) and work there. Do
not branch inside this repository: Render redeploys the live backend from
it.

Top-level layout (two levels, without `node_modules` and build output):

```
DEPLOYMENT.md            how the OS itself was deployed (Render + Hostinger)
render.yaml              Render Blueprint: backend web service + Postgres
STANDALONE_RESTAURANT.md this file
backend/
  .env.example  README.md  package.json  package-lock.json
  assets/                 fonts/images used by server-made PDFs
  src/                    the API (see section 2)
  test/                   node:test suites (npm test)
frontend/
  .env.example  .env.production  .oxlintrc.json  README.md
  package.json  package-lock.json  vite.config.js
  index.html              the OS
  kiosk.html myjobs.html staff.html pos.html   other OS entry shells
  pos-site.html kds-site.html delivery-site.html online-site.html
                          the four restaurant sites' shells
  bpl-site.html sales-site.html                 other separate sites
  public/                 static files (icons, logos, service workers)
  src/                    React app (pages/, components/, lib/, sites/ …)
  tools/                  build-site.mjs, hub-downloads.mjs, i18n-audit.mjs …
tools/
  print-hub/              the "Bamboo print hub" (Node program for the
                          restaurant's network printers)
scripts/
  verify-deploy.sh
design_handoff_bamboo_company_os/   the original design prototype (not built)
```

---

## 2. Backend

**Stack.** Node.js and Express in CommonJS JavaScript, with Postgres
through `pg`. Package name `bamboo-os-backend`, `engines.node >= 20`.

- Entry point: `backend/src/server.js` (`npm start` runs `node src/server.js`). The Express app is set up in `backend/src/app.js`.
- Settings: `backend/src/config.js` reads every environment variable, through `dotenv` when run locally.
- Routes are in `backend/src/routes/*.routes.js` and logic in `backend/src/services/*.service.js`. The restaurant code is `restaurant*.service.js` (about 60 files), with the routes `restaurantPos.routes.js`, `restaurantDelivery.routes.js`, `restaurantFront.routes.js`, `restaurantCrm.routes.js`, `restaurantInbox.routes.js` and `restaurant.routes.js`.

**Database.** PostgreSQL on Render: database `bamboo-os-db`, database name
`bamboo_os`, user `bamboo`, plan `basic-256mb` (render.yaml). The free
plan is avoided because Render deletes free databases after 30 days.

**Creating the schema on an empty database.**
- `backend/src/db/migrations/` holds the migrations as SQL pairs `NNNN_name.up.sql` / `NNNN_name.down.sql`. There are 236 of them today, `0001_extensions` to `0236_pay_sales_share_until`.
- `backend/src/db/migrate.js` applies them in order and records each one in the table `schema_migrations`.
- `backend/src/db/bootstrap.js` is safe on a real database: it never deletes anything. It adds the permission list and the 12 roles (`backend/src/db/referenceData.js`), the default settings row, the standard leave types and an `ADM` department. It creates one administrator from `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_FIRST_NAME` and `ADMIN_LAST_NAME`, but only while no active administrator exists.
- `backend/src/db/seed.js` empties every table and fills it with demo data. Use it only on a local database, never a real one.

Commands, run in `backend/`:
```
npm install
npm run migrate        # node src/db/migrate.js up
npm run bootstrap      # node src/db/bootstrap.js  (needs the ADMIN_* variables the first time)
npm start              # node src/server.js (PORT, default 4000)
npm run migrate:status # list applied / pending
```
Tests (`npm test`) use a separate database named `<name>_test`, which has
to exist. The `pretest` step builds it again from scratch.

**Only Royal Sports Bar in the new database.** On their own, migrations
`0032` and `0056` put two companies into every new database: `BPL`
(Bamboo Products Limited) and `PKI` (Poki). Bootstrap also puts the
administrator's `ADM` department in `BPL`. To start with the one
restaurant and nothing else, set **`ONLY_COMPANY_CODE`** (for example
`RSB`) and **`ONLY_COMPANY_NAME`** (`Royal Sports Bar`) before the first
deploy. Bootstrap (`backend/src/db/onlyCompany.js`) then does this:
- `BPL`'s row becomes Royal Sports Bar, so the `ADM` department and the administrator belong to it.
- Poki is removed.
- Bamboo Products' social-channel placeholders are removed.
- The settings take the restaurant's name: company name, short name = the code, the one site instead of "Tema Plant, Accra Office", and the name in the documents' terms.

It acts only on a database not yet in use: no company but BPL and PKI,
at most one employee, and no customers, quotations, invoices, menu items
or till sales. Otherwise it changes nothing and says why in the deploy
log. Later deploys see the company is there and skip.

Checked on an empty database: after `npm run migrate` and
`npm run bootstrap` with `RSB` / `Royal Sports Bar`, the companies
table holds `RSB | Royal Sports Bar` alone. The admin app's screens load
with no server errors, and the till signs in as Royal Sports Bar, shows
the menu, opens a drawer and takes a sale. Screens outside Poki's own
work without a Poki company (`poki.service.js` `pokiCompanyIdOrNone`).

**Environment variables** (names only; Render dashboard → Environment):

Needed for the till, kitchen screen, delivery screen and ordering website:

| Name | What it is for |
|---|---|
| `NODE_ENV` | `production` on Render. |
| `PORT` | Set by Render. Defaults to 4000 locally. |
| `DATABASE_URL` | Postgres connection string (render.yaml fills it from the database). Locally, `PGHOST`/`PGPORT`/`PGUSER`/`PGPASSWORD`/`PGDATABASE` work instead. |
| `PGSSLMODE` | `require` on Render. |
| `JWT_SECRET` | Signs every sign-in token, including till and kitchen-screen PIN sessions. Required in production. Render generates it. |
| `JWT_EXPIRES_IN` | OS sign-in lifetime (`8h`). |
| `KIOSK_PIN_PEPPER` | Secret mixed into staff PIN hashes (`backend/src/lib/pinAuth.js`). Required in production; generated. Changing it later makes every stored PIN stop working. |
| `BCRYPT_ROUNDS` | Password hashing cost (`12`). |
| `CORS_ORIGIN` | Comma list of the admin web app's own addresses, allowed to call the whole API. |
| `RESTAURANT_SITE_ORIGINS` | Comma list of the four sites' addresses (`https://pos.…,https://kds.…,https://delivery.…,https://online.…`). These may call the till API and nothing else. The default in `config.js` is the four starbartema.com addresses. |
| `DELIVERY_SITE_URL`, `ONLINE_SITE_URL` | Base addresses used in riders' links, order-tracking links, receipt and table QR links. Defaults: `https://delivery.starbartema.com`, `https://online.starbartema.com`. |
| `ONLINE_SITE_COMPANY` | The restaurant code the ordering website opens on (default `SBR`). |
| `ONLINE_SITE_URL_<CODE>`, `DELIVERY_SITE_URL_<CODE>` | Per-restaurant addresses when a restaurant has its own domain (how Bamboo Garden gets bamboogarden.biz while Star Bar uses the defaults). |
| `APP_URL` | The admin web app's address, for links in emails. Defaults to the first https entry of `CORS_ORIGIN`. |
| `PUBLIC_URL` | The backend's own public address. Render sets `RENDER_EXTERNAL_URL` itself. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_FIRST_NAME`, `ADMIN_LAST_NAME` | First administrator, read only by `npm run bootstrap` on an empty database. |
| `ONLY_COMPANY_CODE`, `ONLY_COMPANY_NAME` | The one company of a new database (for example `RSB`, `Royal Sports Bar`): replaces Bamboo Products and Poki on the first deploy (above). Leave them set; later deploys skip. |

Optional, for one feature each:

| Name | Feature |
|---|---|
| `PAYSTACK_SECRET_KEY`, `PAYSTACK_EMAIL`, `PAYSTACK_BASE_URL` | Card and Mobile Money on the customer's phone: website orders, table QR, self-order kiosk, "Pay by phone" on the till. |
| `GOOGLE_MAPS_KEY` | Google map tiles on the delivery and ordering sites (otherwise OpenStreetMap). |
| `GOOGLE_ROUTES_KEY` | Road routes with traffic for deliveries (otherwise a straight curve). |
| `MNOTIFY_API_KEY`, `MNOTIFY_SENDER_ID`, `MNOTIFY_BASE_URL` | Text messages: order and delivery updates, campaigns, sign-in codes. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` | Email: close-the-day report, receipts, campaigns, sign-in codes. |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | Web push notifications. |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` | File storage on Cloudflare R2. Without it, files are kept in the database (photos work; files over 15 MB are refused). |
| `SQUARE_ACCESS_TOKEN`, `SQUARE_ACCESS_TOKEN_<CODE>`, `SQUARE_LOCATION_ID_<CODE>`, `SQUARE_API_BASE_URL` | Importing a menu and sales history from Square (`restaurantSquareImport.service.js`), per restaurant code. |

OS-only. A standalone POS does not need these:
`ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL`, `ANTHROPIC_EFFORT`,
`ANTHROPIC_BASE_URL` (AI assistant);
`TIMESTATION_API_KEY`, `TIMESTATION_API_BASE_URL`;
`GOOGLE_SERVICE_ACCOUNT_JSON`, `GOOGLE_SERVICE_ACCOUNT_EMAIL`,
`GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY`, `GOOGLE_DRIVE_API_BASE`,
`GOOGLE_TOKEN_URL`; `GA4_PROPERTY_ID`, `GA4_PROPERTY_ID_<CODE>`,
`GA4_SERVICE_ACCOUNT_EMAIL`, `GA4_SERVICE_ACCOUNT_PRIVATE_KEY`;
`META_APP_ID`, `META_APP_SECRET`, `META_REDIRECT_URI`,
`META_WA_CONFIG_ID`, `META_PAGES_CONFIG_ID`, `META_VERIFY_TOKEN`;
`WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_BUSINESS_ACCOUNT_ID`,
`WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_VERIFY_TOKEN`;
`TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`, `TIKTOK_REDIRECT_URI`;
`YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET`, `YOUTUBE_REDIRECT_URI`;
`TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET`, `TWITCH_REDIRECT_URI`;
`LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`;
`CRM_IMAP_HOST`, `CRM_IMAP_PORT`, `CRM_IMAP_SECURE`, `CRM_IMAP_USER`,
`CRM_IMAP_PASS`, `CRM_IMAP_INBOX`, `CRM_IMAP_SENT`,
`CRM_INTEREST_PER_HOUR`; `PAYSTACK_BPL_SECRET_KEY`, `PAYSTACK_BPL_EMAIL`;
`BPL_SITE_URL`, `SALES_SITE_URL`.

**Render deployment.** The live service was created from `render.yaml` at
the repository root (Render → New → Blueprint):

```yaml
databases:
  - name: bamboo-os-db
    databaseName: bamboo_os
    user: bamboo
    plan: basic-256mb
services:
  - type: web
    name: bamboo-os-backend
    runtime: node
    plan: starter
    rootDir: backend
    buildCommand: npm install && npm run migrate && npm run bootstrap
    startCommand: npm start
    envVars:   # NODE_ENV, DATABASE_URL (fromDatabase), PGSSLMODE, JWT_SECRET and
               # KIOSK_PIN_PEPPER (generateValue), the rest sync: false — set in the dashboard
```

Every deploy runs the new migrations and then bootstrap, which changes
nothing once set up. For the new system, give the database and service
new names (for example `royal-pos-db`, `royal-pos-backend`) in a copy of
render.yaml, in the new repository, on a Render account the restaurant
owns or pays for. Add `ONLY_COMPANY_CODE` and `ONLY_COMPANY_NAME` to its
`envVars` (`sync: false`, set in the dashboard, or as fixed `value:`s).

**Companies, codes and keeping restaurants apart.**
- A restaurant is a row in `companies` (`code`, `name`, `status`). Staff belong to it through `employees.department_id` → `departments.company_id`.
- Companies are created in the admin app's **Companies** screen (`backend/src/services/companies.service.js`: `save` inserts `(name, code, status 'active')`). Star Bar is `SBR` and Bamboo Garden is `BGN`. Those rows were created on the live database, not by code. For the standalone system, the company comes from `ONLY_COMPANY_CODE` / `ONLY_COMPANY_NAME` instead.
- The other codes in the frontend (`SB`, `BG`, `BG1`) are older or alias codes for the same restaurants. `backend/src/services/marketingChannels.js` treats them as one restaurant:
  ```js
  { code: 'SBR', codes: ['SBR', 'SB'], name: /star\s*bar/i, channels: RESTAURANT_CHANNELS },
  { code: 'BGN', codes: ['BGN', 'BG1', 'BG'], name: /bamboo\s*garden/i, channels: RESTAURANT_CHANNELS }
  ```
- Every `restaurant_*` table (79 of them) has a `company_id` column.
- On the till and the kitchen screen, the staff PIN decides which restaurant: `POST /api/pos/login` finds `employees.kiosk_pin_hash`, takes the person's department → company, and puts `posCompanyId` in the till token. Every till call is then scoped to that company (`backend/src/services/restaurantPos.service.js` `login`).
- The till's settings (roles, ways of paying, receipts, printers…) are one row per company in `restaurant_till_settings`.
- The ordering website picks the restaurant from `?r=<code>`, else the code it was built with.
- A kitchen screen is also paired to one restaurant (`restaurantKdsScreens.service.js`).

**First admin on an empty database.** Set the four `ADMIN_*` variables,
and `ONLY_COMPANY_CODE` / `ONLY_COMPANY_NAME`, before the first deploy.
`npm run bootstrap` (part of the build command) creates the one company
and that administrator once. That person signs in to the admin web app
and adds departments, staff and PINs; the company is already there. After
that the `ADMIN_PASSWORD` variable can be cleared.

---

## 3. Frontend sites

**Toolchain.** React 19 and Vite 8, built with `vite build`.
- Node: no `.nvmrc`. The backend asks for Node ≥ 20; builds here ran on Node v22.23.4.
- Package manager: npm (v10.9.9 here). `package-lock.json` is committed in both `backend/` and `frontend/`.
- Install: `cd frontend && npm install` (`npm ci` also works).
- Lint: `npm run lint` (oxlint).

**API address.** Set in `frontend/.env.production`:
```
VITE_API_URL=https://bamboo-os-backend.onrender.com/api
```
(`frontend/src/api/client.js` reads `import.meta.env.VITE_API_URL`.) For
the new system, point it at the new backend before building.

**How `frontend/tools/build-site.mjs` works.**
1. It takes the site name (`pos`, `kds`, `delivery`, `online`) and the brand (`BRAND`, default `starbar`).
2. It sets `VITE_SITE=<site>`. `vite.config.js` then builds only `<site>-site.html` (entry `src/sites/<site>.jsx`) with `publicDir: false`, into `SITE_OUT`.
3. It renames `<site>-site.html` to `index.html`. For brands other than Star Bar, it replaces "Star Bar Restaurant", "Star Bar" and `#0b1220` in that page with the brand's full name, name and colour.
4. It copies the icons (`pos-icon-192.png`, `pos-icon-512.png`, `pos-icon-512-maskable.png`, `pos-apple-touch-icon.png`), the `restaurant-logos/` folder, and `pos-sw.js` (pos) or `kds-sw.js` (kds) from `public/`. For pos it also adds the print-hub downloads (`tools/hub-downloads.mjs`, which builds them with `tools/print-hub/build.sh` if missing).
5. It writes `manifest.webmanifest`, `robots.txt` (only the online site may be indexed) and an `.htaccess`. The `.htaccess` sends every path to `index.html`, sets the security headers and a Content-Security-Policy that allows the API origin from `.env.production`, plus the map tiles and the print hub (`https://*:9443`) where needed.

Its brand list, which a new restaurant is added to:
```js
const BRANDS = {
  starbar: { name: 'Star Bar', full: 'Star Bar Restaurant', domain: 'starbartema.com', company: 'SBR', color: '#0b1220' },
  bamboogarden: { name: 'Bamboo Garden', full: 'Bamboo Garden', domain: 'bamboogarden.biz', company: 'BGN', color: '#0b1a12' }
};
```
Each site gets `https://<site>.<domain>` addresses for the kitchen-screen
and delivery links. `KDS_URL`, `DELIVERY_URL`, `ONLINE_COMPANY` and
`MAP_TILES` override them.

Build commands, run in `frontend/`:
```
# Star Bar (the default brand) → dist-pos/, dist-kds/, dist-delivery/, dist-online/
npm run build:pos          # = node tools/build-site.mjs pos
npm run build:kds
npm run build:delivery
npm run build:online

# Bamboo Garden → dist-bamboogarden-pos/, -kds/, -delivery/, -online/
BRAND=bamboogarden node tools/build-site.mjs pos
BRAND=bamboogarden node tools/build-site.mjs kds
BRAND=bamboogarden node tools/build-site.mjs delivery
BRAND=bamboogarden node tools/build-site.mjs online
# or all four:  npm run build:bamboogarden

# A new brand, once added to BRANDS (e.g. royalsports):
BRAND=royalsports node tools/build-site.mjs pos      # → dist-royalsports-pos/
BRAND=royalsports node tools/build-site.mjs kds
BRAND=royalsports node tools/build-site.mjs delivery
BRAND=royalsports node tools/build-site.mjs online
```
The admin web app (the OS itself) is built with `npm run build` into
`frontend/dist/`.

**Every place where Star Bar or Bamboo Garden is hardcoded** (frontend
and backend):

| File | What |
|---|---|
| `frontend/tools/build-site.mjs` | `BRANDS` (name, full name, domain, company code, colour); the Star Bar names and colour replaced in `index.html`. |
| `frontend/pos-site.html`, `kds-site.html`, `delivery-site.html`, `online-site.html` | `<title>` "Star Bar POS" / "Star Bar Kitchen" / "Star Bar Delivery" / "Star Bar · Order online"; the online page's description and `apple-mobile-web-app-title` "Star Bar"; `theme-color #0b1220` (replaced at build for other brands). |
| `frontend/src/lib/restaurantLogos.js` | The logo map, quoted below. |
| `frontend/public/restaurant-logos/star-bar.png`, `bamboo-garden.png` | The two logos. |
| `frontend/src/pages/RestaurantPosPage.jsx:1803`, `frontend/src/pages/KdsPage.jsx:549`, `frontend/src/pages/delivery/DeliveryApp.jsx:84` | `['SBR', 'BGN'].map(... restaurantLogoUrl ...)`: both logos on the PIN screens. |
| `frontend/src/pages/online/OnlineSite.jsx:23` | `const HOME_CODE = import.meta.env.VITE_ONLINE_COMPANY \|\| 'SBR';` |
| `frontend/src/pages/RestaurantPosPage.css:48-49` | `.pos-shell[data-brand='SBR'] { --pos-a: #ef4444; --pos-b: #f97316; }` and the same for `'BGN'` (`#16a34a`, `#a3e635`). |
| `frontend/src/pages/KdsPage.css:30-31` | `.kds[data-brand='SBR']` / `'BGN'` colours. |
| `frontend/src/pages/online/online.css:11` | `.on-shell[data-brand='BGN'], [data-brand='BG1'], [data-brand='BG']` greens (Star Bar uses the defaults). |
| `frontend/src/pages/ReadyBoard.css:6` | `.rb[data-brand='BGN'], [data-brand='BG1'], [data-brand='BG'] { --rb-a: #65a30d; }` |
| `frontend/src/styles/glass.css:74-90` | Glass theme colours per brand (`SBR` warm, `BGN`/`BG1`/`BG` green). |
| `frontend/src/lib/thermalPrinter.js:522` | Test-print QR code points to `https://starbartema.com`. |
| `frontend/public/pos-icon-*.png`, `pos-apple-touch-icon.png` | App icons (shared by both brands today). |
| `backend/src/config.js` | Defaults: `RESTAURANT_SITE_ORIGINS` (four starbartema.com sites), `DELIVERY_SITE_URL`, `ONLINE_SITE_URL` (starbartema.com), `ONLINE_SITE_COMPANY` (`SBR`). |
| `backend/src/services/marketingChannels.js:47-48` | `TRACKED` restaurants and their alias codes (used by `restaurantOnline.service.js` `aliasesOf`). |
| `tools/print-hub/*` and `frontend/src/pages/till/PrintersTab.jsx:222,238` | The print hub is named "Bamboo print hub" (`bamboo-print-hub.js`, `bamboo-print-hub-windows.zip`, `bamboo-print-hub.zip`). |

Comments that mention Star Bar or Bamboo Garden (no behaviour) are left
out of this list. Most say "e.g. online.starbartema.com".

`frontend/src/lib/restaurantLogos.js` in full:
```js
var LOGO_BY_COMPANY_CODE = {
  SB: '/restaurant-logos/star-bar.png',
  SBR: '/restaurant-logos/star-bar.png',
  BG: '/restaurant-logos/bamboo-garden.png',
  BG1: '/restaurant-logos/bamboo-garden.png',
  BGN: '/restaurant-logos/bamboo-garden.png'
};
export function restaurantLogoUrl(companyCode) {
  return LOGO_BY_COMPANY_CODE[companyCode] || null;
}
```

**Hosting.** All eight live sites are static files on Hostinger shared
hosting, served through Hostinger's CDN:
- Account username: `u344960516`.
- `starbartema.com` and `bamboogarden.biz` are addon domains on that account.
- Each site is a Hostinger subdomain of its addon domain, with its own folder:

| Address | Folder on the hosting |
|---|---|
| pos.starbartema.com | `/home/u344960516/domains/starbartema.com/public_html/app/pos` |
| kds.starbartema.com | `…/starbartema.com/public_html/app/kds` |
| delivery.starbartema.com | `…/starbartema.com/public_html/app/delivery` |
| online.starbartema.com | `…/starbartema.com/public_html/app/online` |
| pos.bamboogarden.biz | `/home/u344960516/domains/bamboogarden.biz/public_html/app/pos` |
| kds.bamboogarden.biz | `…/bamboogarden.biz/public_html/app/kds` |
| delivery.bamboogarden.biz | `…/bamboogarden.biz/public_html/app/delivery` |
| online.bamboogarden.biz | `…/bamboogarden.biz/public_html/app/online` |

The same addon domains have other subdomains (`menu`, `thai`, `discount`,
`iou`, `topitem`, `morning`, `afternoon`, `japan`). Those are other pages,
not part of the four sites.

To add a subdomain: hPanel → Domains → Subdomains, pick the domain, type
the prefix and set the folder to `public_html/app/<prefix>`. Hostinger
issues the SSL certificate. Through the Hostinger API ("My Hostinger Acc"
connector) the same is `hosting_websites_add-domain`, and
`hosting_websites_list-domains` shows the result.

**Uploading.** Either hPanel → File Manager (upload the contents of each
`dist-…` folder, including `.htaccess`, into its folder), or the Hostinger
API's TUS upload, which is how this session uploads the OS:

1. `hosting_files_generate-upload-url` with `{ username: "u344960516", domain: "<the addon domain>" }`. It returns an upload URL ending in `…/api/tus/public_html`, plus two auth values. Keep those values in files only, never in chat or the repository.
2. For each file: `POST <url>/<path inside public_html>?override=true` with headers `X-Auth`, `X-Auth-Rest`, `Tus-Resumable: 1.0.0`, `Upload-Length: <size>`, `Upload-Offset: 0` (expects 201). Then `PATCH` the same URL with `Content-Type: application/offset+octet-stream`, `Upload-Offset: 0` and the file as the body. The response's `Upload-Offset` must equal the size.
3. For a subdomain site, the path inside `public_html` is `app/<sub>/…`, for example `app/pos/index.html` and `app/pos/assets/…`.
4. Upload the new `assets/` first, then `index.html` last, so the live page never points at files that aren't there yet.
5. Run `hosting_cache_clear { domain, scope: "cdn" }`.
6. Check by downloading each file and comparing it with the build.

---

## 4. Parts that come from Bamboo OS

The four sites are the restaurant module of a larger company OS. What
they use, and what a standalone restaurant can do without:

**Needed as they are (the till cannot work without them):**
- **Staff, departments and companies** (`employees`, `departments`, `companies`). The PIN sign-in on the till, kitchen screen and delivery screen is the employee's clock-in PIN (`employees.kiosk_pin_hash`, `backend/src/lib/pinAuth.js`). Staff and their PINs are created in the admin web app: Employees → add person → ⋮ → Kiosk PIN. So the standalone system still needs the admin web app (or at least its Employees and Companies screens), hosted somewhere such as `admin.<domain>` and listed in `CORS_ORIGIN`.
- **Roles and permissions** (`roles`, `role_permissions`, `user_roles`). The admin's account, and whoever manages the restaurant from the admin app, use them.
- The **settings row** and **audit log**.

**Restaurant features that stand alone** (they work on the restaurant
tables): menu and modifiers, tables and floor map, open orders, payments
and split bills, refunds, cash drawers, kitchen tickets and screens,
printers, the print hub, delivery and riders (`restaurant_riders`),
website orders, table QR, self-order kiosk, customer display, menu boards,
bookings, gift cards, loyalty, discounts and promos, tips, close-the-day,
sales reports and recipes/food cost.

**Tied to other OS features. They can be left unused or switched off for a
standalone restaurant:**

| Feature on the till or sites | What it uses from the OS | For a standalone restaurant |
|---|---|---|
| "Time clock" tab on the till's PIN screen, Timecards, Rota (`restaurantTimecards.service.js` → `attendance.service.js`; `restaurantRota.service.js`) | OS attendance | Keep if they want clock-in; otherwise unused. |
| Low stock and orders / Purchasing (`restaurantPurchasing.service.js` → `bills.service.js`) | A supplier order posts a bill to the OS's Bills to pay | Optional. |
| Equipment (`restaurantEquipment.service.js` → `maintenance.service.js`) | "Report a problem" makes an OS maintenance job | Optional. |
| Inbox (`restaurantInbox.service.js` → `crmMeta.service.js`, `whatsappConnect.service.js`) | The OS's WhatsApp/Facebook connection | Remove unless Meta is set up. |
| Texts and emails, Campaigns, Close-the-day sending (`sms.service.js`, `mail.service.js`) | mNotify and SMTP settings | Optional (needs `MNOTIFY_*` / `SMTP_*`). |
| Square import/export (`restaurantSquareImport.service.js`, `restaurantSquareExport.service.js` → `square.service.js`) | Square token per restaurant code | Only if they come from Square. |
| Pay by phone, online payment (`restaurantPaystack.service.js`) | Paystack key | Optional (cash, Mobile Money and card terminal work without it). |
| Between restaurants (stock transfers) | Two or more restaurants in one database | Not useful with one restaurant. |
| Social channels, marketing dashboard (`marketingChannels.js`) | OS marketing | Not used by the four sites, apart from the alias codes. |
| Sales share pay, payroll, HR, CRM, quotations, invoices, Poki rentals, AI assistant, Claude connector (`src/mcp`, `src/ai`) | OS only | Not used by the four sites. They come along with the code but can stay unused. |

The till's settings menu (`frontend/src/pages/TillSettings.jsx`, `GROUPS`)
lists tabs for these features. Hiding the unused ones is a change in that
file. Nothing about company switching is needed: on the sites the PIN
decides the restaurant. The admin app's company switcher only matters
with several companies.

The print hub (`tools/print-hub/`) is independent: a Node program on a
computer at the restaurant that talks to the backend's print-hub API and
the network printers. Rename it if "Bamboo" should not appear.

---

## 5. Step by step: adding a restaurant (reconstructed from the code and hosting)

How Star Bar (`SBR`, starbartema.com) and Bamboo Garden (`BGN`,
bamboogarden.biz) were set up, written as a recipe for a new restaurant
on its own backend.

**A. Code (in the new repository)**
1. Copy this repository into a new one.
2. `frontend/tools/build-site.mjs`: add the brand, for example
   `royalsports: { name: 'Royal Sports Bar', full: 'Royal Sports Bar', domain: '<their domain>', company: '<code, e.g. RSB>', color: '<dark hex>' }`.
   Optionally make it the default (`process.env.BRAND || 'royalsports'`). Note that only the `starbar` brand builds into plain `dist-<site>`.
3. Logo: add `frontend/public/restaurant-logos/<name>.png` and map the code in `frontend/src/lib/restaurantLogos.js`. Replace `['SBR', 'BGN']` with the new code in `RestaurantPosPage.jsx:1803`, `KdsPage.jsx:549` and `delivery/DeliveryApp.jsx:84`. Replace the app icons in `frontend/public/pos-icon-*.png` and `pos-apple-touch-icon.png` if they should be the restaurant's.
4. Colours: add `[data-brand='<CODE>']` rules in `RestaurantPosPage.css`, `KdsPage.css`, `online/online.css`, `ReadyBoard.css` and `styles/glass.css`.
5. `frontend/src/pages/online/OnlineSite.jsx:23`: change the default `'SBR'` to the new code. It is also set at build time via `company`.
6. `frontend/src/lib/thermalPrinter.js:522`: the test-print QR address.
7. `backend/src/config.js`: change the starbartema.com defaults, or just set the environment variables (step B3).
8. Optional: add the code to `TRACKED` in `backend/src/services/marketingChannels.js`. Rename the print hub. Hide unused Till settings tabs.
9. `frontend/.env.production`: `VITE_API_URL=https://<new backend>/api`.

**B. Backend and database (Render)**
1. In the new repository, rename the database and service in `render.yaml`. Render → New → Blueprint → the new repository.
2. Before the first deploy, set `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_FIRST_NAME`, `ADMIN_LAST_NAME`, `CORS_ORIGIN` (the admin app's address), and `ONLY_COMPANY_CODE=RSB` and `ONLY_COMPANY_NAME=Royal Sports Bar`, so the new database holds Royal Sports Bar alone.
3. Set `RESTAURANT_SITE_ORIGINS=https://pos.<domain>,https://kds.<domain>,https://delivery.<domain>,https://online.<domain>`, `ONLINE_SITE_URL=https://online.<domain>`, `DELIVERY_SITE_URL=https://delivery.<domain>` and `ONLINE_SITE_COMPANY=<CODE>`. Add any optional keys (Paystack, maps, mNotify, SMTP).
4. Deploy. The build runs `npm install && npm run migrate && npm run bootstrap`, which creates the schema, the one company and the first admin. The deploy log says "One company only: this database is set up for RSB — Royal Sports Bar." Check `https://<backend>/api/health`.

**C. Admin web app**
1. `cd frontend && npm install && npm run build` (with the new `VITE_API_URL`).
2. Upload `dist/` (including `public/.htaccess`, copied into `dist/`) to the admin address, for example `admin.<domain>` → `public_html/app/admin`.
3. Sign in with the admin account.
4. **Companies**: Royal Sports Bar (`RSB`) is already there and is the only company. Nothing to add or remove.
5. **Departments** under that company (for example Bar, Kitchen, Waiters).
6. **Employees** in those departments, each with a **Kiosk PIN** (⋮ → Kiosk PIN). The PIN is their sign-in on the till, kitchen screen and delivery screen.

**D. The four sites**
1. Hostinger: add the domain to the hosting account (or point its nameservers to Hostinger). Add subdomains `pos`, `kds`, `delivery`, `online` with folders `public_html/app/<prefix>`, and wait for SSL.
2. Build:
   ```
   cd frontend
   BRAND=<key> node tools/build-site.mjs pos
   BRAND=<key> node tools/build-site.mjs kds
   BRAND=<key> node tools/build-site.mjs delivery
   BRAND=<key> node tools/build-site.mjs online
   ```
3. Upload the contents of each `dist-<key>-<site>/` (including `.htaccess`, `manifest.webmanifest`, `robots.txt`, `restaurant-logos/`, the service worker and, for pos, `downloads/`) into its folder: assets first, `index.html` last. Clear the CDN cache.

**E. First use**
1. On `pos.<domain>`, a manager signs in with their PIN. Till settings opens with a manager's PIN, or with the PIN of someone whose admin account may manage restaurants.
2. In Till settings:
   - **People**: roles (manager, cashier, waiter, kitchen).
   - **Payments**: ways of paying and "Other" names.
   - **Menu**: dishes, categories, prices, photos. Or import from Square with `SQUARE_ACCESS_TOKEN_<CODE>`.
   - **Receipts**, **Discounts, service and tax**, **Floor map** (tables).
3. **Printers**: download the print hub from Till settings → Printers, run it on a computer at the restaurant, paste the printer link, then name the printers and give each its work.
4. **Kitchen screens**: open `kds.<domain>` on the kitchen tablet. It shows a short code. In Till settings → Kitchen screens, a manager claims it by typing that code (or picking it from the screens waiting on the same network), names it and gives it a station. Cooks then sign in on it with their own PIN (`restaurantKdsScreens.service.js`).
5. **Delivery**: a manager opens `delivery.<domain>` and saves its settings: where the restaurant is, the delivery fee (base, per km, free over) and how far it delivers (`restaurantDelivery.service.js`). A restaurant takes website orders only once these settings exist (`restaurant_delivery_settings`). Then add riders.
6. **Online**: `online.<domain>` shows the menu of the restaurant it was built for (`?r=<code>` for another).
