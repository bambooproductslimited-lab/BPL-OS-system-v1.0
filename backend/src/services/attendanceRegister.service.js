var ExcelJS = require('exceljs');
var { pool, withTransaction } = require('../db/pool');
var { fail } = require('../utils/errors');
var { audit } = require('../utils/audit');
var { visibleEmployee } = require('../middleware/rbac');

// A supervisor's attendance register (migration 0240): the register a
// supervisor keeps by hand — the factory's "P / A / H" sheet — kept in the
// OS so it can be held up against the kiosk clock-ins. Each day the two
// disagree is shown, with what it may mean, for someone to look into and
// say what they found.
//
// Who does what:
//   keepers (named on the register, with attendance.register) enter the
//     marks for its people. They do not see the kiosk: a register copied
//     from the kiosk would always agree and prove nothing.
//   managers (attendance.adjust) set registers up, see the comparison and
//     the disagreements, and record what they found.
//
// A keeper may change marks for the last EDIT_DAYS days; older marks only
// a manager can change, so the register cannot be quietly rewritten to
// match the kiosk after a disagreement has been raised.

var MARKS = ['P', 'A', 'H', 'L', 'O'];
var EDIT_DAYS = 7;
var OUTCOMES = ['register_right', 'kiosk_right', 'other'];

// The kinds of disagreement, with how much they matter.
var KINDS = {
  absent_but_clocked: 'bad',     // A on the register, a kiosk clock-in that day
  present_no_clock: 'warn',      // P on the register, no clock-in
  clocked_not_marked: 'warn',    // a clock-in, nothing on the register (on a day it was kept)
  holiday_but_clocked: 'info',   // H on the register, a clock-in
  leave_but_present: 'warn',     // on approved leave in the OS, yet P or a clock-in
  leave_not_in_os: 'info',       // L on the register, no approved leave in the OS
  off_but_clocked: 'info'        // O on the register, a clock-in
};

function todayISO() { return new Date().toISOString().slice(0, 10); }
function addDays(d, n) { var x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); }
function iso(v) { return v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10); }
function weekday(d) { return new Date(d + 'T00:00:00Z').getUTCDay(); }
function isDate(s) { return /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !isNaN(new Date(s + 'T00:00:00Z').getTime()); }
function hm(t) { return t ? String(t).slice(0, 5) : null; }

function isManager(ctx) { return ctx.can('attendance.adjust'); }
// Only HR-level managers see the comparison: a supervisor may read
// attendance elsewhere, but not beside the register they keep.
function seesKiosk(ctx) { return ctx.can('attendance.adjust'); }

async function loadRegister(id) {
  if (!/^[0-9a-f-]{36}$/i.test(String(id || ''))) return null;
  var r = (await pool.query('SELECT * FROM attendance_registers WHERE id = $1', [id])).rows[0];
  if (!r) return null;
  r.keeperIds = (await pool.query('SELECT employee_id FROM attendance_register_keepers WHERE register_id = $1', [id])).rows.map(function (x) { return x.employee_id; });
  return r;
}
function isKeeper(ctx, reg) { return !!(ctx.employee && reg.keeperIds.indexOf(ctx.employee.id) >= 0 && ctx.can('attendance.register')); }

// May this person open the register at all?
async function openable(ctx, id) {
  var reg = await loadRegister(id);
  if (!reg) fail('notfound', 'Register not found.');
  if (!isKeeper(ctx, reg) && !seesKiosk(ctx)) fail('forbidden', 'Only its keepers and managers can open this register.');
  return reg;
}

// The register's people, as the page lists them (those the reader may see).
async function members(ctx, regId) {
  var rows = (await pool.query(
    'SELECT e.id, e.first_name, e.last_name, e.code, e.position_title, e.department_id, e.manager_id, e.photo_key, e.photo_updated_at, e.status, ' +
    'd.name AS department_name, c.id AS company_id, c.code AS company_code ' +
    'FROM attendance_register_members m JOIN employees e ON e.id = m.employee_id ' +
    'LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN companies c ON c.id = d.company_id ' +
    'WHERE m.register_id = $1 ORDER BY e.first_name, e.last_name', [regId])).rows;
  var out = [];
  for (var i = 0; i < rows.length; i++) {
    var e = rows[i];
    // A keeper sees the people on the register they keep, whoever they are.
    if (ctx.can('attendance.register') || (await visibleEmployee(ctx, e))) out.push(e);
  }
  return out.map(function (e) {
    return {
      id: e.id, name: e.first_name + ' ' + e.last_name, code: e.code || '', jobTitle: e.position_title || '', department: e.department_name || '',
      companyId: e.company_id, companyCode: e.company_code || '', left: e.status === 'terminated',
      photo: e.photo_key && e.photo_updated_at ? new Date(e.photo_updated_at).getTime() : null
    };
  });
}

