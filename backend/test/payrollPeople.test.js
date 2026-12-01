// Who is on a pay run (payroll.eligible, create's employeeIds): every active
// employee with their pay cycle, the run already paying them for those days;
// a run for the people chosen, each on its cycle; two runs of one month for
// different people, but nobody on two runs for the same days, whatever the
// cycle. Own company (ZQC), March 2034; staff active only while it runs.
var test = require('node:test');
var assert = require('node:assert/strict');
var { pool } = require('../src/db/pool');
var payroll = require('../src/services/payroll.service');
var { buildContext } = require('../src/services/context.service');

var boss, co, ann, ben, cee, ids;
var MARCH = { periodStart: '2034-03-01', periodEnd: '2034-03-31', payDate: '2034-03-31' };
async function cleanup() {
  await pool.query("DELETE FROM payslips WHERE employee_id IN (SELECT id FROM employees WHERE code LIKE 'ZQC-%')");
  await pool.query("DELETE FROM pay_runs WHERE company_id IN (SELECT id FROM companies WHERE code = 'ZQC')");
  await pool.query("DELETE FROM employees WHERE code LIKE 'ZQC-%'");
  await pool.query("DELETE FROM departments WHERE code = 'ZQCF'");
  await pool.query("DELETE FROM companies WHERE code = 'ZQC'");
}
async function emp(code, dept, cycle) {
  return (await pool.query(
    "INSERT INTO employees (code, first_name, last_name, email, department_id, hire_date, status, employment_type, pay_cycle, daily_rate) " +
    "VALUES ($1, 'Zq', $1, lower($1) || '@example.com', $2, '2030-01-01', 'inactive', 'permanent', $3, 50) RETURNING id",
    [code, dept, cycle])).rows[0].id;
}
// The staff are active only for the call.
async function active(fn) {
  await pool.query("UPDATE employees SET status = 'active' WHERE id = ANY($1::uuid[])", [ids]);
  try { return await fn(); } finally { await pool.query("UPDATE employees SET status = 'inactive' WHERE id = ANY($1::uuid[])", [ids]); }
}
function run(p) { return active(function () { return payroll.create(boss, Object.assign({ companyId: co }, MARCH, p)); }); }

test.before(async function () {
  boss = await buildContext((await pool.query("SELECT id FROM users WHERE email = 'kelvin.duho@bplghana.com'")).rows[0].id);
  await cleanup();
  co = (await pool.query("INSERT INTO companies (code, name) VALUES ('ZQC', 'Zqc Works') RETURNING id")).rows[0].id;
  var dept = (await pool.query("INSERT INTO departments (code, name, company_id) VALUES ('ZQCF', 'Zqc Floor', $1) RETURNING id", [co])).rows[0].id;
  ann = await emp('ZQC-1', dept, 'monthly');
  ben = await emp('ZQC-2', dept, 'monthly');
  cee = await emp('ZQC-3', dept, 'biweekly');
  ids = [ann, ben, cee];
});
test.after(async function () { await cleanup(); await pool.end(); });

test('everyone who could be on a run, with their pay cycle', async function () {
  var list = await active(function () { return payroll.eligible(boss, Object.assign({ companyId: co }, MARCH)); });
  assert.deepEqual(list.map(function (e) { return [e.code, e.payCycle, e.onRun]; }), [['ZQC-1', 'monthly', null], ['ZQC-2', 'monthly', null], ['ZQC-3', 'biweekly', null]]);
  await assert.rejects(payroll.eligible(Object.assign({}, boss, { can: function () { return false; } }), {}), function (e) { return e.code === 'forbidden'; });
});

test('a run for the people chosen; another run of the month for others; nobody paid twice for the same days', async function () {
  await assert.rejects(run({ cycle: 'monthly', employeeIds: [] }), function (e) { return e.code === 'invalid'; });
  await assert.rejects(run({ cycle: 'biweekly', employeeIds: [ann] }), /Zq ZQC-1 is not active on the biweekly pay cycle/);

  var first = await run({ cycle: 'monthly', employeeIds: [ann] });
  assert.deepEqual(first.payslips.map(function (s) { return s.employeeId; }), [ann]);
  var second = await run({ cycle: 'monthly', employeeIds: [ben] });
  assert.deepEqual(second.payslips.map(function (s) { return s.employeeId; }), [ben], 'a second monthly run, for someone else');
  var fortnight = await run({ cycle: 'biweekly', periodStart: '2034-03-01', periodEnd: '2034-03-14' });
  assert.deepEqual(fortnight.payslips.map(function (s) { return s.employeeId; }), [cee], 'without a choice: everyone on the cycle');

  await assert.rejects(run({ cycle: 'monthly', employeeIds: [ann, ben] }), new RegExp(first.runNo + ' already pays Zq ZQC-1; ' + second.runNo + ' already pays Zq ZQC-2'));
  // Moved to the monthly cycle, the fortnightly person is already paid for the first half of March.
  await pool.query("UPDATE employees SET pay_cycle = 'monthly' WHERE id = $1", [cee]);
  await assert.rejects(run({ cycle: 'monthly', employeeIds: [cee] }), new RegExp(fortnight.runNo + ' already pays Zq ZQC-3'));
  var april = await run({ cycle: 'monthly', periodStart: '2034-04-01', periodEnd: '2034-04-30', employeeIds: [cee] });
  assert.equal(april.payslips.length, 1);

  var list = await active(function () { return payroll.eligible(boss, Object.assign({ companyId: co }, MARCH)); });
  assert.deepEqual(list.map(function (e) { return [e.code, e.payCycle, e.onRun && e.onRun.runNo]; }),
    [['ZQC-1', 'monthly', first.runNo], ['ZQC-2', 'monthly', second.runNo], ['ZQC-3', 'monthly', fortnight.runNo]]);
});
