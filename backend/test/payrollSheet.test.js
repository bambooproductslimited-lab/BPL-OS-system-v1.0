// Payroll as the monthly payroll sheet works it out (migration 0231):
// base pay = daily rate x (days in + bonus days + days added - late days);
// transport for 10 days in or more, communication (the company's amount for
// the monthly cycle) and skill on top; SSNIT a fixed amount; the month from
// the 27th to the 26th is a month's pay. And the staff file's columns read
// by the staff-records import. Own company (ZQSH), 27 Oct - 26 Nov 2033;
// staff active only while the run is made.
var test = require('node:test');
var assert = require('node:assert/strict');
var ExcelJS = require('exceljs');
var { pool } = require('../src/db/pool');
var payroll = require('../src/services/payroll.service');
var records = require('../src/services/employeeRecords.service');
var { buildContext } = require('../src/services/context.service');

var boss, co, kofi, ama, esi, run, before;
async function cleanup() {
  await pool.query("DELETE FROM payslips WHERE pay_run_id IN (SELECT id FROM pay_runs WHERE company_id IN (SELECT id FROM companies WHERE code = 'ZQSH'))");
  await pool.query("DELETE FROM pay_runs WHERE company_id IN (SELECT id FROM companies WHERE code = 'ZQSH')");
  await pool.query("DELETE FROM attendance WHERE employee_id IN (SELECT id FROM employees WHERE code LIKE 'ZQSH-%')");
  await pool.query("DELETE FROM employees WHERE code LIKE 'ZQSH-%'");
  await pool.query("DELETE FROM departments WHERE code = 'ZQSHF'");
  await pool.query("DELETE FROM companies WHERE code = 'ZQSH'");
}
async function emp(code, dept, x) {
  return (await pool.query(
    "INSERT INTO employees (code, first_name, last_name, email, department_id, hire_date, status, employment_type, pay_cycle, daily_rate, basic_salary, allowance, ssnit_salary, transport_allowance, comm_allowance, skill_allowance) " +
    "VALUES ($1, 'Zq', $1, lower($1) || '@example.com', $2, '2030-01-01', 'inactive', 'permanent', 'monthly', $3, $4, $5, $6, $7, $8, $9) RETURNING id",
    [code, dept, x.rate || 0, x.basic == null ? null : x.basic, x.allowance == null ? null : x.allowance, x.ssnit == null ? null : x.ssnit,
      x.transport == null ? null : x.transport, x.comm == null ? null : x.comm, x.skill == null ? null : x.skill])).rows[0].id;
}
function period(n) {
  var out = [];
  for (var d = new Date('2033-10-27T00:00:00Z'); out.length < n; d = new Date(d.getTime() + 86400000)) out.push(d.toISOString().slice(0, 10));
  return out;
}
async function mark(id, dates) {
  for (var d of dates) await pool.query("INSERT INTO attendance (employee_id, date, status) VALUES ($1, $2, 'present')", [id, d]);
}
function slipOf(r, id) { return r.payslips.find(function (s) { return s.employeeId === id; }); }

test.before(async function () {
  boss = await buildContext((await pool.query("SELECT id FROM users WHERE email = 'kelvin.duho@bplghana.com'")).rows[0].id);
  await cleanup();
  before = (await pool.query('SELECT payroll FROM settings WHERE id = 1')).rows[0].payroll;
  co = (await pool.query("INSERT INTO companies (code, name, pays_staff_paye) VALUES ('ZQSH', 'Zqs Works', true) RETURNING id")).rows[0].id;
  var dept = (await pool.query("INSERT INTO departments (code, name, company_id) VALUES ('ZQSHF', 'Zqs Floor', $1) RETURNING id", [co])).rows[0].id;
  // Like the sheet's rows: a monthly rate of 2,200 over 30 days, SSNIT on 600.
  kofi = await emp('ZQSH-1', dept, { rate: 73.3333, ssnit: 600, transport: 100, skill: 40 });
  ama = await emp('ZQSH-2', dept, { rate: 44, ssnit: 550, transport: 100 });
  esi = await emp('ZQSH-3', dept, { basic: 2000, allowance: 800, ssnit: 2000 });
  await mark(kofi, period(24));
  await mark(ama, period(9));
  // Every working day of the 31 (Sundays off).
  await mark(esi, period(31).filter(function (d) { return new Date(d + 'T00:00:00Z').getUTCDay() !== 0; }));
});
test.after(async function () {
  // Only the settings this file changed go back (other files run at the same time).
  var mine = ['periodStartDay', 'transportMinDays', 'commAllowance'], back = {};
  mine.forEach(function (k) { if (before && before[k] !== undefined) back[k] = before[k]; });
  await pool.query("UPDATE settings SET payroll = (coalesce(payroll, '{}'::jsonb) - $1::text[]) || $2::jsonb WHERE id = 1", [mine, JSON.stringify(back)]);
  await cleanup(); await pool.end();
});