// ── Registers ────────────────────────────────────────────────────────

// GET /api/attendance-register — the registers this person keeps or may see.
async function registers(ctx) {
  if (!ctx.can('attendance.register') && !seesKiosk(ctx)) fail('forbidden', 'Your role does not allow this (attendance.register).');
  var rows = (await pool.query(
    "SELECT r.id, r.name, r.created_at, " +
    "(SELECT count(*)::int FROM attendance_register_members m WHERE m.register_id = r.id) AS people, " +
    "(SELECT coalesce(json_agg(json_build_object('id', e.id, 'name', e.first_name || ' ' || e.last_name) ORDER BY e.first_name), '[]') " +
    " FROM attendance_register_keepers k JOIN employees e ON e.id = k.employee_id WHERE k.register_id = r.id) AS keepers, " +
    "(SELECT max(date)::text FROM attendance_register_marks x WHERE x.register_id = r.id) AS last_day " +
    'FROM attendance_registers r ORDER BY r.name')).rows;
  var me = ctx.employee ? ctx.employee.id : null;
  var mine = rows.filter(function (r) { return seesKiosk(ctx) || r.keepers.some(function (k) { return k.id === me; }); });
  return {
    canManage: isManager(ctx), seesKiosk: seesKiosk(ctx), editDays: EDIT_DAYS,
    registers: mine.map(function (r) {
      return { id: r.id, name: r.name, people: r.people, keepers: r.keepers, lastDay: r.last_day, keeper: r.keepers.some(function (k) { return k.id === me; }) };
    })
  };
}

// POST /api/attendance-register (new) and PUT /api/attendance-register/:id
// { name, memberIds, keeperIds } — attendance.adjust.
async function save(ctx, id, body) {
  if (!isManager(ctx)) fail('forbidden', 'Your role does not allow this action (attendance.adjust).');
  body = body || {};
  var name = String(body.name || '').trim().slice(0, 80);
  if (!name) fail('validation', 'Give the register a name.');
  var memberIds = uniq(body.memberIds), keeperIds = uniq(body.keeperIds);
  if (!keeperIds.length) fail('validation', 'Choose who keeps the register.');
  var people = (await pool.query('SELECT id, department_id, manager_id FROM employees WHERE id = ANY($1)', [memberIds.concat(keeperIds)])).rows;
  var byId = {}; people.forEach(function (p) { byId[p.id] = p; });
  for (var i = 0; i < memberIds.concat(keeperIds).length; i++) {
    var p = byId[memberIds.concat(keeperIds)[i]];
    if (!p) fail('validation', 'Someone chosen is not in the directory.');
    if (!(await visibleEmployee(ctx, p))) fail('forbidden', 'Someone chosen is outside the people you can see.');
  }
  var was = id ? await loadRegister(id) : null;
  if (id && !was) fail('notfound', 'Register not found.');
  var regId = id;
  await withTransaction(async function (client) {
    if (was) await client.query('UPDATE attendance_registers SET name = $2 WHERE id = $1', [id, name]);
    else regId = (await client.query('INSERT INTO attendance_registers (name, created_by) VALUES ($1, $2) RETURNING id', [name, ctx.employee ? ctx.employee.id : null])).rows[0].id;
    await client.query('DELETE FROM attendance_register_members WHERE register_id = $1 AND NOT (employee_id = ANY($2))', [regId, memberIds]);
    await client.query('INSERT INTO attendance_register_members (register_id, employee_id) SELECT $1, unnest($2::uuid[]) ON CONFLICT DO NOTHING', [regId, memberIds]);
    await client.query('DELETE FROM attendance_register_keepers WHERE register_id = $1', [regId]);
    await client.query('INSERT INTO attendance_register_keepers (register_id, employee_id) SELECT $1, unnest($2::uuid[]) ON CONFLICT DO NOTHING', [regId, keeperIds]);
    await audit(client, ctx, was ? 'attendance_register.update' : 'attendance_register.create', 'attendance_register', regId,
      (was ? 'Changed' : 'Started') + ' the attendance register "' + name + '": ' + memberIds.length + ' people, ' + keeperIds.length + ' keeper(s).');
  });
  return { id: regId };
}

// DELETE /api/attendance-register/:id — attendance.adjust. Its marks and
// checks go with it.
async function remove(ctx, id) {
  if (!isManager(ctx)) fail('forbidden', 'Your role does not allow this action (attendance.adjust).');
  var reg = await loadRegister(id);
  if (!reg) fail('notfound', 'Register not found.');
  await withTransaction(async function (client) {
    await client.query('DELETE FROM attendance_registers WHERE id = $1', [id]);
    await audit(client, ctx, 'attendance_register.delete', 'attendance_register', id, 'Removed the attendance register "' + reg.name + '".');
  });
  return { ok: true };
}

