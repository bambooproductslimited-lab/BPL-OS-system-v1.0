var { pool, withTransaction } = require('../db/pool');
var { fail } = require('../utils/errors');
var { audit } = require('../utils/audit');
var { notify } = require('../utils/notify');

// The shift board (migration 0237): a restaurant's shifts, each with its
// day, start, end and pay, for its staff to work.
//  - Management (OS → People → Shift board) sets the kinds of shift: a name,
//    the times, what the shift pays, how many people and which weekdays.
//    Each day gets its places from them by itself, a few weeks ahead.
//  - The first weeks (managed_weeks, 2 unless changed) are filled by
//    management, by hand or copied from the week before.
//  - From the week after, the staff pick their own on the staff page
//    (staffPage.service.js): a place taken is gone for everyone else, at
//    once (the database takes only the first). Someone who picked a shift
//    may give it back until give_back_hours before it starts; one given to
//    them by management only management can change.
//  - What a shift pays is the person's pay for that day: on the payslip the
//    shifts they worked (clocked in that day) are paid at the shift's amount
//    instead of their daily rate (payroll.service.js, forSlip below).
// Someone who leaves has their shifts from that day freed
// (employees.service.js closeAccess).

var DAY = /^\d{4}-\d{2}-\d{2}$/;
var TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
function text(v, max) { return String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max); }
function today() { return new Date().toISOString().slice(0, 10); }
function dayText(d) { return d == null ? null : (d instanceof Date ? d.toISOString() : String(d)).slice(0, 10); }
function addDays(day, n) { var d = new Date(day + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function mondayOf(day) { var d = new Date((DAY.test(String(day || '')) ? day : today()) + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); }
function hm(t) { return t ? String(t).slice(0, 5) : null; }
function mins(t) { return Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)); }
function round2(n) { return Math.round(Number(n || 0) * 100) / 100; }
function uuidOr(v) { return /^[0-9a-f-]{36}$/i.test(String(v || '')) ? v : null; }
function nameOf(f, l) { return ((f || '') + ' ' + (l || '')).trim(); }
// Hours of a shift; past midnight when it ends before it starts.
function hoursOf(starts, ends) { var a = mins(starts), b = mins(ends); return round2(((b > a ? b : b + 1440) - a) / 60); }
// Do two shifts on the same day overlap?
function overlap(a, b) {
  var a1 = mins(a.starts), a2 = mins(a.ends), b1 = mins(b.starts), b2 = mins(b.ends);
  if (a2 <= a1) a2 += 1440;
  if (b2 <= b1) b2 += 1440;
  return a1 < b2 && b1 < a2;
}

function canManage(ctx) { return ctx.can('employee.write') || ctx.can('attendance.adjust'); }
function needManage(ctx) { if (!canManage(ctx)) fail('forbidden', 'Your role does not allow this action (employee.write).'); }

async function companyOf(id) {
  var c = (await pool.query('SELECT id, name, code FROM companies WHERE id = $1', [uuidOr(id)])).rows[0];
  if (!c) fail('invalid', 'Pick the restaurant or company.');
  return c;
}
async function settingsOf(companyId, db) {
  var r = (await (db || pool).query('SELECT * FROM shift_boards WHERE company_id = $1', [companyId])).rows[0];
  return r ? { startsOn: dayText(r.starts_on), managedWeeks: r.managed_weeks, weeksAhead: r.weeks_ahead, giveBackHours: r.give_back_hours, pickFrom: addDays(mondayOf(dayText(r.starts_on)), r.managed_weeks * 7) } : null;
}
// The first day the staff pick their own: the week after management's weeks.
function pickFromOf(s) { return s ? s.pickFrom : null; }

function shiftOut(r) {
  return { id: r.id, name: r.name, starts: hm(r.starts), ends: hm(r.ends), hours: hoursOf(hm(r.starts), hm(r.ends)), pay: round2(r.pay), places: r.places, weekdays: (r.weekdays || []).map(Number), role: r.role || '', active: r.active };
}
function slotOut(r, s) {
  var day = dayText(r.day);
  return {
    id: r.id, shiftId: r.shift_id, day: day, place: r.place, name: r.name, starts: hm(r.starts), ends: hm(r.ends), hours: hoursOf(hm(r.starts), hm(r.ends)), pay: round2(r.pay), role: r.role || '',
    employee: r.employee_id ? { id: r.employee_id, name: nameOf(r.first_name, r.last_name) } : null,
    takenBy: r.taken_by || null, takenAt: r.taken_at || null,
    phase: s && day >= s.pickFrom ? 'staff' : 'managed',
    worked: r.worked == null ? null : !!r.worked
  };
}

