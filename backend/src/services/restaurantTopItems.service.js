var { pool } = require('../db/pool');
var { fail } = require('../utils/errors');

// Top items (the reports website, topitem2.<restaurant's domain>): the
// till's own answer to the "Top Items" page made from Square
// (topitem.<domain>). The last completed business weeks, Thursday to
// Wednesday as on that page, with each menu category's gross sales week by
// week, the change on the week before, the share given away in discounts,
// and its best sellers ranked by gross sales.
//
// Only the till's own sales count: those rung up on Square and brought in
// (restaurantSquareImport, source 'square') are on the Square page already,
// and practice sales never reach a real session (db/mode.js). Gross sales
// are before discounts (as Square's), net is what was taken. Days are UTC,
// which is Ghana time. A manager of the restaurant signs in for it with
// their PIN (app 'reports', restaurantPos.service.js).

var DAY = 86400000;
var WEEK_STARTS = 4; // Thursday
var UNCATEGORIZED = 'Uncategorized';
var TOP = 20;

function num(v) { return Math.round(Number(v || 0) * 100) / 100; }
function dayOf(ms) { return new Date(ms).toISOString().slice(0, 10); }

// The weeks to show: `count` completed weeks, ending `back` weeks before
// the last completed one.
function weeksOf(count, back, now) {
  var today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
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
  q = q || {};
  var session = require('./restaurantPos.service').verifyPosToken(token);
  var access = require('./restaurantTillAccess.service');
  if (!(await access.allowedHere(session.posCompanyId, session.posEmployeeId, 'settings'))) fail('forbidden', 'Only a manager of this restaurant opens the reports.');
  var count = Math.min(Math.max(parseInt(q.weeks, 10) || 4, 1), 12);
  var back = Math.min(Math.max(parseInt(q.back, 10) || 0, 0), 104);
  var span = weeksOf(count, back, new Date());

  var co = (await pool.query('SELECT name, code FROM companies WHERE id = $1', [session.posCompanyId])).rows[0] || {};
  var GROSS = 'coalesce(i.gross, greatest(i.line_total, i.unit_price * i.qty))';
  var rows = (await pool.query(
    'SELECT floor(extract(epoch FROM (o.created_at - $2::date)) / 604800)::int AS wk, m.category, ' +
    "  coalesce(i.menu_item_id::text, 'name:' || i.name) AS key, coalesce(m.name, i.name) AS name, " +
    '  sum(i.qty) AS qty, sum(' + GROSS + ') AS gross, sum(i.line_total) AS net ' +
    'FROM restaurant_order_items i JOIN restaurant_orders o ON o.id = i.order_id LEFT JOIN restaurant_menu_items m ON m.id = i.menu_item_id ' +
    "WHERE o.company_id = $1 AND o.status = 'completed' AND o.source <> 'square' AND o.created_at >= $2::date AND o.created_at < $3::date " +
    'GROUP BY 1, 2, 3, 4', [session.posCompanyId, span.from, span.until])).rows;

  var cats = {};
  var totals = span.weeks.map(function () { return { gross: 0, net: 0, qty: 0 }; });
  rows.forEach(function (r) {
    var w = Number(r.wk);
    if (w < 0 || w >= count) return;
    var name = r.category && String(r.category).trim() ? String(r.category).trim() : UNCATEGORIZED;
    var c = cats[name] || (cats[name] = { name: name, weeks: span.weeks.map(function () { return { gross: 0, net: 0, qty: 0 }; }), items: {} });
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
      name: c.name,
      weeks: c.weeks.map(function (x, i) { return week(x, i ? c.weeks[i - 1] : null); }),
      gross: num(gross), distinct: items.length,
      top: items.slice(0, TOP).map(function (it, i) { return { rank: i + 1, name: it.name, qty: it.qty, gross: it.gross }; })
    };
  }).sort(function (a, b) { return b.gross - a.gross || a.name.localeCompare(b.name); });

  return {
    company: { name: co.name || '', code: co.code || '' },
    from: span.from, to: span.weeks[span.weeks.length - 1].to, weeks: span.weeks, back: back,
    categories: categories,
    totals: totals.map(function (x, i) { return week(x, i ? totals[i - 1] : null); }),
    gross: num(totals.reduce(function (s, x) { return s + x.gross; }, 0)),
    generatedAt: new Date().toISOString()
  };
}

module.exports = { report: report, weeksOf: weeksOf };
