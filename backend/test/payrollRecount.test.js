// A draft pay run counted again from Attendance (payroll.recount): a run
// made before the month was over pays the last days as not worked; once
// they are in Attendance the run says whose payslips are out of date, and
// counting again pays them, for one person or everyone, with their
// overtime attached once. Each salaried payslip names the working days it
// does not pay. Own company (ZQR), March 2033 (27 working days, Monday to
// Saturday); staff active only while the run is made.
var test = require('node:test');
var assert = require('node:assert/strict');
var { pool } = require('../src/db/pool');
var payroll = require('../src/services/payroll.service');
var { buildContext } = require('../src/services/context.service');

var boss, co, salaried, daily, run;
async function cleanup() {
  await pool.query("DELETE FROM overtime_requests WHERE employee_id IN (SELECT id FROM employees WHERE code LIKE 'ZQR-%')");
  await pool.query("DELETE FROM payslips WHERE pay_run_id IN (SELECT id FROM pay_runs WHERE company_id IN (SELECT id FROM companies WHERE code = 'ZQR'))");
  await pool.query("DELETE FROM pay_runs WHERE company_id IN (SELECT id FROM companies WHERE code = 'ZQR')");
  await pool.query("DELETE FROM attendance WHERE employee_id IN (SELECT id FROM employees WHERE code LIKE 'ZQR-%')");
  await pool.query("DELETE FROM employees WHERE code LIKE 'ZQR-%'");
  await pool.query("DELETE FROM departments WHERE code = 'ZQRF'");
  await pool.query("DELETE FROM holidays WHERE company_id IN (SELECT id FROM companies WHERE code = 'ZQR')");
  await pool.query("DELETE FROM companies WHERE code = 'ZQR'");
}
async function emp(code, dept, extra) {
  return (await pool.query(
    "INSERT INTO employees (code, first_name, last_name, email, department_id, hire_date, status, employment_type, pay_cycle, daily_rate, basic_salary, allowance) " +
    "VALUES ($1, 'Zq', $1, lower($1) || '@example.com', $2, '2030-01-01', 'inactive', 'permanent', 'monthly', $3, $4, $5) RETURNING id",
    [code, dept, extra.rate || 0, extra.basic == null ? null : extra.basic, extra.allowance || 0])).rows[0].id;
}
async function mark(id, dates) {
  for (var d of dates) await pool.query("INSERT INTO attendance (employee_id, date, status) VALUES ($1, $2, 'present')", [id, d]);
}
var HOLIDAY = '2033-03-08'; // a Tuesday
function workingDays(upTo) {
  var out = [];
  for (var d = 1; d <= upTo; d++) {
    var iso = '2033-03-' + String(d).padStart(2, '0');
    if (new Date(iso + 'T00:00:00Z').getUTCDay() !== 0) out.push(iso);
  }
  return out;
}
function slipOf(r, id) { return r.payslips.find(function (s) { return s.employeeId === id; }); }

test.before(async function () {
  boss = await buildContext((await pool.query("SELECT id FROM users WHERE email = 'kelvin.duho@bplghana.com'")).rows[0].id);
  await cleanup();
  co = (await pool.query("INSERT INTO companies (code, name) VALUES ('ZQR', 'Zqr Works') RETURNING id")).rows[0].id;
  var dept = (await pool.query("INSERT INTO departments (code, name, company_id) VALUES ('ZQRF', 'Zqr Floor', $1) RETURNING id", [co])).rows[0].id;
  await pool.query("INSERT INTO holidays (company_id, date, name) VALUES ($1, $2, 'Zq holiday')", [co, HOLIDAY]);
  salaried = await emp('ZQR-1', dept, { basic: 600, allowance: 2200 });
  daily = await emp('ZQR-2', dept, { rate: 100 });
  // The run is made on the 29th: every working day so far but the holiday.
  await mark(salaried, workingDays(29).filter(function (d) { return d !== HOLIDAY; }));
  await mark(daily, ['2033-03-01', '2033-03-02', '2033-03-03']);
  await pool.query("INSERT INTO overtime_requests (employee_id, day, hours, reason, status) VALUES ($1, '2033-03-10', 2, 'Zq stock count', 'approved')", [salaried]);
  var ids = [salaried, daily];
  await pool.query("UPDATE employees SET status = 'active' WHERE id = ANY($1::uuid[])", [ids]);
  try { run = await payroll.create(boss, { cycle: 'monthly', periodStart: '2033-03-01', periodEnd: '2033-03-31', payDate: '2033-04-05', companyId: co }); }
  finally { await pool.query("UPDATE employees SET status = 'inactive' WHERE id = ANY($1::uuid[])", [ids]); }
});
test.after(async function () { await cleanup(); await pool.end(); });