// Each active kind of shift gets its places on each of its weekdays from
// the board's start, from..to; places no longer wanted (fewer places, a
// weekday dropped, a shift taken off) go when nobody has them yet. Untaken
// future places follow a change of times or pay; taken ones keep what was
// agreed.
async function ensureSlots(db, companyId, from, to) {
  var s = await settingsOf(companyId, db);
  if (!s) return;
  if (from < s.startsOn) from = s.startsOn;
  if (to < from) return;
  var shifts = (await db.query('SELECT * FROM shift_board_shifts WHERE company_id = $1', [companyId])).rows;
  for (var d = from; d <= to; d = addDays(d, 1)) {
    var wd = new Date(d + 'T00:00:00Z').getUTCDay();
    for (var i = 0; i < shifts.length; i++) {
      var t = shifts[i];
      var want = t.active && (t.weekdays || []).map(Number).indexOf(wd) >= 0 ? t.places : 0;
      for (var p = 1; p <= want; p++) {
        await db.query(
          'INSERT INTO shift_slots (company_id, shift_id, day, place, name, starts, ends, pay, role) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (shift_id, day, place) DO NOTHING',
          [companyId, t.id, d, p, t.name, t.starts, t.ends, t.pay, t.role]);
      }
      if (d >= today()) {
        await db.query('DELETE FROM shift_slots WHERE shift_id = $1 AND day = $2 AND place > $3 AND employee_id IS NULL', [t.id, d, want]);
        await db.query('UPDATE shift_slots SET name = $3, starts = $4, ends = $5, pay = $6, role = $7, updated_at = now() WHERE shift_id = $1 AND day = $2 AND employee_id IS NULL ' +
          'AND (name, starts, ends, pay, role) IS DISTINCT FROM ($3, $4, $5, $6, $7)', [t.id, d, t.name, t.starts, t.ends, t.pay, t.role]);
      }
    }
  }
}

var SLOT_SEL = 'SELECT s.*, e.first_name, e.last_name, ' +
  '(SELECT bool_or(a.clock_in IS NOT NULL) FROM attendance a WHERE a.employee_id = s.employee_id AND a.date = s.day) AS worked ' +
  'FROM shift_slots s LEFT JOIN employees e ON e.id = s.employee_id ';

async function staffOf(companyId) {
  return (await pool.query(
    "SELECT e.id, e.first_name, e.last_name, e.position_title, e.photo_key, e.photo_updated_at FROM employees e JOIN departments d ON d.id = e.department_id " +
    "WHERE d.company_id = $1 AND e.status = 'active' ORDER BY e.first_name, e.last_name", [companyId])).rows
    .map(function (e) { return { id: e.id, name: nameOf(e.first_name, e.last_name), position: e.position_title || '', photo: e.photo_key && e.photo_updated_at ? new Date(e.photo_updated_at).getTime() : null }; });
}

// GET /api/shift-board/companies — the companies to put a board on: those
// with one first, then the restaurants (a menu on the till), then the rest.
async function companies(ctx) {
  needManage(ctx);
  return (await pool.query(
    "SELECT c.id, c.code, c.name, EXISTS (SELECT 1 FROM shift_boards b WHERE b.company_id = c.id) AS has_board, " +
    "EXISTS (SELECT 1 FROM restaurant_menu_items m WHERE m.company_id = c.id) AS restaurant, " +
    "(SELECT count(*)::int FROM employees e JOIN departments d ON d.id = e.department_id WHERE d.company_id = c.id AND e.status = 'active') AS staff " +
    'FROM companies c ORDER BY 4 DESC, 5 DESC, c.name')).rows
    .map(function (c) { return { id: c.id, code: c.code, name: c.name, hasBoard: c.has_board, restaurant: c.restaurant, staff: c.staff }; });
}

