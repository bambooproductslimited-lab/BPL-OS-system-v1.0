// Filling people's pay from the payroll sheet's staff file: the import's
// Pay Period column, the connector's set_staff_pay (matched by ID and name,
// all or nothing), and the sheet's rules for staff paid every two weeks —
// a bonus day for coming every day of the run, communication only from 8
// days in (migration 0232). Own company (ZQPF), 2035; staff active only while
// a run is made.
var test = require('node:test');
var assert = require('node:assert/strict');
var ExcelJS = require('exceljs');
var { pool } = require('../src/db/pool');
var payroll = require('../src/services/payroll.service');
var records = require('../src/services/employeeRecords.service');
var tools = require('../src/ai/tools');
var { buildContext } = require('../src/services/context.service');

var boss, co, ada, kwesi, before;
async function cleanup() {
  await pool.query("DELETE FROM payslips WHERE employee_id IN (SELECT id FROM employees WHERE code LIKE 'ZQPF-%')");
  await pool.query("DELETE FROM pay_runs WHERE company_id IN (SELECT id FROM companies WHERE code = 'ZQPF')");
  await pool.query("DELETE FROM attendance WHERE employee_id IN (SELECT id FROM employees WHERE code LIKE 'ZQPF-%')");
  await pool.query("DELETE FROM employees WHERE code LIKE 'ZQPF-%'");
  await pool.query("DELETE FROM departments WHERE code = 'ZQPFF'");
  await pool.query("DELETE FROM companies WHERE code = 'ZQPF'");
}
function days(from, n) {
  var out = [];
  for (var d = new Date(from + 'T00:00:00Z'); out.length < n; d = new Date(d.getTime() + 86400000)) out.push(d.toISOString().slice(0, 10));
  return out;
}
async function mark(id, list) {
  for (var d of list) await pool.query("INSERT INTO attendance (employee_id, date, status) VALUES ($1, $2, 'present')", [id, d]);
}

test.before(async function () {
  boss = await buildContext((await pool.query("SELECT id FROM users WHERE email = 'kelvin.duho@bplghana.com'")).rows[0].id);
  await cleanup();
  before = (await pool.query('SELECT payroll FROM settings WHERE id = 1')).rows[0].payroll;
  co = (await pool.query("INSERT INTO companies (code, name, pays_staff_paye) VALUES ('ZQPF', 'Zqb Garden', true) RETURNING id")).rows[0].id;
  var dept = (await pool.query("INSERT INTO departments (code, name, company_id) VALUES ('ZQPFF', 'Zqb Floor', $1) RETURNING id", [co])).rows[0].id;
  var add = async function (code, first, last) {
    return (await pool.query(
      "INSERT INTO employees (code, first_name, last_name, email, department_id, hire_date, status, employment_type, pay_cycle, daily_rate, basic_salary, allowance) " +
      "VALUES ($1, $2, $3, lower($1) || '@example.com', $4, '2030-01-01', 'inactive', 'permanent', 'monthly', 0, 600, 2200) RETURNING id",
      [code, first, last, dept])).rows[0].id;
  };
  ada = await add('ZQPF-1', 'Ada', 'Zqowusu');
  kwesi = await add('ZQPF-2', 'Kwesi', 'Zqmensah');
});
test.after(async function () {
  // Only the settings this file changed go back (other files run at the same time).
  var mine = ['commMinDaysBiweekly', 'fullAttendanceBonus', 'transportMinDays'], back = {};
  mine.forEach(function (k) { if (before && before[k] !== undefined) back[k] = before[k]; });
  await pool.query("UPDATE settings SET payroll = (coalesce(payroll, '{}'::jsonb) - $1::text[]) || $2::jsonb WHERE id = 1", [mine, JSON.stringify(back)]);
  await cleanup(); await pool.end();
});

test('the staff file\'s Pay Period sets the pay cycle', async function () {
  var wb = new ExcelJS.Workbook();
  var ws = wb.addWorksheet('Data');
  ws.addRow(['Staf ID', 'Name (ID)', 'Daily Rate', 'Pay Period']);
  ws.addRow(['ZQPF-1', 'Ada Zqowusu', 46.1538, 'BiWeekly']);
  ws.addRow(['ZQPF-2', 'Kwesi Zqmensah', 60, 'Weekly']);
  var p = await records.preview(boss, { buffer: Buffer.from(await wb.xlsx.writeBuffer()) });
  assert.equal(p.rows[0].values.payCycle, 'biweekly');
  assert.equal(p.rows[0].candidates[0].now.payCycle, 'monthly');
  assert.deepEqual(p.rows[1].problems.map(function (x) { return x.field; }), ['payCycle'], 'not a pay period: listed, left out');
  assert.deepEqual(['Monthly - 5th', 'BiWeekly', 'Daily', ''].map(records.cycleOf), ['monthly', 'biweekly', 'daily', null]);
});

