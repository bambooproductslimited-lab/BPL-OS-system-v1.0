var { fail } = require('../utils/errors');
var config = require('../config');

// Thin Square Connect API v2 client — used only by squareImport.service.js
// for the one-time historical import, not a live sync. Auth is a single
// Bearer Production Access Token (config.square.accessToken), generated
// once in the Square Developer Dashboard for the seller's own account —
// no OAuth app/client-secret exchange needed since we only ever act on the
// token owner's own data.
//
// Square-Version is pinned to a fixed date rather than left off — Square's
// API is versioned by release date and each version can change field
// shapes/behavior; an unpinned request silently rides whatever is "current"
// on the day it happens to run, which is the opposite of what a financial
// data importer wants. Bump this deliberately (and re-check the fields this
// importer relies on) if Square deprecates it, not by accident.
var SQUARE_VERSION = '2025-01-23';

// createClient(creds) — creds is { accessToken, baseUrl, configured }, e.g.
// config.square (one shared account, used below for the default export) or
// config.restaurantSquare.forCompanyCode('SBR') (Restaurant module Phase 4:
// each restaurant has its own separate Square account). Every method below
// is a plain function bound to that one set of credentials, so two callers
// can hold two independent clients — e.g. importing Star Bar Restaurant and
// Bamboo Garden's Square history without either token leaking into the
// other's requests.
function createClient(creds) {
  async function squareRequest(method, path, body) {
    if (!creds.configured) fail('invalid', creds.notConfiguredMessage || 'Square is not configured — set its access token on the server.');
    var res;
    try {
      res = await fetch(creds.baseUrl + path, {
        method: method,
        headers: {
          Authorization: 'Bearer ' + creds.accessToken,
          'Square-Version': SQUARE_VERSION,
          'Content-Type': 'application/json'
        },
        body: body ? JSON.stringify(body) : undefined
      });
    } catch (e) {
      // Node's own "fetch failed" says nothing to the person reading it.
      fail('invalid', 'Could not reach Square (' + method + ' ' + path + ') — the connection failed. Try again in a few minutes; what was already saved is kept.');
    }
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok || data.errors) {
      var detail = (data.errors && data.errors[0] && data.errors[0].detail) || res.status;
      fail('invalid', 'Square API error on ' + method + ' ' + path + ': ' + detail);
    }
    return data;
  }

  // Cursor pagination is the same shape across every Square list/search
  // endpoint used here: a `cursor` field in the response means there's
  // another page, echoed back as a request param/body field until absent.
  async function paginateGet(path, params, itemsKey) {
    var out = [];
    var cursor = undefined;
    do {
      var qs = Object.assign({}, params || {});
      if (cursor) qs.cursor = cursor;
      var query = Object.keys(qs).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(qs[k]); }).join('&');
      var data = await squareRequest('GET', path + (query ? '?' + query : ''));
      out = out.concat(data[itemsKey] || []);
      cursor = data.cursor;
    } while (cursor);
    return out;
  }

  async function paginatePost(path, body, itemsKey) {
    var out = [];
    var cursor = undefined;
    do {
      var data = await squareRequest('POST', path, Object.assign({}, body, cursor ? { cursor: cursor } : {}));
      out = out.concat(data[itemsKey] || []);
      cursor = data.cursor;
    } while (cursor);
    return out;
  }

  async function listLocations() {
    var data = await squareRequest('GET', '/v2/locations');
    return data.locations || [];
  }

  function listAllCustomers() {
    return paginateGet('/v2/customers', { limit: 100 }, 'customers');
  }

  // types=ITEM returns each CatalogItem with its variations already nested
  // inline (item_data.variations: CatalogObject[], each carrying a fully
  // populated item_variation_data) — no separate ITEM_VARIATION fetch needed.
  // CATEGORY objects come back in the same flat list (ListCatalog doesn't
  // nest unrelated types the way SearchCatalogObjects's related_objects
  // does), so the caller separates them by `.type`.
  // IMAGE objects too: each item (and variation) lists its pictures by id
  // (item_data.image_ids), and the IMAGE object carries the picture's URL.
  function listAllCatalogItems() {
    return paginateGet('/v2/catalog/list', { types: 'ITEM,CATEGORY,IMAGE' }, 'objects');
  }

  // A catalogue picture, from the public link Square gives it. Only https,
  // only images, at most 10 MB.
  async function downloadImage(url) {
    if (!/^https:\/\//i.test(String(url || ''))) fail('invalid', 'Square gave a picture without a secure link.');
    var res;
    try { res = await fetch(url); } catch (e) { fail('invalid', 'Could not download a picture from Square — the connection failed.'); }
    if (!res.ok) fail('invalid', 'Could not download a picture from Square (' + res.status + ').');
    var type = (res.headers.get('content-type') || '').split(';')[0].trim();
    if (!/^image\//.test(type)) fail('invalid', 'Square gave something that is not a picture (' + (type || 'unknown') + ').');
    var buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length > 10 * 1024 * 1024) fail('invalid', 'A Square picture is over 10 MB; it was left out.');
    return { buffer: buffer, contentType: type };
  }

  // OPEN as well as COMPLETED: an order stays OPEN until its invoice is paid
  // in full, so a still-outstanding Square invoice's order — which is exactly
  // the kind of real, currently-unpaid invoice this import needs to bring
  // over correctly — would otherwise be skipped, losing its real line items
  // (the Square Invoice object itself never carries them; only the Order
  // does). CANCELED orders are deliberately excluded — those aren't real
  // sales.
  function searchAllOrders(locationIds) {
    return paginatePost('/v2/orders/search', {
      location_ids: locationIds,
      limit: 500,
      query: { filter: { state_filter: { states: ['OPEN', 'COMPLETED'] } } }
    }, 'orders');
  }

  // One page of orders, oldest first, optionally only those created from
  // `since` on — so a long history can be saved a page at a time instead of
  // held in memory at once, and a later import can pick up where the last
  // one stopped. Returns { orders, cursor } (no cursor on the last page).
  // opts.changed: `since` is when Square last changed the order (so a sale
  // paid, added to or called off since then comes again), and CANCELED
  // orders come too, for the import to void its copy.
  async function searchOrdersPage(locationIds, opts) {
    opts = opts || {};
    var field = opts.changed ? 'updated_at' : 'created_at';
    var filter = { state_filter: { states: opts.changed ? ['OPEN', 'COMPLETED', 'CANCELED'] : ['OPEN', 'COMPLETED'] } };
    if (opts.since) { filter.date_time_filter = {}; filter.date_time_filter[field] = { start_at: new Date(opts.since).toISOString() }; }
    var body = { location_ids: locationIds, limit: opts.limit || 200, query: { filter: filter, sort: { sort_field: field.toUpperCase(), sort_order: 'ASC' } } };
    if (opts.cursor) body.cursor = opts.cursor;
    var data = await squareRequest('POST', '/v2/orders/search', body);
    return { orders: data.orders || [], cursor: data.cursor || null };
  }

  function listAllInvoices(locationId) {
    return paginateGet('/v2/invoices', { location_id: locationId, limit: 200 }, 'invoices');
  }

  function listAllPayments(locationId) {
    return paginateGet('/v2/payments', { location_id: locationId, limit: 100 }, 'payments');
  }

  // Square's cash drawer shifts (its drawer reports) at one location, opened
  // from `begin` on, oldest first: a short summary of each. The full shift
  // (cash sales, refunds, paid in/out, who opened and closed it, the device)
  // comes from getCashDrawerShift, and its paid in/out lines from its events.
  function listCashDrawerShifts(locationId, begin) {
    var params = { location_id: locationId, sort_order: 'ASC', limit: 1000 };
    if (begin) params.begin_time = new Date(begin).toISOString();
    return paginateGet('/v2/cash-drawers/shifts', params, 'cash_drawer_shifts');
  }
  async function getCashDrawerShift(locationId, shiftId) {
    var data = await squareRequest('GET', '/v2/cash-drawers/shifts/' + encodeURIComponent(shiftId) + '?location_id=' + encodeURIComponent(locationId));
    return data.cash_drawer_shift || null;
  }
  function listCashDrawerShiftEvents(locationId, shiftId) {
    return paginateGet('/v2/cash-drawers/shifts/' + encodeURIComponent(shiftId) + '/events', { location_id: locationId, limit: 200 }, 'cash_drawer_shift_events');
  }
  // The people on the account, for the names on each drawer.
  // Everyone on the Square account, past staff included (a drawer from last
  // year may have been opened by someone who has since left), not only
  // those assigned to one location: the owner and "all locations" staff are
  // often not matched by a location filter.
  function listTeamMembers() {
    return paginatePost('/v2/team-members/search', { limit: 200 }, 'team_members');
  }
  async function getTeamMember(id) {
    var data = await squareRequest('GET', '/v2/team-members/' + encodeURIComponent(id));
    return data.team_member || null;
  }

  return {
    listCashDrawerShifts: listCashDrawerShifts,
    getCashDrawerShift: getCashDrawerShift,
    listCashDrawerShiftEvents: listCashDrawerShiftEvents,
    listTeamMembers: listTeamMembers,
    getTeamMember: getTeamMember,
    listLocations: listLocations,
    listAllCustomers: listAllCustomers,
    listAllCatalogItems: listAllCatalogItems,
    downloadImage: downloadImage,
    searchAllOrders: searchAllOrders,
    searchOrdersPage: searchOrdersPage,
    listAllInvoices: listAllInvoices,
    listAllPayments: listAllPayments
  };
}

module.exports = Object.assign({ createClient: createClient }, createClient(config.square));