// GET /api/shift-board?company=&week= — a company's board for a week: its
// settings, kinds of shift, staff, and each day's places.
async function board(ctx, companyId, weekOf) {
  needManage(ctx);
  var c = await companyOf(companyId);
  var s = await settingsOf(c.id);
  var from = mondayOf(weekOf), to = addDays(from, 6);
  if (s) await withTransaction(function (db) { return ensureSlots(db, c.id, from, to); });
  var shifts = (await pool.query('SELECT * FROM shift_board_shifts WHERE company_id = $1 ORDER BY active DESC, starts, name', [c.id])).rows.map(shiftOut);
  var slots = (await pool.query(SLOT_SEL + 'WHERE s.company_id = $1 AND s.day BETWEEN $2 AND $3 ORDER BY s.day, s.starts, s.name, s.place', [c.id, from, to])).rows.map(function (r) { return slotOut(r, s); });
  var staff = await staffOf(c.id);
  var people = {};
  slots.forEach(function (x) {
    if (!x.employee) return;
    var p = people[x.employee.id] = people[x.employee.id] || { id: x.employee.id, name: x.employee.name, shifts: 0, hours: 0, pay: 0, picked: 0 };
    p.shifts += 1; p.hours = round2(p.hours + x.hours); p.pay = round2(p.pay + x.pay); if (x.takenBy === 'self') p.picked += 1;
  });
  var filled = slots.filter(function (x) { return x.employee; });
  return {
    company: c, settings: s, week: { from: from, to: to }, today: today(),
    shifts: shifts, staff: staff, slots: slots,
    people: Object.keys(people).map(function (k) { return people[k]; }).sort(function (a, b) { return b.pay - a.pay || a.name.localeCompare(b.name); }),
    totals: { places: slots.length, filled: filled.length, open: slots.length - filled.length, pay: round2(filled.reduce(function (a, x) { return a + x.pay; }, 0)), picked: filled.filter(function (x) { return x.takenBy === 'self'; }).length }
  };
}

// PUT /api/shift-board/settings { companyId, startsOn, managedWeeks, weeksAhead, giveBackHours }
async function saveSettings(ctx, p) {
  needManage(ctx);
  p = p || {};
  var c = await companyOf(p.companyId);
  var was = await settingsOf(c.id);
  var startsOn = DAY.test(String(p.startsOn || '')) ? p.startsOn : was ? was.startsOn : mondayOf(today());
  var n = function (v, lo, hi, d) { var x = Math.round(Number(v)); return v === undefined || v === null || v === '' || !(x >= lo && x <= hi) ? d : x; };
  var managed = n(p.managedWeeks, 0, 12, was ? was.managedWeeks : 2);
  var ahead = n(p.weeksAhead, 1, 12, was ? was.weeksAhead : 4);
  var back = n(p.giveBackHours, 0, 168, was ? was.giveBackHours : 24);
  await pool.query(
    'INSERT INTO shift_boards (company_id, starts_on, managed_weeks, weeks_ahead, give_back_hours, updated_by, updated_at) VALUES ($1,$2,$3,$4,$5,$6,now()) ' +
    'ON CONFLICT (company_id) DO UPDATE SET starts_on = $2, managed_weeks = $3, weeks_ahead = $4, give_back_hours = $5, updated_by = $6, updated_at = now()',
    [c.id, startsOn, managed, ahead, back, ctx.employee.id]);
  await audit(pool, ctx, 'shiftboard.settings', 'company', c.id, 'Shift board for ' + c.name + ': from ' + startsOn + ', management fills ' + managed + ' week(s), open ' + ahead + ' week(s) ahead.');
  return settingsOf(c.id);
}