function uniq(list) {
  return (Array.isArray(list) ? list : []).map(String).filter(function (x, i, all) { return /^[0-9a-f-]{36}$/i.test(x) && all.indexOf(x) === i; });
}

// ── The kiosk side ───────────────────────────────────────────────────

// What the kiosk (and the rest of the OS) says for these people over
// [from, to]: { '<emp>|<date>': { in, out, status } }, approved leave and
// public holidays.
async function osSide(people, from, to) {
  var ids = people.map(function (p) { return p.id; });
  var kiosk = {}, leave = {}, holiday = {};
  if (!ids.length) return { kiosk: kiosk, leave: leave, holiday: holiday };
  (await pool.query(
    "SELECT employee_id, date::text AS date, clock_in, clock_out, status, source FROM attendance WHERE employee_id = ANY($1) AND date BETWEEN $2 AND $3 ORDER BY shift_no",
    [ids, from, to])).rows.forEach(function (r) {
    var k = r.employee_id + '|' + r.date;
    var came = r.status !== 'absent' && r.status !== 'leave' && r.status !== 'off';
    if (!kiosk[k]) kiosk[k] = { came: came, in: hm(r.clock_in), out: hm(r.clock_out), status: r.status, source: r.source };
    else if (came) { kiosk[k].came = true; if (!kiosk[k].in) kiosk[k].in = hm(r.clock_in); }
  });
  (await pool.query(
    "SELECT employee_id, greatest(start_date, $2::date)::text AS s, least(end_date, $3::date)::text AS e FROM leave_requests " +
    "WHERE status = 'approved' AND employee_id = ANY($1) AND start_date <= $3 AND end_date >= $2", [ids, from, to])).rows.forEach(function (l) {
    for (var d = l.s; d <= l.e; d = addDays(d, 1)) leave[l.employee_id + '|' + d] = true;
  });
  var cos = people.map(function (p) { return p.companyId; }).filter(Boolean);
  if (cos.length) {
    (await pool.query('SELECT company_id, date::text AS date, name FROM holidays WHERE company_id = ANY($1) AND date BETWEEN $2 AND $3', [cos, from, to])).rows.forEach(function (h) {
      holiday[h.company_id + '|' + h.date] = h.name;
    });
  }
  return { kiosk: kiosk, leave: leave, holiday: holiday };
}

// The disagreement on one person's day, if any: the kind, or null.
// `kept` is whether the register was filled in for anyone that day.
function disagreement(mark, k, onLeave, kept) {
  // A record the register itself made (HR confirmed the register) is not
  // the kiosk agreeing: the day stays listed, with what was found.
  var came = !!(k && k.came && k.source !== 'register');
  if (onLeave && (came || mark === 'P')) return 'leave_but_present';
  if (mark === 'A' && came) return 'absent_but_clocked';
  if (mark === 'P' && !came) return 'present_no_clock';
  if (mark === 'H' && came) return 'holiday_but_clocked';
  if (mark === 'O' && came) return 'off_but_clocked';
  if (mark === 'L' && !onLeave) return 'leave_not_in_os';
  if (!mark && came && kept) return 'clocked_not_marked';
  return null;
}

// ── Reading ──────────────────────────────────────────────────────────