test('the sheet\'s rules: read, set, and refused when out of range', async function () {
  await assert.rejects(payroll.setSettings(boss, { periodStartDay: 31 }), function (e) { return e.code === 'invalid'; });
  await assert.rejects(payroll.setSettings(boss, { commAllowance: -1 }), function (e) { return e.code === 'invalid'; });
  await assert.rejects(payroll.setSettings(Object.assign({}, boss, { can: function (p) { return p === 'payroll.read'; } }), { periodStartDay: 27 }), function (e) { return e.code === 'forbidden'; });
  var s = await payroll.setSettings(boss, { periodStartDay: 27, transportMinDays: 10, commAllowance: 10 });
  assert.deepEqual([s.periodStartDay, s.transportMinDays, s.commAllowance], [27, 10, 10]);
  assert.deepEqual(await payroll.settings(boss), s);
});

test('27 October to 26 November, worked out as the sheet does', async function () {
  var ids = [kofi, ama, esi];
  await pool.query("UPDATE employees SET status = 'active' WHERE id = ANY($1::uuid[])", [ids]);
  try { run = await payroll.create(boss, { cycle: 'monthly', periodStart: '2033-10-27', periodEnd: '2033-11-26', payDate: '2033-11-30', companyId: co }); }
  finally { await pool.query("UPDATE employees SET status = 'inactive' WHERE id = ANY($1::uuid[])", [ids]); }

  var k = slipOf(run, kofi);
  assert.deepEqual([k.daysWorked, k.paidDays, k.dailyRate], [24, 24, 73.3333]);
  assert.equal(k.basicPay, 1760, '73.3333 x 24');
  assert.deepEqual([k.transportPay, k.commPay, k.skillPay], [100, 10, 40], 'transport (24 days in), communication for the monthly cycle, skill');
  assert.equal(k.ssnitEmployee, 33, '5.5% of 600: the whole month, though November has 30 days and the run 31');
  assert.equal(k.grossPay, 1910);
  assert.equal(k.netPay, 1877, '1,760 + 100 + 10 + 40 - 33; PAYE paid by the company');

  var a = slipOf(run, ama);
  assert.deepEqual([a.daysWorked, a.basicPay, a.transportPay, a.commPay, a.skillPay], [9, 396, 0, 10, 0], 'no transport for 9 days in');

  var e = slipOf(run, esi);
  assert.equal(e.payBasis, 'salary');
  assert.equal(e.workingDays, 27, 'the run\'s own working days: 31 days less 4 Sundays');
  assert.deepEqual([e.basicPay, e.allowancePay], [2000, 800], 'every working day in: the month\'s salary, no more');
});

test('bonus days, days added and late days on a payslip; kept when it is counted again', async function () {
  await assert.rejects(payroll.editSlip(boss, run.id, kofi, undefined, { lateDays: -1 }), function (e) { return e.code === 'invalid'; });
  var r = await payroll.editSlip(boss, run.id, kofi, undefined, { bonusDays: 2, lateDays: 1 });
  var k = slipOf(r, kofi);
  assert.deepEqual([k.daysWorked, k.bonusDays, k.lateDays, k.paidDays], [24, 2, 1, 25]);
  assert.equal(k.basicPay, 1833.33, '73.3333 x 25');
  assert.equal(k.netPay, 1833.33 + 150 - 33);
  // Ama brought up to 10 days in by hand: transport now.
  var a = slipOf(await payroll.editSlip(boss, run.id, ama, 10), ama);
  assert.deepEqual([a.basicPay, a.transportPay], [440, 100]);

  var again = await payroll.recount(boss, run.id, kofi);
  var k2 = slipOf(again, kofi);
  assert.deepEqual([k2.daysWorked, k2.bonusDays, k2.lateDays, k2.paidDays, k2.basicPay], [24, 2, 1, 25, 1833.33], 'typed days stay');
});

test('the staff file\'s columns: daily rate, contribution, transport, comm., skill; a monthly salary moved onto the day rate', async function () {
  var wb = new ExcelJS.Workbook();
  var ws = wb.addWorksheet('Data');
  ws.addRow(['Staf ID', 'Name (ID)', 'Monthly Rate', 'Daily Rate', 'Contribution', 'Transport Allowance', 'Comm. Allowance', 'Skills GrandFather']);
  ws.addRow(['ZQSH-3', 'Zq ZQSH-3', 2400, { formula: 'C2/30', result: 80 }, 49.5, 100, 10, 70]);
  var buffer = await wb.xlsx.writeBuffer();
  var p = await records.preview(boss, { buffer: Buffer.from(buffer) });
  var row = p.rows[0];
  assert.equal(row.status, 'match');
  assert.deepEqual(row.values, { ssnitAmount: 49.5, ssnitSalary: 900, dailyRate: 80, transportAllowance: 100, commAllowance: 10, skillAllowance: 70 });
  assert.equal(row.candidates[0].now.basicSalary, 2000);

  await assert.rejects(records.apply(boss, [{ employeeId: esi, payByDay: true }]), function (e) { return e.code === 'invalid'; });
  var done = await records.apply(boss, [Object.assign({ employeeId: esi, payByDay: true }, row.values)]);
  assert.equal(done.updated, 1);
  var e = (await pool.query('SELECT daily_rate, basic_salary, allowance, ssnit_salary, transport_allowance, comm_allowance, skill_allowance FROM employees WHERE id = $1', [esi])).rows[0];
  assert.deepEqual([Number(e.daily_rate), e.basic_salary, e.allowance, Number(e.ssnit_salary), Number(e.transport_allowance), Number(e.comm_allowance), Number(e.skill_allowance)],
    [80, null, null, 900, 100, 10, 70]);
});