function readShift(p) {
  var name = text(p.name, 40);
  if (name.length < 2) fail('invalid', 'Name the shift, such as Morning or Evening.');
  if (!TIME.test(String(p.starts || '')) || !TIME.test(String(p.ends || ''))) fail('invalid', 'Give the shift a start and an end time.');
  if (p.starts === p.ends) fail('invalid', 'The shift must end at another time than it starts.');
  var pay = Number(p.pay);
  if (!(pay >= 0) || pay > 100000) fail('invalid', 'Say what the shift pays.');
  var places = Math.round(Number(p.places || 1));
  if (!(places >= 1 && places <= 50)) fail('invalid', 'How many people on this shift? 1 to 50.');
  var weekdays = Array.from(new Set((Array.isArray(p.weekdays) ? p.weekdays : [0, 1, 2, 3, 4, 5, 6]).map(Number).filter(function (d) { return d >= 0 && d <= 6; }))).sort();
  if (!weekdays.length) fail('invalid', 'Pick the days of the week it runs.');
  return { name: name, starts: p.starts, ends: p.ends, pay: round2(pay), places: places, weekdays: weekdays, role: text(p.role, 40) };
}

// POST /api/shift-board/shifts { companyId, name, starts, ends, pay, places, weekdays, role }
// PUT  /api/shift-board/shifts/:id (same, and active)
async function saveShift(ctx, id, p) {
  needManage(ctx);
  p = p || {};
  var f = readShift(p);
  var row;
  if (id) {
    var was = (await pool.query('SELECT * FROM shift_board_shifts WHERE id = $1', [uuidOr(id)])).rows[0];
    if (!was) fail('notfound', 'That shift is gone.');
    row = (await pool.query(
      'UPDATE shift_board_shifts SET name = $2, starts = $3, ends = $4, pay = $5, places = $6, weekdays = $7, role = $8, active = $9, updated_at = now() WHERE id = $1 RETURNING *',
      [was.id, f.name, f.starts, f.ends, f.pay, f.places, f.weekdays, f.role, p.active === undefined ? was.active : p.active !== false])).rows[0];
  } else {
    var c = await companyOf(p.companyId);
    if (!(await settingsOf(c.id))) await saveSettings(ctx, { companyId: c.id });
    row = (await pool.query(
      'INSERT INTO shift_board_shifts (company_id, name, starts, ends, pay, places, weekdays, role, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *',
      [c.id, f.name, f.starts, f.ends, f.pay, f.places, f.weekdays, f.role, ctx.employee.id])).rows[0];
  }
  // The places from today on follow at once.
  var s = await settingsOf(row.company_id);
  await withTransaction(function (db) { return ensureSlots(db, row.company_id, today(), addDays(mondayOf(today()), (s.weeksAhead + 1) * 7 - 1)); });
  await audit(pool, ctx, 'shiftboard.shift', 'shift_board_shift', row.id, (id ? 'Changed' : 'Added') + ' shift ' + f.name + ' ' + f.starts + '–' + f.ends + ', pays ' + f.pay + ', ' + f.places + ' place(s).');
  return shiftOut(row);
}

// DELETE /api/shift-board/shifts/:id — taken off: its open places from today
// go; places someone has already taken stay until changed by hand.
async function removeShift(ctx, id) {
  needManage(ctx);
  var row = (await pool.query('UPDATE shift_board_shifts SET active = false, updated_at = now() WHERE id = $1 RETURNING *', [uuidOr(id)])).rows[0];
  if (!row) fail('notfound', 'That shift is gone.');
  await pool.query('DELETE FROM shift_slots WHERE shift_id = $1 AND day >= current_date AND employee_id IS NULL', [row.id]);
  await audit(pool, ctx, 'shiftboard.shift', 'shift_board_shift', row.id, 'Took shift ' + row.name + ' off the board.');
  return { ok: true };
}

// Someone may take a place: on the staff of its company, and not on
// another shift that day that overlaps it.
async function checkFree(db, slot, employeeId) {
  var e = (await db.query("SELECT e.id, e.first_name, e.last_name, e.status, d.company_id FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.id = $1", [employeeId])).rows[0];
  if (!e || e.status !== 'active') fail('invalid', 'Pick someone on the staff.');
  if (e.company_id !== slot.company_id) fail('invalid', e.first_name + ' is not on this restaurant\'s staff.');
  var same = (await db.query('SELECT name, starts, ends FROM shift_slots WHERE employee_id = $1 AND day = $2 AND id <> $3', [employeeId, slot.day, slot.id])).rows;
  var clash = same.find(function (o) { return overlap({ starts: hm(o.starts), ends: hm(o.ends) }, { starts: hm(slot.starts), ends: hm(slot.ends) }); });
  if (clash) fail('conflict', nameOf(e.first_name, e.last_name) + ' is already on ' + clash.name + ' (' + hm(clash.starts) + '–' + hm(clash.ends) + ') that day.');
  var leave = (await db.query("SELECT 1 FROM leave_requests WHERE employee_id = $1 AND status = 'approved' AND $2::date BETWEEN start_date AND end_date", [employeeId, slot.day])).rows[0];
  if (leave) fail('conflict', nameOf(e.first_name, e.last_name) + ' is on leave that day.');
  return e;
}

