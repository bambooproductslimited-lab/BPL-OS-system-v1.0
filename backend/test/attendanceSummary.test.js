// The attendance report (attendanceSummary.service.js): per person over a
// range, with the punctuality group that sets apart whoever is late again
// and again. A test department (ZAS) in Star Bar (open every day) with four
// made-up people, in May 2031.
var test = require('node:test');
var assert = require('node:assert/strict');
var { pool } = require('../src/db/pool');
var { buildContext } = require('../src/services/context.service');
var S = require('../src/services/attendanceSummary.service');

var admin, dep, late, punctual, sometimes, noShift;
async function cleanup() {
  await pool.query("DELETE FROM attendance WHERE employee_id IN (SELECT id FROM employees WHERE code LIKE 'ZAS-%')");
  await pool.query("DELETE FROM employees WHERE code LIKE 'ZAS-%'");
  await pool.query("DELETE FROM departments WHERE code LIKE 'ZAS-%'");
}
async function person(code, name, start) {
  return (await pool.query("INSERT INTO employees (code, first_name, last_name, email, department_id, position_title, hire_date, shift_start, shift_end) VALUES ($1, 'Zq', $2, $3, $4, 'Waiter', '2030-01-01', $5, $6) RETURNING id",
    [code, name, code.toLowerCase() + '@example.com', dep, start, start ? '17:00' : null])).rows[0].id;
}
async function came(id, day, inAt, outAt) {
  await pool.query("INSERT INTO attendance (employee_id, date, clock_in, clock_out, status, source) VALUES ($1, $2, $3, $4, 'present', 'adjustment')", [id, day, inAt, outAt]);
}

test.before(async function () {
  await cleanup();
  admin = await buildContext((await pool.query("SELECT id FROM users WHERE email = 'kelvin.duho@bplghana.com'")).rows[0].id);
  var sbr = (await pool.query("SELECT id FROM companies WHERE code = 'SBR'")).rows[0].id;
  dep = (await pool.query("INSERT INTO departments (code, name, company_id) VALUES ('ZAS-1', 'ZAS Floor', $1) RETURNING id", [sbr])).rows[0].id;
  late = await person('ZAS-1', 'Always Late', '08:00');
  punctual = await person('ZAS-2', 'On Time', '08:00');
  sometimes = await person('ZAS-3', 'Now And Then', '08:00');
  noShift = await person('ZAS-4', 'No Start', null);
  var days = ['2031-05-05', '2031-05-06', '2031-05-07', '2031-05-08'];
  for (var i = 0; i < days.length; i++) {
    await came(late, days[i], i === 3 ? '08:00' : '08:45', '17:00');       // 3 of 4 late, 45 min past 08:00
    await came(punctual, days[i], '07:50', '17:00');
    await came(sometimes, days[i], i === 0 ? '09:00' : '07:55', '17:00');   // 1 of 4 late
    await came(noShift, days[i], '09:30', '17:00');
  }
});
test.after(cleanup);

test('the report puts whoever is late again and again apart', async function () {
  var r = await S.summary(admin, '2031-05-05', '2031-05-09', { departmentId: dep });
  var by = {};
  r.people.forEach(function (p) { by[p.employeeId] = p; });
  assert.equal(by[late].group, 'always');
  assert.equal(by[late].late, 3);
  assert.equal(by[late].worked, 4);
  assert.equal(by[late].absent, 1);             // the 9th: no record, a workday
  assert.equal(by[late].worstMinutes > 0, true);
  assert.equal(by[late].usualArrival, 45);      // usually 45 minutes after 08:00
  assert.equal(by[punctual].group, 'onTime');
  assert.equal(by[punctual].usualArrival, -10);
  assert.equal(by[punctual].hours, 36.7);       // 4 × 9 h 10 min
  assert.equal(by[sometimes].group, 'sometimes');
  assert.equal(by[noShift].group, 'noShift');
  // The worst first.
  assert.equal(r.people[0].employeeId, late);
  assert.equal(r.groups.always, 1);
  assert.equal(r.totals.people, 4);
  assert.equal(r.departments.length, 1);
  assert.equal(r.weekdays.length, 7);
});

test('only someone who may see everyone’s attendance gets the report', async function () {
  var alice = await buildContext((await pool.query("SELECT id FROM users WHERE email = 'alice.kamau@bplghana.com'")).rows[0].id);
  if (alice.can('attendance.read.all')) return;
  await assert.rejects(S.summary(alice, '2031-05-05', '2031-05-09', {}), /attendance\.read\.all/);
});
