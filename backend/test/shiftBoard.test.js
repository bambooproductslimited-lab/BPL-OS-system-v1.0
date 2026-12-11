// The shift board (shiftBoard.service.js): management sets restaurant
// shifts with their pay and fills the first weeks; from then on the staff
// pick their own, and a place taken is gone for everyone else. What a
// worked shift pays is the person's pay for that day. A test department
// (ZSB) in Star Bar with three made-up people; dates relative to today.
var test = require('node:test');
var assert = require('node:assert/strict');
var { pool } = require('../src/db/pool');
var { buildContext } = require('../src/services/context.service');
var B = require('../src/services/shiftBoard.service');
var employees = require('../src/services/employees.service');

var admin, sbr, dep, ama, kofi, esi, morning, evening;
function today() { return new Date().toISOString().slice(0, 10); }
function addDays(d, n) { var x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); }
function monday(d) { var x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7)); return x.toISOString().slice(0, 10); }
async function emp(id) { return (await pool.query('SELECT * FROM employees WHERE id = $1', [id])).rows[0]; }
async function cleanup() {
  await pool.query("DELETE FROM shift_slots WHERE company_id = (SELECT id FROM companies WHERE code = 'SBR')");
  await pool.query("DELETE FROM shift_board_shifts WHERE company_id = (SELECT id FROM companies WHERE code = 'SBR')");
  await pool.query("DELETE FROM shift_boards WHERE company_id = (SELECT id FROM companies WHERE code = 'SBR')");
  await pool.query("DELETE FROM attendance WHERE employee_id IN (SELECT id FROM employees WHERE code LIKE 'ZSB-%')");
  await pool.query("DELETE FROM notifications WHERE employee_id IN (SELECT id FROM employees WHERE code LIKE 'ZSB-%')");
  await pool.query("DELETE FROM employees WHERE code LIKE 'ZSB-%'");
  await pool.query("DELETE FROM departments WHERE code LIKE 'ZSB-%'");
}
async function person(code, name) {
  return (await pool.query("INSERT INTO employees (code, first_name, last_name, email, department_id, position_title, hire_date, daily_rate) VALUES ($1, 'Zq', $2, $3, $4, 'Waiter', '2025-01-01', 60) RETURNING id",
    [code, name, code.toLowerCase() + '@example.com', dep])).rows[0].id;
}
// The place of a shift on a day.
async function placeOf(shiftId, day) { return (await pool.query('SELECT id FROM shift_slots WHERE shift_id = $1 AND day = $2 ORDER BY place LIMIT 1', [shiftId, day])).rows[0].id; }

test.before(async function () {
  await cleanup();
  admin = await buildContext((await pool.query("SELECT id FROM users WHERE email = 'kelvin.duho@bplghana.com'")).rows[0].id);
  sbr = (await pool.query("SELECT id FROM companies WHERE code = 'SBR'")).rows[0].id;
  dep = (await pool.query("INSERT INTO departments (code, name, company_id) VALUES ('ZSB-1', 'ZSB Floor', $1) RETURNING id", [sbr])).rows[0].id;
  ama = await person('ZSB-1', 'Ama');
  kofi = await person('ZSB-2', 'Kofi');
  esi = await person('ZSB-3', 'Esi');
  // The board began two weeks ago: management's two weeks are over, so the staff pick from this week on.
  await B.saveSettings(admin, { companyId: sbr, startsOn: addDays(monday(today()), -14), managedWeeks: 2, weeksAhead: 4, giveBackHours: 24 });
  morning = await B.saveShift(admin, null, { companyId: sbr, name: 'Morning', starts: '07:00', ends: '15:00', pay: 80, places: 1 });
  evening = await B.saveShift(admin, null, { companyId: sbr, name: 'Evening', starts: '15:00', ends: '23:00', pay: 100, places: 1 });
});
test.after(cleanup);

test('a shift taken by one person is gone for everyone else', async function () {
  var day = addDays(today(), 8);
  var slot = await placeOf(evening.id, day);
  var mine = await B.pick(await emp(ama), slot);
  assert.equal(mine.mine.some(function (x) { return x.id === slot && x.takenBy === 'self'; }), true);
  await assert.rejects(B.pick(await emp(kofi), slot), /Someone has just taken that shift/);
  var seen = await B.forStaff(await emp(kofi));
  var g = seen.open.find(function (x) { return x.day === day && x.name === 'Evening'; });
  assert.equal(g.free, 0);
  assert.equal(g.freeSlotId, null);
  // Who took it is not shown to the others.
  assert.equal(JSON.stringify(g).indexOf('Ama'), -1);
});