// POST /api/shift-board/slots/:id/assign { employeeId } — management puts
// someone on a place (or takes them off: employeeId null).
async function assign(ctx, slotId, employeeId) {
  needManage(ctx);
  var out = await withTransaction(async function (db) {
    var slot = (await db.query('SELECT * FROM shift_slots WHERE id = $1 FOR UPDATE', [uuidOr(slotId)])).rows[0];
    if (!slot) fail('notfound', 'That place is gone.');
    var day = dayText(slot.day);
    if (!employeeId) {
      if (slot.employee_id) await notify(db, slot.employee_id, '🗓️ Shift taken off', 'You are no longer on ' + slot.name + ' on ' + day + ' (' + hm(slot.starts) + '–' + hm(slot.ends) + ').', '/staff');
      await db.query('UPDATE shift_slots SET employee_id = NULL, taken_by = NULL, taken_at = NULL, assigned_by = $2, updated_at = now() WHERE id = $1', [slot.id, ctx.employee.id]);
      return { slot: slot, who: null };
    }
    var e = await checkFree(db, slot, uuidOr(employeeId));
    await db.query("UPDATE shift_slots SET employee_id = $2, taken_by = 'manager', taken_at = now(), assigned_by = $3, updated_at = now() WHERE id = $1", [slot.id, e.id, ctx.employee.id]);
    if (slot.employee_id && slot.employee_id !== e.id) await notify(db, slot.employee_id, '🗓️ Shift taken off', 'You are no longer on ' + slot.name + ' on ' + day + '.', '/staff');
    await notify(db, e.id, '🗓️ Shift for you', slot.name + ' on ' + day + ', ' + hm(slot.starts) + '–' + hm(slot.ends) + ' (pays GHS ' + round2(slot.pay) + ').', '/staff');
    return { slot: slot, who: e };
  });
  await audit(pool, ctx, 'shiftboard.assign', 'shift_slot', out.slot.id, out.who ? 'Put ' + nameOf(out.who.first_name, out.who.last_name) + ' on ' + out.slot.name + ' ' + dayText(out.slot.day) + '.' : 'Cleared ' + out.slot.name + ' ' + dayText(out.slot.day) + '.');
  return { ok: true };
}

// POST /api/shift-board/copy-week { companyId, week } — each open place this
// week gets whoever had the same place a week before, if they are free.
async function copyWeek(ctx, p) {
  needManage(ctx);
  p = p || {};
  var c = await companyOf(p.companyId);
  var from = mondayOf(p.week), to = addDays(from, 6);
  var copied = 0, skipped = 0;
  await withTransaction(async function (db) {
    await ensureSlots(db, c.id, from, to);
    var open = (await db.query('SELECT * FROM shift_slots WHERE company_id = $1 AND day BETWEEN $2 AND $3 AND employee_id IS NULL AND shift_id IS NOT NULL ORDER BY day, starts', [c.id, from, to])).rows;
    for (var i = 0; i < open.length; i++) {
      var slot = open[i];
      var before = (await db.query('SELECT employee_id FROM shift_slots WHERE shift_id = $1 AND place = $2 AND day = $3 AND employee_id IS NOT NULL', [slot.shift_id, slot.place, addDays(dayText(slot.day), -7)])).rows[0];
      if (!before) continue;
      try {
        await db.query('SAVEPOINT copy_one');
        await checkFree(db, slot, before.employee_id);
        await db.query("UPDATE shift_slots SET employee_id = $2, taken_by = 'manager', taken_at = now(), assigned_by = $3, updated_at = now() WHERE id = $1", [slot.id, before.employee_id, ctx.employee.id]);
        await db.query('RELEASE SAVEPOINT copy_one');
        copied++;
      } catch (e) { await db.query('ROLLBACK TO SAVEPOINT copy_one'); skipped++; }
    }
  });
  await audit(pool, ctx, 'shiftboard.copy', 'company', c.id, 'Copied last week\'s shifts into the week of ' + from + ' (' + copied + ' place(s)).');
  return { copied: copied, skipped: skipped };
}