// GET /api/attendance-register/:id/month?month=YYYY-MM — the register as
// the sheet showed it (people down, days across), and for managers the
// kiosk beside each mark, the disagreements and the totals.
async function month(ctx, id, monthKey) {
  var reg = await openable(ctx, id);
  monthKey = /^\d{4}-\d{2}$/.test(String(monthKey || '')) ? monthKey : todayISO().slice(0, 7);
  var from = monthKey + '-01';
  var to = addDays(iso(new Date(Date.UTC(Number(monthKey.slice(0, 4)), Number(monthKey.slice(5, 7)), 1))), -1);
  var people = await members(ctx, id);
  var marks = {};
  (await pool.query(
    'SELECT employee_id, date::text AS date, mark, note, source, entered_at, e.first_name || \' \' || e.last_name AS by_name ' +
    'FROM attendance_register_marks m LEFT JOIN employees e ON e.id = m.entered_by WHERE m.register_id = $1 AND m.date BETWEEN $2 AND $3', [id, from, to])).rows.forEach(function (m) {
    marks[m.employee_id + '|' + m.date] = { mark: m.mark, note: m.note, source: m.source, at: m.entered_at, by: m.by_name || '' };
  });
  var kiosk = seesKiosk(ctx);
  var os = kiosk ? await osSide(people, from, to) : { kiosk: {}, leave: {}, holiday: {} };
  var checks = kiosk ? await checksIn(id, from, to) : {};
  var today = todayISO();
  // The days: Monday to Saturday (as the sheet), and a Sunday anyone was marked or clocked in.
  var days = [];
  for (var d = from; d <= to; d = addDays(d, 1)) {
    var any = people.some(function (p) { return marks[p.id + '|' + d] || (os.kiosk[p.id + '|' + d] && os.kiosk[p.id + '|' + d].came); });
    if (weekday(d) !== 0 || any) days.push(d);
  }
  var keptDays = {};
  Object.keys(marks).forEach(function (k) { keptDays[k.split('|')[1]] = true; });
  var issues = [], wantShift = [];
  var rows = people.map(function (p) {
    var t = { P: 0, A: 0, H: 0, L: 0, O: 0, kiosk: 0, issues: 0 };
    var cells = {};
    days.forEach(function (dd) {
      var key = p.id + '|' + dd, m = marks[key] || null, k = os.kiosk[key] || null;
      if (m) t[m.mark]++;
      if (k && k.came) t.kiosk++;
      var cell = { mark: m ? m.mark : null, note: m ? m.note : '', by: m ? m.by : '', source: m ? m.source : null };
      if (kiosk) {
        var onLeave = !!os.leave[key];
        cell.kiosk = k ? { came: k.came, in: k.in, out: k.out, status: k.status, source: k.source } : null;
        cell.leave = onLeave;
        cell.holiday = os.holiday[p.companyId + '|' + dd] || null;
        var kind = dd <= today ? disagreement(cell.mark, k, onLeave, !!keptDays[dd]) : null;
        if (kind) {
          var ck = checks[key + '|' + kind] || null;
          cell.issue = { kind: kind, tone: KINDS[kind], checked: ck };
          if (!ck) t.issues++;
          issues.push({ employeeId: p.id, name: p.name, code: p.code, date: dd, kind: kind, tone: KINDS[kind], mark: cell.mark, kiosk: cell.kiosk, leave: onLeave, checked: ck });
          if (kind === 'present_no_clock') wantShift.push(issues[issues.length - 1]);
        }
      }
      cells[dd] = cell;
    });
    return { person: p, cells: cells, totals: t };
  });
  // The shift each "present, no clock-in" day would be clocked for.
  for (var w = 0; w < wantShift.length; w++) wantShift[w].shift = await shiftFor(wantShift[w].employeeId, wantShift[w].date);
  // Working days gone by with nothing on the register at all.
  var unfilled = days.filter(function (dd) { return dd < today && weekday(dd) !== 0 && !keptDays[dd]; });
  var started = Object.keys(keptDays).sort()[0] || null;
  return {
    register: { id: reg.id, name: reg.name }, month: monthKey, from: from, to: to, today: today, days: days, rows: rows,
    seesKiosk: kiosk, canManage: isManager(ctx), keeper: isKeeper(ctx, reg), editFrom: editFrom(ctx, reg),
    issues: kiosk ? issues.sort(function (a, b) { return Number(!!a.checked) - Number(!!b.checked) || toneRank(a.tone) - toneRank(b.tone) || b.date.localeCompare(a.date) || a.name.localeCompare(b.name); }) : [],
    // Days not filled in, once the register has been started (earlier days are history it never had).
    unfilled: started ? unfilled.filter(function (dd) { return dd >= started; }) : [],
    summary: summaryOf(rows, issues, days, keptDays, kiosk)
  };
}
function toneRank(t) { return t === 'bad' ? 0 : t === 'warn' ? 1 : 2; }
function summaryOf(rows, issues, days, keptDays, kiosk) {
  var compared = 0, agree = 0;
  rows.forEach(function (r) {
    days.forEach(function (d) {
      var c = r.cells[d];
      if (!kiosk || !c.mark) return;
      compared++;
      if (!c.issue) agree++;
    });
  });
  return {
    people: rows.length, daysKept: Object.keys(keptDays).length,
    open: issues.filter(function (i) { return !i.checked; }).length,
    serious: issues.filter(function (i) { return !i.checked && i.tone === 'bad'; }).length,
    checked: issues.filter(function (i) { return i.checked; }).length,
    agreeRate: kiosk && compared ? Math.round(agree / compared * 100) : null
  };
}

async function checksIn(id, from, to) {
  var out = {};
  (await pool.query(
    'SELECT c.employee_id, c.date::text AS date, c.kind, c.outcome, c.note, c.checked_at, e.first_name || \' \' || e.last_name AS by_name ' +
    'FROM attendance_register_checks c LEFT JOIN employees e ON e.id = c.checked_by WHERE c.register_id = $1 AND c.date BETWEEN $2 AND $3', [id, from, to])).rows.forEach(function (c) {
    out[c.employee_id + '|' + c.date + '|' + c.kind] = { outcome: c.outcome, note: c.note, by: c.by_name || '', at: c.checked_at };
  });
  return out;
}

// The earliest day this person may still change marks on.
function editFrom(ctx, reg) {
  if (isManager(ctx)) return null;
  return isKeeper(ctx, reg) ? addDays(todayISO(), -(EDIT_DAYS - 1)) : todayISO() + 'x';
}

