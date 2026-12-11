// A supervisor's attendance register held up against the kiosk (migration
// 0240): the keeper enters marks (without seeing the kiosk), HR sees every
// day the two disagree and records what they found; the old spreadsheet
// comes in by ID. Made-up people and a made-up register, removed after.
var test = require('node:test');
var assert = require('node:assert/strict');
var bcrypt = require('bcrypt');
var ExcelJS = require('exceljs');
var { pool } = require('../src/db/pool');
var { buildContext } = require('../src/services/context.service');
var R = require('../src/services/attendanceRegister.service');

function day(n) { var d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
// A weekday (Mon–Sat) at least `back` days ago, so the register's month grid shows it.
function workday(back) { var d = day(-back); while (new Date(d + 'T00:00:00Z').getUTCDay() === 0) { back++; d = day(-back); } return d; }

var hr, keeper, outsider, dept, ids = {}, regId;
async function cleanup() {
  await pool.query("DELETE FROM attendance_registers WHERE name LIKE 'Zqr%'");
  await pool.query("DELETE FROM users WHERE email LIKE 'zqr.%@example.com'");
  await pool.query("DELETE FROM employees WHERE code LIKE 'ZQR-%'");
  await pool.query("DELETE FROM departments WHERE code = 'ZQR-FAC'");
}
async function person(code, first) {
  return (await pool.query("INSERT INTO employees (code, first_name, last_name, email, department_id, hire_date, status, employment_type) VALUES ($1, $2, 'Zqreg', $3, $4, '2025-01-01', 'active', 'permanent') RETURNING id",
    [code, first, 'zqr.' + code.toLowerCase() + '@example.com', dept])).rows[0].id;
}
async function userFor(empId, email, role) {
  var u = (await pool.query("INSERT INTO users (employee_id, email, password_hash, status) VALUES ($1, $2, $3, 'active') RETURNING id", [empId, email, await bcrypt.hash('x-1234567', 4)])).rows[0].id;
  await pool.query('INSERT INTO user_roles (user_id, role_id) SELECT $1, id FROM roles WHERE key = $2', [u, role]);
  return buildContext(u);
}

test.before(async function () {
  await cleanup();
  hr = await buildContext((await pool.query("SELECT id FROM users WHERE email = 'kelvin.duho@bplghana.com'")).rows[0].id);
  var bpl = (await pool.query("SELECT id FROM companies WHERE code = 'BPL'")).rows[0].id;
  dept = (await pool.query("INSERT INTO departments (code, name, company_id) VALUES ('ZQR-FAC', 'Zqr Factory floor', $1) RETURNING id", [bpl])).rows[0].id;
  ids.ama = await person('ZQR-5056', 'Ama');
  ids.kofi = await person('ZQR-9090', 'Kofi');
  ids.yaw = await person('ZQR-7070', 'Yaw');
  ids.sup = await person('ZQR-1000', 'Supervisor');
  ids.out = await person('ZQR-2000', 'Outsider');
  keeper = await userFor(ids.sup, 'zqr.sup@example.com', 'supervisor');
  outsider = await userFor(ids.out, 'zqr.out@example.com', 'supervisor');
});
test.after(cleanup);

test('the disagreements, kind by kind', function () {
  var came = { came: true, in: '07:40' };
  assert.equal(R.disagreement('A', came, false, true), 'absent_but_clocked');
  assert.equal(R.disagreement('P', null, false, true), 'present_no_clock');
  assert.equal(R.disagreement(null, came, false, true), 'clocked_not_marked');
  assert.equal(R.disagreement(null, came, false, false), null); // the register was not kept that day
  assert.equal(R.disagreement('H', came, false, true), 'holiday_but_clocked');
  assert.equal(R.disagreement('P', came, true, true), 'leave_but_present');
  assert.equal(R.disagreement('L', null, false, true), 'leave_not_in_os');
  assert.equal(R.disagreement('L', null, true, true), null);
  assert.equal(R.disagreement('P', came, false, true), null);
  assert.equal(R.disagreement('A', null, false, true), null);
});

test('HR sets a register up; only its keeper enters, without the kiosk; HR sees and checks what disagrees', async function () {
  await assert.rejects(R.save(keeper, null, { name: 'Zqr factory', memberIds: [ids.ama], keeperIds: [ids.sup] }), /attendance.adjust/);
  await assert.rejects(R.save(hr, null, { name: 'Zqr factory', memberIds: [ids.ama] }), /who keeps/);
  regId = (await R.save(hr, null, { name: 'Zqr factory', memberIds: [ids.ama, ids.kofi, ids.yaw], keeperIds: [ids.sup] })).id;

  // The keeper sees it; someone else with the same role does not.
  assert.equal((await R.registers(keeper)).registers.length, 1);
  assert.equal((await R.registers(outsider)).registers.length, 0);
  await assert.rejects(R.month(outsider, regId), /keepers and managers/);
  await assert.rejects(R.setMarks(outsider, regId, { date: day(0), marks: [{ employeeId: ids.ama, mark: 'P' }] }), /keepers and managers/);

  var d = workday(2);
  // The kiosk: Ama and Yaw clocked in, Kofi did not.
  await pool.query("INSERT INTO attendance (employee_id, date, clock_in, status, source) VALUES ($1, $3, '07:40', 'present', 'kiosk'), ($2, $3, '07:55', 'late', 'kiosk')", [ids.ama, ids.yaw, d]);
  // The register: Ama absent (but she clocked in), Kofi present (no clock-in), Yaw not marked.
  var after = await R.setMarks(keeper, regId, { date: d, marks: [{ employeeId: ids.ama, mark: 'A' }, { employeeId: ids.kofi, mark: 'p' }] });
  assert.equal(after.changed, 2);
  assert.equal(after.seesKiosk, false);
  assert.ok(after.people.every(function (p) { return p.kiosk === undefined && p.issue === undefined; }), 'the keeper does not see the kiosk');
  await assert.rejects(R.setMarks(keeper, regId, { date: day(1), marks: [{ employeeId: ids.ama, mark: 'P' }] }), /not come yet/);
  await assert.rejects(R.setMarks(keeper, regId, { date: day(-10), marks: [{ employeeId: ids.ama, mark: 'P' }] }), /only be changed by HR/);
  await assert.rejects(R.setMarks(keeper, regId, { date: d, marks: [{ employeeId: ids.out, mark: 'P' }] }), /not on this register/);
  await assert.rejects(R.setMarks(keeper, regId, { date: d, marks: [{ employeeId: ids.ama, mark: 'X' }] }), /P, A, H, L or O/);

  var kept = await R.month(keeper, regId, d.slice(0, 7));
  assert.equal(kept.seesKiosk, false);
  assert.deepEqual(kept.issues, []);

  var m = await R.month(hr, regId, d.slice(0, 7));
  var kinds = m.issues.filter(function (i) { return i.date === d; }).map(function (i) { return i.name.split(' ')[0] + ':' + i.kind; }).sort();
  assert.deepEqual(kinds, ['Ama:absent_but_clocked', 'Kofi:present_no_clock', 'Yaw:clocked_not_marked']);
  assert.equal(m.issues[0].tone, 'bad', 'the most serious first');
  assert.equal(m.summary.serious, 1);
  var ama = m.rows.find(function (r) { return r.person.id === ids.ama; });
  assert.equal(ama.cells[d].kiosk.in, '07:40');
  assert.equal(ama.totals.A, 1);
  assert.equal(ama.totals.kiosk, 1);

  // HR looks into Ama's day.
  await assert.rejects(R.check(keeper, regId, { employeeId: ids.ama, date: d, kind: 'absent_but_clocked', outcome: 'kiosk_right', note: 'x' }), /attendance.adjust/);
  await assert.rejects(R.check(hr, regId, { employeeId: ids.ama, date: d, kind: 'absent_but_clocked', outcome: 'kiosk_right' }), /short note/);
  await R.check(hr, regId, { employeeId: ids.ama, date: d, kind: 'absent_but_clocked', outcome: 'kiosk_right', note: 'She came in late morning, the register was filled early' });
  m = await R.month(hr, regId, d.slice(0, 7));
  var checked = m.issues.find(function (i) { return i.kind === 'absent_but_clocked'; });
  assert.equal(checked.checked.outcome, 'kiosk_right');
  assert.equal(m.summary.open, 2);
  // Reopened.
  await R.check(hr, regId, { employeeId: ids.ama, date: d, kind: 'absent_but_clocked', outcome: null });
  assert.equal((await R.month(hr, regId, d.slice(0, 7))).summary.open, 3);

  // HR may change an old mark; clearing a mark removes it.
  await R.setMarks(hr, regId, { date: day(-20), marks: [{ employeeId: ids.ama, mark: 'H' }] });
  var cleared = await R.setMarks(hr, regId, { date: day(-20), marks: [{ employeeId: ids.ama, mark: null }] });
  assert.equal(cleared.people.find(function (p) { return p.person.id === ids.ama; }).mark, null);
});

test('the old spreadsheet comes in by ID, and never over what is there', async function () {
  var wb = new ExcelJS.Workbook();
  var ws = wb.addWorksheet('December 26');
  // Six different working days, the first the day already on the register.
  var dates = [];
  for (var back = 2; dates.length < 6; back++) { var w = workday(back); if (dates.indexOf(w) < 0) dates.push(w); }
  function mdY(dd) { return Number(dd.slice(5, 7)) + '/' + Number(dd.slice(8, 10)) + '/' + dd.slice(2, 4); }
  ws.addRow(['S/N', 'NAME', 'ID'].concat(dates.map(mdY)).concat(['']));
  ws.addRow([1, 'Ama Somebody', 'ZQR-5056'].concat(dates.map(function () { return 'p'; })).concat([5]));
  ws.addRow([2, 'Kofi Zqreg', ''].concat(dates.map(function (x, i) { return i === 1 ? 'A' : 'P'; })).concat([4]));
  ws.addRow([3, 'Nobody Known', '4242'].concat(dates.map(function () { return 'P'; })));
  var file = { buffer: await wb.xlsx.writeBuffer() };
  await assert.rejects(R.importPreview(keeper, regId, file), /attendance.adjust/);
  var p = await R.importPreview(hr, regId, file);
  assert.equal(p.people, 2);
  assert.equal(p.unmatched.length, 1);
  assert.equal(p.unmatched[0].name, 'Nobody Known');
  // Ama's and Kofi's first day are already on the register (A and P): kept, not overwritten.
  assert.equal(p.toAdd, dates.length * 2 - 2);
  assert.equal(p.kept + p.same, 2);
  var done = await R.importRun(hr, regId, file);
  assert.equal(done.added, dates.length * 2 - 2);
  var ama = (await pool.query('SELECT mark FROM attendance_register_marks WHERE register_id = $1 AND employee_id = $2 AND date = $3', [regId, ids.ama, dates[0]])).rows[0];
  assert.equal(ama.mark, 'A', 'the mark entered in the OS is kept');
  assert.equal((await R.importPreview(hr, regId, file)).toAdd, 0, 'twice adds nothing');
});

test('the register is right about a day with no clock-in: they are clocked in and out for their shift', async function () {
  var d = workday(3);
  await pool.query("UPDATE employees SET shift_start = '07:00', shift_end = '16:00', shift_id = NULL WHERE id = $1", [ids.kofi]);
  await pool.query("UPDATE employees SET shift_start = NULL, shift_end = NULL, shift_id = NULL WHERE id = $1", [ids.yaw]);
  await pool.query('DELETE FROM attendance WHERE employee_id = ANY($1) AND date = $2', [[ids.kofi, ids.yaw], d]);
  await R.setMarks(hr, regId, { date: d, marks: [{ employeeId: ids.kofi, mark: 'P' }, { employeeId: ids.yaw, mark: 'P' }] });
  var m = await R.month(hr, regId, d.slice(0, 7));
  var issue = m.issues.find(function (i) { return i.employeeId === ids.kofi && i.date === d; });
  assert.equal(issue.kind, 'present_no_clock');
  assert.deepEqual(issue.shift, { starts: '07:00', ends: '16:00', from: 'record' });

  var r = await R.check(hr, regId, { employeeId: ids.kofi, date: d, kind: 'present_no_clock', outcome: 'register_right', note: 'Forgot to clock in' });
  assert.deepEqual(r.clocked, { in: '07:00', out: '16:00', from: 'record' });
  var att = (await pool.query("SELECT clock_in::text, clock_out::text, status, source, note FROM attendance WHERE employee_id = $1 AND date = $2", [ids.kofi, d])).rows[0];
  assert.deepEqual([att.clock_in, att.clock_out, att.status, att.source], ['07:00:00', '16:00:00', 'present', 'register']);
  assert.match(att.note, /Forgot to clock in/);
  // Still listed, as looked into: the register's own record is not the kiosk agreeing.
  m = await R.month(hr, regId, d.slice(0, 7));
  issue = m.issues.find(function (i) { return i.employeeId === ids.kofi && i.date === d; });
  assert.equal(issue.checked.outcome, 'register_right');
  assert.equal(issue.kiosk.source, 'register');

  // Opened again: the record it made goes.
  await R.check(hr, regId, { employeeId: ids.kofi, date: d, kind: 'present_no_clock', outcome: null });
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM attendance WHERE employee_id = $1 AND date = $2', [ids.kofi, d])).rows[0].n, 0);

  // The kiosk is right instead: nothing is clocked.
  r = await R.check(hr, regId, { employeeId: ids.kofi, date: d, kind: 'present_no_clock', outcome: 'kiosk_right', note: 'He was not there' });
  assert.equal(r.clocked, null);

  // Someone with no shift on record: present, without times.
  r = await R.check(hr, regId, { employeeId: ids.yaw, date: d, kind: 'present_no_clock', outcome: 'register_right', note: 'Was on site all day' });
  assert.deepEqual(r.clocked, { in: null, out: null, from: null });
  att = (await pool.query('SELECT clock_in, status FROM attendance WHERE employee_id = $1 AND date = $2', [ids.yaw, d])).rows[0];
  assert.deepEqual([att.clock_in, att.status], [null, 'present']);

  // A night shift ends the next day.
  await pool.query("UPDATE employees SET shift_start = '18:00', shift_end = '06:00' WHERE id = $1", [ids.ama]);
  var d2 = workday(4);
  await pool.query('DELETE FROM attendance WHERE employee_id = $1 AND date = $2', [ids.ama, d2]);
  await R.setMarks(hr, regId, { date: d2, marks: [{ employeeId: ids.ama, mark: 'P' }] });
  await R.check(hr, regId, { employeeId: ids.ama, date: d2, kind: 'present_no_clock', outcome: 'register_right', note: 'Night guard duty' });
  att = (await pool.query('SELECT clock_out_date::text AS od FROM attendance WHERE employee_id = $1 AND date = $2', [ids.ama, d2])).rows[0];
  assert.ok(att.od > d2);
});