// ── the staff page ─────────────────────────────────────────────────────

async function companyOfEmployee(e) {
  var r = (await pool.query('SELECT d.company_id, c.name FROM departments d JOIN companies c ON c.id = d.company_id WHERE d.id = $1', [e.department_id])).rows[0];
  return r || null;
}

// The staff page's Shifts tab: their shifts to come (and those this month,
// with what they paid), and the places they may pick from — the weeks after
// management's, up to weeks_ahead from now.
async function forStaff(e) {
  var c = await companyOfEmployee(e);
  var s = c ? await settingsOf(c.company_id) : null;
  if (!s) return { board: false };
  var now = today();
  var until = addDays(mondayOf(now), s.weeksAhead * 7 - 1);
  var pickStart = s.pickFrom > now ? s.pickFrom : now;
  await withTransaction(function (db) { return ensureSlots(db, c.company_id, now, until); });
  var monthStart = now.slice(0, 8) + '01';
  var mine = (await pool.query(SLOT_SEL + 'WHERE s.employee_id = $1 AND s.day BETWEEN $2 AND $3 ORDER BY s.day, s.starts', [e.id, monthStart < now ? monthStart : now, until])).rows.map(function (r) { return slotOut(r, s); });
  var places = pickStart <= until ? (await pool.query(SLOT_SEL + 'WHERE s.company_id = $1 AND s.day BETWEEN $2 AND $3 ORDER BY s.day, s.starts, s.name, s.place', [c.company_id, pickStart, until])).rows.map(function (r) { return slotOut(r, s); }) : [];
  // Each kind of shift on each day once: how many places are left, and
  // whether one is theirs. Who else is on it is not shown.
  var byKey = {};
  places.forEach(function (x) {
    var k = x.day + '|' + (x.shiftId || x.id);
    var g = byKey[k] = byKey[k] || { key: k, day: x.day, name: x.name, starts: x.starts, ends: x.ends, hours: x.hours, pay: x.pay, role: x.role, places: 0, free: 0, freeSlotId: null, mineSlotId: null, mineBy: null };
    g.places += 1;
    if (!x.employee) { g.free += 1; if (!g.freeSlotId) g.freeSlotId = x.id; }
    else if (x.employee.id === e.id) { g.mineSlotId = x.id; g.mineBy = x.takenBy; }
  });
  var startOf = function (x) { return Date.parse(x.day + 'T' + x.starts + ':00Z'); };
  var giveBackBy = function (x) { return startOf(x) - s.giveBackHours * 3600000; };
  var past = mine.filter(function (x) { return x.day < now; });
  var worked = past.filter(function (x) { return x.worked; });
  return {
    board: true, company: c.name, today: now, pickFrom: s.pickFrom, until: until, giveBackHours: s.giveBackHours,
    mine: mine.filter(function (x) { return x.day >= now; }).map(function (x) { return Object.assign(x, { canGiveBack: x.takenBy === 'self' && Date.now() < giveBackBy(x) }); }),
    month: { shifts: worked.length, pay: round2(worked.reduce(function (a, x) { return a + x.pay; }, 0)), missed: past.length - worked.length },
    upcomingPay: round2(mine.filter(function (x) { return x.day >= now; }).reduce(function (a, x) { return a + x.pay; }, 0)),
    open: Object.keys(byKey).map(function (k) { return byKey[k]; })
  };
}