test('nobody can be on two shifts that overlap, and a picked shift can go back in time', async function () {
  var day = addDays(today(), 9);
  var long = await B.saveShift(admin, null, { companyId: sbr, name: 'Double', starts: '10:00', ends: '20:00', pay: 150, places: 1 });
  await B.pick(await emp(esi), await placeOf(morning.id, day));
  await assert.rejects(B.pick(await emp(esi), await placeOf(long.id, day)), /already on Morning/);
  // Morning and Evening meet at 15:00 but do not overlap.
  await B.pick(await emp(esi), await placeOf(evening.id, day));
  var back = await B.giveBack(await emp(esi), await placeOf(evening.id, day));
  assert.equal(back.mine.some(function (x) { return x.day === day && x.name === 'Evening'; }), false);
  await B.removeShift(admin, long.id);
});

test('management fills its weeks; the staff cannot pick there, nor give back what management gave', async function () {
  // Management fills until three weeks from now.
  await B.saveSettings(admin, { companyId: sbr, startsOn: monday(today()), managedWeeks: 3 });
  var day = addDays(monday(today()), 15);
  var slot = await placeOf(morning.id, day);
  await assert.rejects(B.pick(await emp(kofi), slot), /Management sets the shifts until/);
  await B.assign(admin, slot, kofi);
  await assert.rejects(B.giveBack(await emp(kofi), slot), /Management gave you this shift/);
  var n = (await pool.query("SELECT count(*)::int AS n FROM notifications WHERE employee_id = $1 AND title LIKE '%Shift for you%'", [kofi])).rows[0].n;
  assert.equal(n, 1);
  // Copying a week puts the same people on the same places a week later.
  var copied = await B.copyWeek(admin, { companyId: sbr, week: addDays(day, 7) });
  assert.equal(copied.copied >= 1, true);
  assert.equal((await pool.query('SELECT employee_id FROM shift_slots WHERE shift_id = $1 AND day = $2', [morning.id, addDays(day, 7)])).rows[0].employee_id, kofi);
  await B.saveSettings(admin, { companyId: sbr, startsOn: addDays(monday(today()), -14), managedWeeks: 2 });
});

test('a worked shift pays what the shift pays; a missed one pays nothing', async function () {
  var d1 = addDays(today(), -3), d2 = addDays(today(), -2);
  await B.board(admin, sbr, d1);
  await B.board(admin, sbr, d2);
  await pool.query("UPDATE shift_slots SET employee_id = $1, taken_by = 'self' WHERE shift_id = $2 AND day = ANY($3::date[])", [ama, evening.id, [d1, d2]]);
  await pool.query("INSERT INTO attendance (employee_id, date, clock_in, clock_out, status, source) VALUES ($1, $2, '15:02', '23:00', 'present', 'adjustment')", [ama, d1]);
  var pay = await B.forSlip(pool, ama, d1, d2);
  assert.equal(pay.count, 1);           // the 2nd: on the shift, never came
  assert.equal(pay.amount, 100);
  assert.equal(pay.lines[0].n, 'Evening');
});

test('someone who leaves gives their shifts back to the board', async function () {
  var day = addDays(today(), 10);
  var slot = await placeOf(evening.id, day);
  await B.pick(await emp(kofi), slot);
  await employees.closeAccess(pool, kofi);
  assert.equal((await pool.query('SELECT employee_id FROM shift_slots WHERE id = $1', [slot])).rows[0].employee_id, null);
});

test('on the payslip, a worked shift is paid at its amount in place of the daily rate', async function () {
  var payroll = require('../src/services/payroll.service');
  var d1 = addDays(today(), -6), d2 = addDays(today(), -5);
  await B.board(admin, sbr, d1);
  await pool.query("DELETE FROM attendance WHERE employee_id = $1", [esi]);
  // Esi worked an Evening from the board (GHS 100) and one ordinary day (daily rate GHS 60).
  await pool.query("UPDATE shift_slots SET employee_id = $1, taken_by = 'self' WHERE shift_id = $2 AND day = $3", [esi, evening.id, d1]);
  await pool.query("INSERT INTO attendance (employee_id, date, clock_in, clock_out, status, source) VALUES ($1, $2, '15:00', '23:00', 'present', 'adjustment'), ($1, $3, '08:00', '16:00', 'present', 'adjustment')", [esi, d1, d2]);
  var cycle = (await pool.query('SELECT pay_cycle FROM employees WHERE id = $1', [esi])).rows[0].pay_cycle;
  var run = await payroll.create(admin, { cycle: cycle, periodStart: d1, periodEnd: d2, payDate: d2, companyId: sbr, employeeIds: [esi] });
  try {
    var s = run.payslips.find(function (x) { return x.employeeId === esi; });
    assert.equal(s.shiftPay, 100);
    assert.equal(s.shiftLines.length, 1);
    assert.equal(s.basicPay, 160);        // 100 for the shift + 60 for the other day
    // Days changed by hand: the shift keeps its pay, the other days the daily rate.
    var e = (await payroll.editSlip(admin, run.id, esi, 1, {})).payslips.find(function (x) { return x.employeeId === esi; });
    assert.equal(e.basicPay, 100);        // 1 day, and it was the shift
  } finally {
    await pool.query('DELETE FROM payslips WHERE pay_run_id = $1', [run.id]);
    await pool.query('DELETE FROM pay_runs WHERE id = $1', [run.id]);
  }
});