// GET /api/attendance-register/:id/day?date= — one day, for entering it:
// the people and their marks (and, for managers, the kiosk).
async function day(ctx, id, date) {
  var reg = await openable(ctx, id);
  date = isDate(date) ? date : todayISO();
  var people = await members(ctx, id);
  var marks = {};
  (await pool.query('SELECT employee_id, mark, note FROM attendance_register_marks WHERE register_id = $1 AND date = $2', [id, date])).rows.forEach(function (m) { marks[m.employee_id] = m; });
  var kiosk = seesKiosk(ctx);
  var os = kiosk ? await osSide(people, date, date) : { kiosk: {}, leave: {}, holiday: {} };
  var kept = Object.keys(marks).length > 0;
  return {
    register: { id: reg.id, name: reg.name }, date: date, today: todayISO(), seesKiosk: kiosk, editFrom: editFrom(ctx, reg),
    canManage: isManager(ctx), keeper: isKeeper(ctx, reg),
    people: people.filter(function (p) { return !p.left || marks[p.id]; }).map(function (p) {
      var m = marks[p.id], key = p.id + '|' + date, k = os.kiosk[key] || null;
      var out = { person: p, mark: m ? m.mark : null, note: m ? m.note : '' };
      if (kiosk) {
        out.kiosk = k ? { came: k.came, in: k.in, out: k.out, status: k.status, source: k.source } : null;
        out.leave = !!os.leave[key];
        var kind = date <= todayISO() ? disagreement(out.mark, k, out.leave, kept) : null;
        out.issue = kind ? { kind: kind, tone: KINDS[kind] } : null;
      }
      return out;
    })
  };
}

// ── Writing ──────────────────────────────────────────────────────────

// POST /api/attendance-register/:id/marks { date, marks: [{ employeeId,
// mark (P/A/H/L/O, or null to clear), note }] } — a keeper (within the
// last EDIT_DAYS days) or a manager.
async function setMarks(ctx, id, body) {
  body = body || {};
  var reg = await loadRegister(id);
  if (!reg) fail('notfound', 'Register not found.');
  var keeper = isKeeper(ctx, reg), manager = isManager(ctx);
  if (!keeper && !manager) fail('forbidden', 'Only the register\'s keepers and managers can enter marks.');
  var date = String(body.date || '');
  if (!isDate(date)) fail('validation', 'Choose the day.');
  if (date > todayISO()) fail('validation', 'A day that has not come yet cannot be marked.');
  if (!manager && date < addDays(todayISO(), -(EDIT_DAYS - 1))) fail('forbidden', 'Marks older than ' + EDIT_DAYS + ' days can only be changed by HR.');
  var list = Array.isArray(body.marks) ? body.marks : [];
  if (!list.length) fail('validation', 'Nothing to save.');
  var on = {};
  (await pool.query('SELECT employee_id FROM attendance_register_members WHERE register_id = $1', [id])).rows.forEach(function (r) { on[r.employee_id] = true; });
  var clean = list.map(function (x) {
    var mark = x.mark === null || x.mark === '' || x.mark === undefined ? null : String(x.mark).toUpperCase();
    if (mark && MARKS.indexOf(mark) < 0) fail('validation', 'A mark is P, A, H, L or O.');
    if (!on[x.employeeId]) fail('validation', 'Someone is not on this register.');
    return { employeeId: x.employeeId, mark: mark, note: String(x.note || '').trim().slice(0, 300) };
  });
  var changed = 0;
  await withTransaction(async function (client) {
    for (var i = 0; i < clean.length; i++) {
      var c = clean[i];
      var was = (await client.query('SELECT mark, note FROM attendance_register_marks WHERE register_id = $1 AND employee_id = $2 AND date = $3', [id, c.employeeId, date])).rows[0];
      if (!c.mark) {
        if (was) { await client.query('DELETE FROM attendance_register_marks WHERE register_id = $1 AND employee_id = $2 AND date = $3', [id, c.employeeId, date]); changed++; }
        continue;
      }
      if (was && was.mark === c.mark && was.note === c.note) continue;
      await client.query(
        "INSERT INTO attendance_register_marks (register_id, employee_id, date, mark, note, source, entered_by, entered_at) VALUES ($1,$2,$3,$4,$5,'entry',$6, now()) " +
        "ON CONFLICT (register_id, employee_id, date) DO UPDATE SET mark = EXCLUDED.mark, note = EXCLUDED.note, source = 'entry', entered_by = EXCLUDED.entered_by, entered_at = now()",
        [id, c.employeeId, date, c.mark, c.note, ctx.employee ? ctx.employee.id : null]);
      changed++;
    }
    if (changed) await audit(client, ctx, 'attendance_register.marks', 'attendance_register', id, changed + ' mark(s) on "' + reg.name + '" for ' + date + '.');
  });
  return Object.assign(await day(ctx, id, date), { changed: changed });
}

