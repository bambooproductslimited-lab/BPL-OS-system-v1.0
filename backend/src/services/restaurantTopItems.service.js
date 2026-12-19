var { pool } = require('../db/pool');
var { fail } = require('../utils/errors');
function config() { return require('../config'); }

// Top items (the reports website, topitem2.<restaurant's domain>): the
// till's own answer to the "Top Items" page made from Square
// (topitem.<domain>). The last completed business weeks, Thursday to
// Wednesday as on that page, with each menu category's gross sales week by
// week, the change on the week before, the share given away in discounts,
// and its best sellers ranked by gross sales.
//
// Every sale on the books counts: the till's own, and those rung up on
// Square and brought in (restaurantSquareImport, source 'square'), so the
// numbers carry on from the Square page's. Practice sales never reach a
// real session (db/mode.js). Gross sales
// are before discounts (as Square's), net is what was taken. Days and weeks
// are by the Square account's clock (config.reportTimeZone, New York), as
// on the Square page. The website is open like the Square page
// (publicReport, for the restaurants in config.reportPublicCompanies); a
// manager's PIN sign-in (app 'reports', restaurantPos.service.js) reads it
// too (report).
//
// Categories are named as on the Square page: the till's menu categories
// came from Square ("吧台 Bar", "中式 Chinese Ktn"…), shown there as an
// English and a Chinese name ("Bar" / "吧台"), each with its own page
// (bar.html), in Square's order; dishes in no category are "Uncategorized".

var DAY = 86400000;
var WEEK_STARTS = 4; // Thursday
var UNCATEGORIZED = 'Uncategorized';
var TOP = 20;

// The till's category → [page, English, Chinese], as on the Square page.
var NAMES = {
  'featured dish': ['featured-dish', 'Featured Dish', '特色菜'],
  '中式 chinese ktn': ['chinese', 'Chinese Kitchen', '中式厨房'],
  '吧台 bar': ['bar', 'Bar', '吧台'],
  '广东 chinese ktn': ['guangdong-chinese', 'Guangdong Kitchen', '广东厨房'],
  '日式 japanese ktn': ['japanese', 'Japanese Kitchen', '日式厨房'],
  '早餐师傅 breakfast': ['breakfast', 'Breakfast', '早餐'],
  '服务 service': ['service', 'Service', '服务'],
  '泰式 thai ktn': ['thai', 'Thai Kitchen', '泰式厨房'],
  '烧烤类 bbq': ['bbq', 'BBQ', '烧烤'],
  '韩式 korean ktn': ['korean', 'Korean Kitchen', '韩式厨房'],
  '热菜类 hot dish': ['hot-dish', 'Hot Dish', '热菜'],
  '广东快餐': ['guangdong-fast-food', 'Guangdong Fast Food', '广东快餐']
};
var NONE = ['uncategorized', UNCATEGORIZED, '未分类'];
// Each restaurant's Square page names some sections its own way, and lists
// them in its own order; any other category comes after them.
var PAGES = {
  BGN: { chinese: 'chinese-ktn', japanese: 'japanese-ktn', thai: 'thai-ktn', korean: 'korean-ktn' }
};
var ORDERS = {
  SBR: ['featured-dish', 'uncategorized', 'chinese', 'bar', 'guangdong-chinese', 'japanese', 'breakfast', 'service', 'thai', 'bbq'],
  BGN: ['uncategorized', 'chinese-ktn', 'bar', 'japanese-ktn', 'breakfast', 'service', 'thai-ktn', 'bbq', 'korean-ktn']
};
function nameOf(category, code) {
  var n = named(category);
  var own = PAGES[code] && PAGES[code][n.page];
  if (own) n.page = own;
  return n;
}
function named(category) {
  var raw = category ? String(category).replace(/\s+/g, ' ').trim() : '';
  if (!raw || raw.toLowerCase() === 'general' || raw.toLowerCase() === 'uncategorized') return { raw: UNCATEGORIZED, page: NONE[0], en: NONE[1], zh: NONE[2] };
  var known = NAMES[raw.toLowerCase()];
  if (known) return { raw: raw, page: known[0], en: known[1], zh: known[2] };
  var zh = (raw.match(/[\u3000-\u9fff\uf900-\ufaff]+/g) || []).join('');
  var en = raw.replace(/[\u3000-\u9fff\uf900-\ufaff]+/g, ' ').replace(/\bKtn\b/i, 'Kitchen').replace(/\s+/g, ' ').trim();
  var page = en.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'category-' + Buffer.from(raw).toString('hex').slice(0, 12);
  return { raw: raw, page: page, en: en || raw, zh: zh || en || raw };
}