test('set_staff_pay: matched by ID and a word of the name; all or nothing; then set', async function () {
  var tool = tools.get('set_staff_pay');
  assert.equal(tool.perm, 'payroll.manage');
  await assert.rejects(tool.prepare(boss, { people: [{ id: 'ZQPF-1', name: 'Someone Else' }] }), /ZQPF-1 is Ada Zqowusu in the OS/);
  await assert.rejects(tool.prepare(boss, { people: [{ id: 'ZQPF-1', name: 'Ada' }, { id: 'ZQPF-404', name: 'Nobody' }] }), /Nothing was changed. .*no one in the OS has ID ZQPF-404/);

  var people = [
    { id: 'zqpf-1', name: 'Zqowusu Ada', pay_cycle: 'biweekly', daily_rate: 46.153846, ssnit_amount: 32.45, transport: 50, comm: 10, skill: 0 },
    { id: 'ZQPF-2', name: 'Kwesi', pay_cycle: 'monthly', daily_rate: 107.630769, ssnit_amount: 33, comm: 10, skill: 40 },
    { id: 'ZQPF-404', name: 'Nobody' }
  ];
  var prepared = await tool.prepare(boss, { people: people, skip_unknown: true });
  assert.match(prepared.summary, /Set the pay of 2 people/);
  assert.match(prepared.summary, /Ada Zqowusu \(ZQPF-1\): biweekly, 46.1538 a day instead of a monthly salary of 2800.00, SSNIT 32.45, transport 50.00, comm 10.00/);
  assert.match(prepared.summary, /Not in the OS, left out: ZQPF-404 Nobody/);
  var done = await tool.execute(boss, prepared.payload);
  assert.match(done.message, /2 people's pay set/);
  var rows = (await pool.query("SELECT code, pay_cycle, daily_rate, basic_salary, allowance, ssnit_salary, transport_allowance, comm_allowance, skill_allowance FROM employees WHERE code LIKE 'ZQPF-%' ORDER BY code")).rows;
  assert.deepEqual(rows.map(function (r) { return [r.code, r.pay_cycle, Number(r.daily_rate), r.basic_salary, Number(r.ssnit_salary), r.transport_allowance == null ? null : Number(r.transport_allowance), Number(r.comm_allowance), Number(r.skill_allowance)]; }),
    [['ZQPF-1', 'biweekly', 46.1538, null, 590, 50, 10, 0], ['ZQPF-2', 'monthly', 107.6308, null, 600, null, 10, 40]]);
});

test('every two weeks: a bonus day for coming all 14 days; communication from 8 days in', async function () {
  await payroll.setSettings(boss, { commMinDaysBiweekly: 8, fullAttendanceBonus: 1, transportMinDays: 10 });
  await pool.query("UPDATE employees SET pay_cycle = 'biweekly', transport_allowance = 50 WHERE code LIKE 'ZQPF-%'");
  await mark(ada, days('2035-03-02', 14));   // every day of the run
  await mark(kwesi, days('2035-03-02', 7));  // 7 days in
  await pool.query("UPDATE employees SET status = 'active' WHERE code LIKE 'ZQPF-%'");
  var run;
  try { run = await payroll.create(boss, { cycle: 'biweekly', periodStart: '2035-03-02', periodEnd: '2035-03-15', payDate: '2035-03-16', companyId: co }); }
  finally { await pool.query("UPDATE employees SET status = 'inactive' WHERE code LIKE 'ZQPF-%'"); }
  var a = run.payslips.find(function (s) { return s.employeeId === ada; });
  assert.deepEqual([a.daysWorked, a.attendanceBonus, a.paidDays], [14, 1, 15]);
  assert.equal(a.basicPay, 692.31, '46.1538 x 15');
  assert.deepEqual([a.transportPay, a.commPay], [50, 10]);
  var k = run.payslips.find(function (s) { return s.employeeId === kwesi; });
  assert.deepEqual([k.daysWorked, k.attendanceBonus, k.transportPay, k.commPay, k.skillPay], [7, 0, 0, 0, 40], 'no transport or communication for 7 days in; skill still');

  // A day taken off by hand: no longer every day, no bonus.
  var edited = (await payroll.editSlip(boss, run.id, ada, 13)).payslips.find(function (s) { return s.employeeId === ada; });
  assert.deepEqual([edited.attendanceBonus, edited.paidDays], [0, 13]);
  var again = (await payroll.recount(boss, run.id, ada)).payslips.find(function (s) { return s.employeeId === ada; });
  assert.deepEqual([again.daysWorked, again.attendanceBonus, again.paidDays], [14, 1, 15], 'counted again from Attendance');
});