// The staff page: take a free place.
async function pick(e, slotId) {
  var c = await companyOfEmployee(e);
  var s = c ? await settingsOf(c.company_id) : null;
  if (!s) fail('invalid', 'There is no shift board here yet.');
  var out = await withTransaction(async function (db) {
    var slot = (await db.query('SELECT * FROM shift_slots WHERE id = $1 FOR UPDATE', [uuidOr(slotId)])).rows[0];
    if (!slot || slot.company_id !== c.company_id) fail('notfound', 'That shift is gone.');
    var day = dayText(slot.day);
    if (day < today() || Date.now() >= Date.parse(day + 'T' + hm(slot.starts) + ':00Z')) fail('invalid', 'That shift has started already.');
    if (day < s.pickFrom) fail('invalid', 'Management sets the shifts until ' + s.pickFrom + '.');
    if (day > addDays(mondayOf(today()), s.weeksAhead * 7 - 1)) fail('invalid', 'That day is not open for picking yet.');
    if (slot.employee_id) fail('conflict', slot.employee_id === e.id ? 'That shift is yours already.' : 'Someone has just taken that shift. Pick another.');
    await checkFree(db, slot, e.id);
    var r = (await db.query("UPDATE shift_slots SET employee_id = $2, taken_by = 'self', taken_at = now(), updated_at = now() WHERE id = $1 AND employee_id IS NULL RETURNING *", [slot.id, e.id])).rows[0];
    if (!r) fail('conflict', 'Someone has just taken that shift. Pick another.');
    return r;
  });
  await audit(pool, { user: { id: null }, employee: e }, 'shiftboard.pick', 'shift_slot', out.id, nameOf(e.first_name, e.last_name) + ' picked ' + out.name + ' on ' + dayText(out.day) + ' (staff page).');
  return forStaff(e);
}

// The staff page: give back a place they picked, in time.
async function giveBack(e, slotId) {
  var c = await companyOfEmployee(e);
  var s = c ? await settingsOf(c.company_id) : null;
  if (!s) fail('invalid', 'There is no shift board here yet.');
  var slot = (await pool.query('SELECT * FROM shift_slots WHERE id = $1', [uuidOr(slotId)])).rows[0];
  if (!slot || slot.employee_id !== e.id) fail('notfound', 'That shift is not yours.');
  if (slot.taken_by !== 'self') fail('forbidden', 'Management gave you this shift: ask them to change it.');
  var startsAt = Date.parse(dayText(slot.day) + 'T' + hm(slot.starts) + ':00Z');
  if (Date.now() > startsAt - s.giveBackHours * 3600000) fail('invalid', 'Too late to give it back: shifts go back at least ' + s.giveBackHours + ' hours before they start. Ask your manager.');
  await pool.query("UPDATE shift_slots SET employee_id = NULL, taken_by = NULL, taken_at = NULL, updated_at = now() WHERE id = $1 AND employee_id = $2 AND taken_by = 'self'", [slot.id, e.id]);
  await audit(pool, { user: { id: null }, employee: e }, 'shiftboard.giveback', 'shift_slot', slot.id, nameOf(e.first_name, e.last_name) + ' gave back ' + slot.name + ' on ' + dayText(slot.day) + ' (staff page).');
  return forStaff(e);
}

// ── pay ────────────────────────────────────────────────────────────────

// The board shifts someone worked in a pay period (on the shift and clocked
// in that day), and what they pay: { amount, count, lines: [{ d, n, s, e, p }] }.
async function forSlip(db, employeeId, from, to) {
  var rows = (await (db || pool).query(
    'SELECT s.day, s.name, s.starts, s.ends, s.pay FROM shift_slots s WHERE s.employee_id = $1 AND s.day BETWEEN $2 AND $3 ' +
    'AND EXISTS (SELECT 1 FROM attendance a WHERE a.employee_id = s.employee_id AND a.date = s.day AND a.clock_in IS NOT NULL) ORDER BY s.day, s.starts',
    [employeeId, dayText(from), dayText(to)])).rows;
  var lines = rows.map(function (r) { return { d: dayText(r.day), n: r.name, s: hm(r.starts), e: hm(r.ends), p: round2(r.pay) }; });
  return { amount: round2(lines.reduce(function (a, l) { return a + l.p; }, 0)), count: lines.length, lines: lines };
}

module.exports = {
  companies: companies, board: board, saveSettings: saveSettings, saveShift: saveShift, removeShift: removeShift, assign: assign, copyWeek: copyWeek,
  forStaff: forStaff, pick: pick, giveBack: giveBack, forSlip: forSlip, ensureSlots: ensureSlots, canManage: canManage
};