// POST /api/attendance-register/:id/check { employeeId, date, kind,
// outcome, note } — a manager says what they found about a disagreement.
// A note is always needed: it is what the next person reads.
async function check(ctx, id, body) {
  if (!isManager(ctx)) fail('forbidden', 'Your role does not allow this action (attendance.adjust).');
  body = body || {};
  var reg = await loadRegister(id);
  if (!reg) fail('notfound', 'Register not found.');
  if (!KINDS[body.kind]) fail('validation', 'Unknown kind of disagreement.');
  if (!isDate(body.date)) fail('validation', 'Choose the day.');
  var reopen = body.outcome === null || body.outcome === '';
  if (!reopen && OUTCOMES.indexOf(body.outcome) < 0) fail('validation', 'Say what you found.');
  var note = String(body.note || '').trim().slice(0, 500);
  if (!reopen && note.length < 3) fail('validation', 'Write a short note on what you found.');
  var on = (await pool.query('SELECT 1 FROM attendance_register_members WHERE register_id = $1 AND employee_id = $2', [id, body.employeeId])).rows.length;
  if (!on) fail('validation', 'That person is not on this register.');
  // Present on the register with no clock-in, and HR says the register is
  // right: they are clocked in and out for their shift that day.
  var clockThem = !reopen && body.kind === 'present_no_clock' && body.outcome === 'register_right';
  var shift = clockThem ? await shiftFor(body.employeeId, body.date) : null;
  var clocked = null;
  await withTransaction(async function (client) {
    // Whatever the register clocked before for this day goes when it is
    // opened again, or found otherwise.
    if (body.kind === 'present_no_clock' && !clockThem) {
      await client.query("DELETE FROM attendance WHERE employee_id = $1 AND date = $2 AND source = 'register'", [body.employeeId, body.date]);
    }
    if (clockThem) clocked = await clockFromRegister(client, ctx, body.employeeId, body.date, shift, note);
    if (reopen) {
      await client.query('DELETE FROM attendance_register_checks WHERE register_id = $1 AND employee_id = $2 AND date = $3 AND kind = $4', [id, body.employeeId, body.date, body.kind]);
    } else {
      await client.query(
        'INSERT INTO attendance_register_checks (register_id, employee_id, date, kind, outcome, note, checked_by) VALUES ($1,$2,$3,$4,$5,$6,$7) ' +
        'ON CONFLICT (register_id, employee_id, date, kind) DO UPDATE SET outcome = EXCLUDED.outcome, note = EXCLUDED.note, checked_by = EXCLUDED.checked_by, checked_at = now()',
        [id, body.employeeId, body.date, body.kind, body.outcome, note, ctx.employee ? ctx.employee.id : null]);
    }
    await audit(client, ctx, 'attendance_register.check', 'attendance_register', id,
      (reopen ? 'Reopened' : 'Looked into') + ' a register/kiosk disagreement (' + body.kind + ') on ' + body.date + (reopen ? '.' : ': ' + body.outcome + ' — ' + note) +
      (clocked ? ' Clocked in and out from the register' + (clocked.in ? ' ' + clocked.in + '–' + clocked.out : ' (no shift on record, so no times)') + '.' : ''));
  });
  return { ok: true, clocked: clocked };
}

// The shift someone was due to work on a day: their restaurant rota shift,
// else a shift-board place they took, else their shift template, else the
// shift times on their own record. { starts, ends, from } or null.
async function shiftFor(employeeId, date) {
  var r = (await pool.query("SELECT starts, ends FROM restaurant_rota_shifts WHERE employee_id = $1 AND day = $2 ORDER BY starts LIMIT 1", [employeeId, date])).rows[0];
  if (r) return { starts: hm(r.starts), ends: hm(r.ends), from: 'rota' };
  r = (await pool.query('SELECT starts, ends FROM shift_slots WHERE employee_id = $1 AND day = $2 ORDER BY starts LIMIT 1', [employeeId, date])).rows[0];
  if (r) return { starts: hm(r.starts), ends: hm(r.ends), from: 'board' };
  r = (await pool.query('SELECT s.start_time, s.end_time, e.shift_start, e.shift_end FROM employees e LEFT JOIN shifts s ON s.id = e.shift_id WHERE e.id = $1', [employeeId])).rows[0];
  if (r && r.start_time && r.end_time) return { starts: hm(r.start_time), ends: hm(r.end_time), from: 'shift' };
  if (r && r.shift_start && r.shift_end) return { starts: hm(r.shift_start), ends: hm(r.shift_end), from: 'record' };
  return null;
}

