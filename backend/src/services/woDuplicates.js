var { pool } = require('../db/pool');
var entities = require('./woEntities');

// Before a new work order is saved: is the same job already open on that
// entity's board? Two WOs look the same when their words mostly match
// (most of the shorter one's words are in the other, or one's wording holds
// the other's) with the same numbers in them, and, for a property job, they are at the same place (or one
// has no place). Only open WOs count: one done or cancelled can come again.
var SMALL = ['the', 'and', 'for', 'with', 'from', 'into', 'onto', 'our', 'all', 'new', 'please', 'make', 'need', 'needs', 'some', 'this', 'that', 'are', 'was', 'not', 'has', 'have', 'its', 'out', 'off', 'per'];

function plain(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); }
function wordsOf(s) {
  var seen = {};
  return plain(s).split(' ').filter(function (w) {
    if (!w || (w.length < 3 && !/\d/.test(w)) || SMALL.indexOf(w) >= 0 || seen[w]) return false;
    seen[w] = true;
    return true;
  });
}
function alike(a, b) {
  var pa = plain(a), pb = plain(b);
  if (!pa || !pb) return false;
  if (pa === pb) return true;
  var short = pa.length <= pb.length ? pa : pb, long = short === pa ? pb : pa;
  if (short.length >= 10 && long.indexOf(short) >= 0) return true;
  var wa = wordsOf(a), wb = wordsOf(b);
  if (!wa.length || !wb.length) return false;
  // Different numbers (table 3 and table 4, 2 benches and 5) are different jobs.
  var na = wa.filter(function (w) { return /\d/.test(w); }).sort().join(' '), nb = wb.filter(function (w) { return /\d/.test(w); }).sort().join(' ');
  if (na && nb && na !== nb) return false;
  var few = wa.length <= wb.length ? wa : wb, many = few === wa ? wb : wa;
  var shared = few.filter(function (w) { return many.indexOf(w) >= 0; }).length;
  // One telling word in common ("photo", "door") is not enough to say so.
  return few.length >= 2 && shared >= 2 && shared / few.length >= 0.8;
}
function samePlace(a, b) { return !plain(a) || !plain(b) || plain(a) === plain(b); }

// [{ id, board, number, title, status, dueDate, location }] — open WOs of
// the board that look like this one (up to 5), not counting `exceptId`.
async function find(board, title, opts, db) {
  opts = opts || {};
  if (!entities.of(board) || !plain(title)) return [];
  var rows = (await (db || pool).query(
    "SELECT id, board, wo_no, ref, title, status, due_date, location FROM tasks " +
    "WHERE board = $1 AND status NOT IN ('completed', 'cancelled') AND ($2::uuid IS NULL OR id <> $2) ORDER BY created_at DESC LIMIT 2000",
    [board, opts.exceptId || null])).rows;
  return rows.filter(function (r) {
    return alike(title, r.title) && (board !== 'property' || samePlace(opts.location, r.location));
  }).slice(0, 5).map(function (r) {
    return {
      id: r.id, board: r.board, number: r.ref || (entities.of(r.board).prefix + String(r.wo_no).padStart(4, '0')),
      title: r.title, status: r.status, dueDate: r.due_date, location: r.location || ''
    };
  });
}

// Stops the save when there is one, unless the person said to go ahead.
async function guard(board, title, opts, db) {
  opts = opts || {};
  if (opts.allowDuplicate) return;
  var hits = await find(board, title, opts, db);
  if (!hits.length) return;
  require('../utils/errors').fail('duplicate', 'This looks like ' + hits.map(function (h) { return h.number + ' "' + h.title + '" (' + h.status.replace(/_/g, ' ') + ')'; }).join(', ') +
    ', already open on ' + entities.of(board).name + "'s board. Open that one instead, or save again saying it is a separate job.");
}

module.exports = { find: find, guard: guard, alike: alike };
