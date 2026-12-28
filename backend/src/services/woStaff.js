var { pool } = require('../db/pool');
var { fail } = require('../utils/errors');
var entities = require('./woEntities');

// Who may be put on whose work orders. Every person belongs to one entity,
// by their department: the Property Management department (migration 0261)
// is Property Management's; otherwise the department's company decides —
// Bamboo Garden's (BGN), Star Bar's (SBR), Poki's (PKI, Property
// Management's rentals) — and everyone else is BPL's.
//
// BPL's staff work across every entity: they can be on any work order or
// routine. Everyone else only on their own entity's. A person with no
// department counts as BPL's, so nobody is locked out by a missing field.
var ENTITY_SQL =
  "CASE WHEN d.id IS NOT NULL AND (lower(d.name) = 'property management' OR d.code = 'PMG') THEN 'property' " +
  "WHEN c.code = 'BGN' THEN 'garden' WHEN c.code = 'SBR' THEN 'starbar' WHEN c.code = 'PKI' THEN 'property' ELSE 'bpl' END";
var FROM_SQL = 'FROM employees e LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN companies c ON c.id = d.company_id ';

function allowed(board, entity) { return entity === 'bpl' || entity === board; }

// { id: entity } for these people.
async function entityOf(ids, db) {
  ids = (ids || []).filter(Boolean);
  if (!ids.length) return {};
  var rows = (await (db || pool).query('SELECT e.id, ' + ENTITY_SQL + ' AS entity ' + FROM_SQL + 'WHERE e.id = ANY($1::uuid[])', [ids])).rows;
  var out = {};
  rows.forEach(function (r) { out[r.id] = r.entity; });
  return out;
}

// Fails, naming the first one, when any of these people may not be on this
// board's work orders.
async function check(db, board, ids) {
  ids = Array.from(new Set((ids || []).filter(Boolean).map(String)));
  if (!ids.length || !entities.of(board)) return;
  var rows = (await (db || pool).query('SELECT e.id, e.first_name, e.last_name, ' + ENTITY_SQL + ' AS entity ' + FROM_SQL + 'WHERE e.id = ANY($1::uuid[])', [ids])).rows;
  var bad = rows.filter(function (r) { return !allowed(board, r.entity); })[0];
  if (!bad) return;
  var name = ((bad.first_name || '') + ' ' + (bad.last_name || '')).trim() || 'That person';
  fail('invalid', name + ' is ' + entities.of(bad.entity).name + ' staff, so cannot be on ' + entities.of(board).name +
    '’s work orders. Only BPL staff work across every entity.');
}

module.exports = { ENTITY_SQL: ENTITY_SQL, allowed: allowed, entityOf: entityOf, check: check };