// The attendance record the register makes: present, in and out at the
// shift's times (out the next day for a shift through midnight), marked
// as coming from the register. A record already there for the day (an
// absence, say) is turned into this one.
async function clockFromRegister(client, ctx, employeeId, date, shift, note) {
  var inT = shift ? shift.starts : null, outT = shift ? shift.ends : null;
  var outDate = shift && outT <= inT ? addDays(date, 1) : null;
  var why = ('From the supervisor\'s register: ' + note).slice(0, 200);
  var was = (await client.query('SELECT id FROM attendance WHERE employee_id = $1 AND date = $2 ORDER BY shift_no LIMIT 1', [employeeId, date])).rows[0];
  if (was) {
    await client.query(
      "UPDATE attendance SET clock_in = $2, clock_out = $3, clock_out_date = $4, status = 'present', source = 'register', note = $5, adjusted_by = $6, auto_clocked_out = false WHERE id = $1",
      [was.id, inT, outT, outDate, why, ctx.employee ? ctx.employee.id : null]);
  } else {
    await client.query(
      "INSERT INTO attendance (employee_id, date, clock_in, clock_out, clock_out_date, status, source, note, adjusted_by, shift_no) VALUES ($1,$2,$3,$4,$5,'present','register',$6,$7,1)",
      [employeeId, date, inT, outT, outDate, why, ctx.employee ? ctx.employee.id : null]);
  }
  return { in: inT, out: outT, from: shift ? shift.from : null };
}

// ── The old spreadsheet ──────────────────────────────────────────────
//
// The supervisor's Google Sheet, downloaded as .xlsx: one tab a month,
// "S/N | NAME | ID | <a column a day> | total". A tab is recognised by a
// heading row with NAME and ID and at least five dates. People are matched
// by their ID (the employee code), else by their full name. Only P, A, H
// (and L, O) are read; a day already on the register keeps what is there.

function cellText(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    if ('result' in v) return cellText(v.result);
    if (Array.isArray(v.richText)) return v.richText.map(function (t) { return t.text; }).join('');
    if ('text' in v) return String(v.text);
    return '';
  }
  return String(v);
}
// A heading cell as a date: a real date, a day number, or "12/1/26" (month first, as the sheet).
function headDate(v) {
  if (v && typeof v === 'object' && !(v instanceof Date) && 'result' in v) v = v.result;
  if (v instanceof Date) return iso(v);
  if (typeof v === 'number' && v > 30000 && v < 80000) return iso(new Date(Date.UTC(1899, 11, 30) + v * 86400000));
  var m = String(v || '').trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
  if (!m) return null;
  var y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  var d = y + '-' + String(m[1]).padStart(2, '0') + '-' + String(m[2]).padStart(2, '0');
  return isDate(d) ? d : null;
}
function norm(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); }
function codeKey(s) { var t = String(s || '').trim().toLowerCase(); var digits = t.replace(/\D+/g, ''); return digits ? digits.replace(/^0+/, '') : t; }

async function readWorkbook(file) {
  if (!file || !file.buffer) fail('validation', 'Choose the .xlsx file.');
  var wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(file.buffer); } catch (e) { fail('validation', 'That file could not be read as an Excel workbook (.xlsx).'); }
  var rows = [];
  wb.eachSheet(function (ws) {
    var head = null;
    for (var r = 1; r <= Math.min(ws.rowCount, 6) && !head; r++) {
      var vals = ws.getRow(r).values, nameCol = null, idCol = null, dates = {};
      for (var c = 1; c < vals.length; c++) {
        var t = norm(cellText(vals[c]));
        if (t === 'name') nameCol = c;
        else if (t === 'id' || t === 'staff id' || t === 'code') idCol = c;
        else { var d = headDate(vals[c]); if (d) dates[c] = d; }
      }
      if (nameCol && Object.keys(dates).length >= 5) head = { row: r, nameCol: nameCol, idCol: idCol, dates: dates };
    }
    if (!head) return;
    for (var rr = head.row + 1; rr <= ws.rowCount; rr++) {
      var v = ws.getRow(rr).values;
      var name = cellText(v[head.nameCol]).replace(/\s+/g, ' ').trim();
      if (!name || /^total/i.test(name)) continue;
      var code = head.idCol ? cellText(v[head.idCol]).trim() : '';
      Object.keys(head.dates).forEach(function (c) {
        var m = cellText(v[c]).trim().toUpperCase();
        if (MARKS.indexOf(m) >= 0) rows.push({ sheet: ws.name, name: name, code: code, date: head.dates[c], mark: m });
      });
    }
  });
  return rows;
}