test('made before the month was over: the last days are not paid, and the payslip names them', async function () {
  var s = slipOf(run, salaried);
  assert.deepEqual([s.daysWorked, s.workingDays, s.holidaysPaid], [25, 27, 1], '24 days present and the holiday, of 27');
  assert.deepEqual(s.unpaidDays, ['2033-03-30', '2033-03-31']);
  assert.equal(s.basicPay, 555.56);
  assert.equal(s.allowancePay, 2037.04);
  assert.ok(s.overtimePay > 0, 'the overtime is on it');
  assert.equal(slipOf(run, daily).unpaidDays, null, 'daily-rate staff are paid the days they came');
  assert.equal(run.outOfDate, 0);
});

test('attendance put in after the run: its payslip says so; counting one person again pays them', async function () {
  await mark(salaried, ['2033-03-30', '2033-03-31']);
  await payroll.editSlip(boss, run.id, daily, 5);
  var r = await payroll.get(boss, run.id);
  assert.equal(r.outOfDate, 1);
  assert.deepEqual(slipOf(r, salaried).attendanceNow, { daysWorked: 27, unpaidDays: [] });
  assert.equal(slipOf(r, daily).attendanceNow, undefined, 'their attendance did not change');
  assert.equal(slipOf(r, daily).daysEdited, true);
  var overtimeBefore = slipOf(r, salaried).overtimePay;

  var after = await payroll.recount(boss, run.id, salaried);
  assert.deepEqual(after.recounted, { counted: 1, changed: 1 });
  var s = slipOf(after, salaried);
  assert.deepEqual([s.daysWorked, s.workingDays, s.unpaidDays, s.basicPay, s.allowancePay], [27, 27, [], 600, 2200]);
  assert.equal(s.overtimePay, overtimeBefore, 'the same overtime');
  var ot = (await pool.query('SELECT pay_run_id, amount FROM overtime_requests WHERE employee_id = $1', [salaried])).rows;
  assert.deepEqual([ot.length, ot[0].pay_run_id, Number(ot[0].amount)], [1, run.id, overtimeBefore], 'attached to the run once');
  assert.equal(after.outOfDate, 0);
  assert.deepEqual([slipOf(after, daily).daysWorked, slipOf(after, daily).daysEdited], [5, true], 'nobody else is touched');
});

test('counting everyone again puts days typed by hand back to Attendance', async function () {
  var after = await payroll.recount(boss, run.id);
  assert.deepEqual(after.recounted, { counted: 2, changed: 1 });
  var d = slipOf(after, daily);
  assert.deepEqual([d.daysWorked, d.daysEdited, d.grossPay], [4, false, 400], 'the 3 days they came and the holiday');
  assert.equal(slipOf(after, salaried).daysWorked, 27);
});

test('only a draft, and only for whoever manages payroll', async function () {
  await assert.rejects(payroll.recount(Object.assign({}, boss, { can: function () { return false; } }), run.id), function (e) { return e.code === 'forbidden'; });
  await assert.rejects(payroll.recount(boss, run.id, '00000000-0000-0000-0000-000000000000'), function (e) { return e.code === 'notfound'; });
  await assert.rejects(payroll.recount(boss, run.id, []), function (e) { return e.code === 'invalid'; });
  var some = await payroll.recount(boss, run.id, [salaried, daily]);
  assert.deepEqual(some.recounted, { counted: 2, changed: 0 }, 'a list of people');
  await payroll.approve(boss, run.id);
  await assert.rejects(payroll.recount(boss, run.id), function (e) { return e.code === 'invalid'; });
  assert.equal((await payroll.get(boss, run.id)).outOfDate, 0, 'an approved run is not checked');
});