function num(v) { return Math.round(Number(v || 0) * 100) / 100; }
function dayOf(ms) { return new Date(ms).toISOString().slice(0, 10); }

// The weeks to show: `count` completed weeks, ending `back` weeks before
// the last completed one, by the Square account's clock
// (config.reportTimeZone): a week is over when it is over there.
function weeksOf(count, back, now, tz) {
  var local = new Intl.DateTimeFormat('en-CA', { timeZone: tz || config().reportTimeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  var today = Date.parse(local + 'T00:00:00Z');
  var thisWeek = today - ((new Date(today).getUTCDay() - WEEK_STARTS + 7) % 7) * DAY;
  var end = thisWeek - back * 7 * DAY;
  var weeks = [];
  for (var i = count; i >= 1; i--) {
    var start = end - i * 7 * DAY;
    weeks.push({ from: dayOf(start), to: dayOf(start + 6 * DAY) });
  }
  return { weeks: weeks, from: weeks[0].from, until: dayOf(end) };
}

async function report(token, q) {
  var session = require('./restaurantPos.service').verifyPosToken(token);
  var access = require('./restaurantTillAccess.service');
  if (!(await access.allowedHere(session.posCompanyId, session.posEmployeeId, 'settings'))) fail('forbidden', 'Only a manager of this restaurant opens the reports.');
  return build(session.posCompanyId, q);
}

// The website's report, by the restaurant's code (SBR), open to anyone like
// the Square page — only for the restaurants listed in
// config.reportPublicCompanies.
async function publicReport(code, q) {
  var t = trackedOf(code);
  var canon = t ? t.code : String(code || '').trim().toUpperCase();
  var open = config().reportPublicCompanies;
  if (open.indexOf(canon) < 0 && open.indexOf(String(code || '').trim().toUpperCase()) < 0) fail('notfound', 'There is no such report.');
  var co = await restaurantByCode(code);
  if (!co) fail('notfound', 'There is no such report.');
  return build(co.id, q);
}

// A restaurant by its code (SBR) or one of its other codes (SB) or its
// name, as the marketing tracker knows them: { id, code, name } or null.
async function restaurantByCode(code) {
  var t = trackedOf(code);
  var canon = t ? t.code : String(code || '').trim().toUpperCase();
  if (!canon) return null;
  var codes = t ? t.codes : [canon];
  var rows = (await pool.query('SELECT id, code, name FROM companies WHERE upper(code) = ANY($1::text[])' + (t && t.name ? ' OR name ~* $2' : ''),
    t && t.name ? [codes, t.name.source] : [codes])).rows;
  // The code asked for first, then its aliases, then a match by name.
  var rank = function (r) { var i = codes.indexOf(String(r.code).toUpperCase()); return i < 0 ? codes.length : i; };
  return rows.sort(function (x, y) { return rank(x) - rank(y); })[0] || null;
}

// The restaurant's codes and name as the marketing tracker knows them
// (Star Bar Restaurant is 'SB' on the live system, 'SBR' in the demo data).
function trackedOf(code, name) {
  var want = String(code || '').trim().toUpperCase();
  var all = require('./marketingChannels').TRACKED;
  return all.find(function (x) { return x.codes.indexOf(want) >= 0; }) ||
    (name ? all.find(function (x) { return x.name && x.name.test(name); }) : null) || null;
}
// The code the Square page's names and order are kept under (SBR, BGN).
function canonOf(code, name) {
  var t = trackedOf(code, name);
  return t ? t.code : String(code || '').toUpperCase();
}

async function build(companyId, q) {
  q = q || {};
  var count = Math.min(Math.max(parseInt(q.weeks, 10) || 4, 1), 12);
  var back = Math.min(Math.max(parseInt(q.back, 10) || 0, 0), 104);
  var span = weeksOf(count, back, new Date());

  var co = (await pool.query('SELECT name, code FROM companies WHERE id = $1', [companyId])).rows[0] || {};
  var canon = canonOf(co.code, co.name);
  var GROSS = 'coalesce(i.gross, greatest(i.line_total, i.unit_price * i.qty))';
  // As the Square page counts: a sale on the day it was rung up (a Square
  // ticket when it was opened) by the Square account's clock, New York
  // time (config.reportTimeZone), not Ghana's: counted so, the Square sales
  // came out the same as Star Bar's and Bamboo Garden's Square pages to the
  // cedi. A Square ticket still open (not paid) is left out, as there; one
  // called off is voided here (restaurantSquareImport) and left out too.
  var AT = "(o.created_at AT TIME ZONE '" + config().reportTimeZone.replace(/'/g, '') + "')";
  var rows = (await pool.query(
    'SELECT floor(extract(epoch FROM (' + AT + ' - $2::date)) / 604800)::int AS wk, m.category, ' +
    "  coalesce(i.menu_item_id::text, 'name:' || i.name) AS key, coalesce(m.name, i.name) AS name, " +
    '  sum(i.qty) AS qty, sum(' + GROSS + ') AS gross, sum(i.line_total) AS net ' +
    'FROM restaurant_order_items i JOIN restaurant_orders o ON o.id = i.order_id LEFT JOIN restaurant_menu_items m ON m.id = i.menu_item_id ' +
    "WHERE o.company_id = $1 AND o.status = 'completed' AND (o.source <> 'square' OR o.square_state IS DISTINCT FROM 'OPEN') " +
    // (a day either side by Ghana's clock narrows the search)
    "  AND o.created_at >= $2::date - interval '1 day' AND o.created_at < $3::date + interval '1 day' AND " + AT + ' >= $2::date AND ' + AT + ' < $3::date ' +
    'GROUP BY 1, 2, 3, 4', [companyId, span.from, span.until])).rows;

  var cats = {};
  var totals = span.weeks.map(function () { return { gross: 0, net: 0, qty: 0 }; });
  rows.forEach(function (r) {
    var w = Number(r.wk);
    if (w < 0 || w >= count) return;
    var n = nameOf(r.category, canon), name = n.page;
    var c = cats[name] || (cats[name] = { name: n.raw, page: n.page, en: n.en, zh: n.zh, weeks: span.weeks.map(function () { return { gross: 0, net: 0, qty: 0 }; }), items: {} });
    var gross = Number(r.gross), net = Number(r.net), qty = Number(r.qty);
    c.weeks[w].gross += gross; c.weeks[w].net += net; c.weeks[w].qty += qty;
    totals[w].gross += gross; totals[w].net += net; totals[w].qty += qty;
    var it = c.items[r.key] || (c.items[r.key] = { name: r.name, qty: 0, gross: 0 });
    it.qty += qty; it.gross += gross;
  });

  function week(x, before) {
    return {
      gross: num(x.gross), net: num(x.net), qty: num(x.qty),
      discountPct: x.gross > 0 ? Math.round(Math.max(0, x.gross - x.net) / x.gross * 1000) / 10 : null,
      change: before && before.gross > 0 ? Math.round((x.gross - before.gross) / before.gross * 1000) / 10 : null
    };
  }
  var categories = Object.keys(cats).map(function (k) {
    var c = cats[k];
    var items = Object.keys(c.items).map(function (key) { var it = c.items[key]; return { name: it.name, qty: num(it.qty), gross: num(it.gross) }; })
      .filter(function (it) { return it.qty > 0 || it.gross > 0; })
      .sort(function (a, b) { return b.gross - a.gross || b.qty - a.qty || a.name.localeCompare(b.name); });
    var gross = c.weeks.reduce(function (s, x) { return s + x.gross; }, 0);
    return {
      name: c.name, page: c.page, en: c.en, zh: c.zh,
      weeks: c.weeks.map(function (x, i) { return week(x, i ? c.weeks[i - 1] : null); }),
      gross: num(gross), distinct: items.length,
      top: items.slice(0, TOP).map(function (it, i) { return { rank: i + 1, name: it.name, qty: it.qty, gross: it.gross }; })
    };
  }).sort(function (a, b) { return b.gross - a.gross || a.name.localeCompare(b.name); });
  // The sections in the Square page's order (the worksheet above stays by sales).
  var order = ORDERS[canon] || ORDERS.SBR;
  var rank = function (c) { var i = order.indexOf(c.page); return i < 0 ? order.length : i; };
  var sections = categories.slice().sort(function (a, b) { return rank(a) - rank(b); }).map(function (c) { return c.page; });

  return {
    company: { name: co.name || '', code: co.code || '' },
    from: span.from, to: span.weeks[span.weeks.length - 1].to, weeks: span.weeks, back: back,
    categories: categories, sections: sections,
    totals: totals.map(function (x, i) { return week(x, i ? totals[i - 1] : null); }),
    gross: num(totals.reduce(function (s, x) { return s + x.gross; }, 0)),
    generatedAt: new Date().toISOString()
  };
}

module.exports = { restaurantByCode: restaurantByCode, report: report, publicReport: publicReport, weeksOf: weeksOf, nameOf: nameOf, canonOf: canonOf };