async function plan(ctx, id, file) {
  if (!isManager(ctx)) fail('forbidden', 'Your role does not allow this action (attendance.adjust).');
  var reg = await loadRegister(id);
  if (!reg) fail('notfound', 'Register not found.');
  var rows = await readWorkbook(file);
  if (!rows.length) fail('validation', 'No month tab with NAME, ID and dates across was found in that workbook.');
  var emps = (await pool.query("SELECT id, first_name, last_name, code, department_id, manager_id FROM employees")).rows;
  var byCode = {}, byName = {};
  emps.forEach(function (e) {
    if (e.code) byCode[codeKey(e.code)] = e;
    var n = norm(e.first_name + ' ' + e.last_name);
    byName[n] = byName[n] === undefined ? e : null;
  });
  var people = {}, unmatched = {};
  rows.forEach(function (r) {
    var key = r.code + '|' + r.name;
    if (people[key] === undefined) {
      var e = (r.code && byCode[codeKey(r.code)]) || byName[norm(r.name)] || null;
      people[key] = e;
      if (!e) unmatched[key] = { name: r.name, code: r.code, marks: 0 };
    }
    if (!people[key]) unmatched[key].marks++;
    r.employee = people[key];
  });
  var matched = rows.filter(function (r) { return r.employee; });
  // Only those this person may see.
  var seen = {};
  for (var i = 0; i < matched.length; i++) {
    var e = matched[i].employee;
    if (seen[e.id] === undefined) seen[e.id] = await visibleEmployee(ctx, e);
  }
  matched = matched.filter(function (r) { return seen[r.employee.id]; });
  var existing = {};
  if (matched.length) {
    (await pool.query('SELECT employee_id, date::text AS date, mark FROM attendance_register_marks WHERE register_id = $1 AND employee_id = ANY($2)',
      [id, Object.keys(seen).filter(function (k) { return seen[k]; })])).rows.forEach(function (m) { existing[m.employee_id + '|' + m.date] = m.mark; });
  }
  var fresh = [], same = 0, differ = 0, months = {};
  var dup = {};
  matched.forEach(function (r) {
    var k = r.employee.id + '|' + r.date;
    if (dup[k]) return;
    dup[k] = true;
    months[r.sheet] = (months[r.sheet] || 0) + 1;
    if (existing[k] === undefined) fresh.push(r);
    else if (existing[k] === r.mark) same++;
    else differ++;
  });
  var onReg = {};
  (await pool.query('SELECT employee_id FROM attendance_register_members WHERE register_id = $1', [id])).rows.forEach(function (m) { onReg[m.employee_id] = true; });
  var newPeople = Object.keys(seen).filter(function (k) { return seen[k] && !onReg[k]; });
  return {
    reg: reg, fresh: fresh, newPeople: newPeople,
    preview: {
      tabs: Object.keys(months).map(function (s) { return { name: s, marks: months[s] }; }),
      people: Object.keys(seen).filter(function (k) { return seen[k]; }).length,
      newPeople: newPeople.length, toAdd: fresh.length, same: same, kept: differ,
      unmatched: Object.keys(unmatched).map(function (k) { return unmatched[k]; }).sort(function (a, b) { return b.marks - a.marks; }),
      from: fresh.length ? fresh.map(function (r) { return r.date; }).sort()[0] : null,
      to: fresh.length ? fresh.map(function (r) { return r.date; }).sort().slice(-1)[0] : null
    }
  };
}

// POST /api/attendance-register/:id/import/preview — what the workbook holds.
async function importPreview(ctx, id, file) { return (await plan(ctx, id, file)).preview; }

// POST /api/attendance-register/:id/import — bring it in: the people it
// names onto the register, and every mark not already there.
async function importRun(ctx, id, file) {
  var p = await plan(ctx, id, file);
  await withTransaction(async function (client) {
    if (p.newPeople.length) await client.query('INSERT INTO attendance_register_members (register_id, employee_id) SELECT $1, unnest($2::uuid[]) ON CONFLICT DO NOTHING', [id, p.newPeople]);
    for (var i = 0; i < p.fresh.length; i += 500) {
      var part = p.fresh.slice(i, i + 500);
      await client.query(
        "INSERT INTO attendance_register_marks (register_id, employee_id, date, mark, source, entered_by) " +
        "SELECT $1, x.e, x.d, x.m, 'import', $5 FROM unnest($2::uuid[], $3::date[], $4::text[]) AS x(e, d, m) ON CONFLICT DO NOTHING",
        [id, part.map(function (r) { return r.employee.id; }), part.map(function (r) { return r.date; }), part.map(function (r) { return r.mark; }), ctx.employee ? ctx.employee.id : null]);
    }
    await audit(client, ctx, 'attendance_register.import', 'attendance_register', id,
      'Brought ' + p.fresh.length + ' mark(s) for ' + p.preview.people + ' people into "' + p.reg.name + '" from the spreadsheet.');
  });
  return Object.assign(p.preview, { added: p.fresh.length });
}

module.exports = {
  registers: registers, save: save, remove: remove, month: month, day: day, setMarks: setMarks, check: check,
  importPreview: importPreview, importRun: importRun, disagreement: disagreement, shiftFor: shiftFor, KINDS: KINDS, EDIT_DAYS: EDIT_DAYS
};
