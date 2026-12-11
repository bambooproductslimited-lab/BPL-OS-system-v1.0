var { pool, withTransaction } = require('../db/pool');
var { fail } = require('../utils/errors');
var { V, businessDays } = require('../utils/validate');
var { audit } = require('../utils/audit');
var { nextDocNumber } = require('../utils/documents');
var { computePaye } = require('../utils/payroll');
var { restWeekdays } = require('../utils/workWeek');
var advances = require('./advances.service');
var overtime = require('./overtime.service');
var salesShares = require('./salesShares.service');
var shiftBoard = require('./shiftBoard.service');

// Payroll: employees are paid a daily rate (employees.daily_rate) on one of
// three cycles (employees.pay_cycle — 'monthly', paid on the 5th per Company
// Settings, 'biweekly', or 'daily' for staff paid out per day worked). A pay
// run computes each employee's days worked
// from Attendance (present/late = 1 worked day; absent/leave/off don't
// count) over the chosen period, then gross/SSNIT/PAYE/net — see
// computePaye() in utils/payroll.js for the important caveat on the tax
// figures.
//
// Or (migration 0108) a monthly basic salary and allowance
// (employees.basic_salary / allowance): the run pays them cut by the days
// paid for — present or late, plus approved paid
// leave — out of the month's working days (not their rest days, Sundays
// unless their work week says otherwise). SSNIT is on basic only; the allowance is not taxed.
//
// Public holidays (migration 0144): the company's holidays (Holidays list)
// that fall on an employee's working days in the period are paid days,
// for daily-rate and salaried staff alike — unless they worked that day,
// which is paid already. Only for someone paid for at least one other day
// in the period (not a person who never came), and not before they were
// hired. payslips.holidays_paid says how many of the days paid they were.
//
// A share of a restaurant's sales (migration 0235, salesShares.service.js),
// e.g. 10% of the Japanese food sold, is worked out for the run's dates and
// paid on top: taxed with the basic like overtime, not counted for SSNIT.
//
// SSNIT (migration 0145) is worked out on the person's salary for SSNIT
// (employees.ssnit_salary, else their basic salary), whatever days they
// worked: staff 5.5%, employer 13% of it each month. A run shorter than
// a month charges its share of the month (its days over the month's), a
// run with nothing earned charges none. A daily-rate person with no
// salary for SSNIT pays it on what they earned, as before.

function todayISO() { return new Date().toISOString().slice(0, 10); }

async function getPayrollSettings(db) {
  var res = await db.query('SELECT payroll FROM settings WHERE id = 1');
  return res.rows[0].payroll;
}

// The payroll sheet's rules (settings.payroll, migration 0231): the day the
// monthly pay period starts (the 27th: 27 October to 26 November), the days
// in that earn the transport allowance, and the communication allowance for
// everyone on the monthly cycle whose record gives none of their own.
function sheetRules(payroll) {
  var p = payroll || {};
  var start = Math.round(Number(p.periodStartDay));
  return {
    periodStartDay: start >= 1 && start <= 28 ? start : 1,
    transportMinDays: p.transportMinDays == null || p.transportMinDays === '' ? 10 : Math.max(0, Number(p.transportMinDays) || 0),
    commAllowance: Math.max(0, Math.round((Number(p.commAllowance) || 0) * 100) / 100),
    // Every two weeks (migration 0232): communication from this many days
    // in, and bonus days for coming every day of the run.
    commMinDaysBiweekly: Math.max(0, Math.round(Number(p.commMinDaysBiweekly) || 0)),
    fullAttendanceBonus: Math.max(0, Number(p.fullAttendanceBonus) || 0)
  };
}
// The bonus for coming every day of a two-week run (the sheet: 14 days in,
// one more day's pay).
function attendanceBonus(rules, cycle, daysIn, periodStart, periodEnd) {
  return cycle === 'biweekly' && rules.fullAttendanceBonus > 0 && daysIn >= periodDays(periodStart, periodEnd) ? rules.fullAttendanceBonus : 0;
}
// The allowances on one payslip: transport for someone in for at least
// transportMinDays days, communication (their own, or the company's for
// the monthly cycle) and skill; none for someone paid for no day.
function allowancesFor(emp, rules, daysIn, paidDays, cycle) {
  if (!(paidDays > 0)) return { transport: 0, comm: 0, skill: 0 };
  var r2 = function (n) { return Math.round(Number(n || 0) * 100) / 100; };
  var commDue = !(cycle === 'biweekly' && daysIn < rules.commMinDaysBiweekly);
  return {
    transport: emp.transport_allowance != null && daysIn >= rules.transportMinDays ? r2(emp.transport_allowance) : 0,
    comm: !commDue ? 0 : emp.comm_allowance != null ? r2(emp.comm_allowance) : emp.pay_cycle === 'monthly' ? rules.commAllowance : 0,
    skill: r2(emp.skill_allowance)
  };
}
// Days typed in on a payslip on top of those counted: bonus days and days
// added, less days taken off for lateness.
function adjustmentsOf(x) {
  var n = function (v, label) {
    if (v === undefined || v === null || v === '') return 0;
    var d = Number(v);
    if (!(d >= 0) || d > 62) fail('invalid', label + ' must be a number of days from 0 to 62.');
    return Math.round(d * 100) / 100;
  };
  return { bonusDays: n(x.bonusDays, 'Bonus days'), daysAdded: n(x.daysAdded, 'Days added'), lateDays: n(x.lateDays, 'Late days') };
}
function paidDaysOf(days, adj) {
  return Math.max(0, Math.round((Number(days) + adj.bonusDays + adj.daysAdded - adj.lateDays) * 100) / 100);
}

function periodScaleFor(periodStart, periodEnd) {
  var days = Math.round((new Date(periodEnd + 'T00:00') - new Date(periodStart + 'T00:00')) / 86400000) + 1;
  return days / 30;
}

function rowToPayRun(r, extra) {
  return Object.assign({
    id: r.id, runNo: r.run_no, cycle: r.cycle, periodStart: r.period_start, periodEnd: r.period_end,
    payDate: r.pay_date, status: r.status, createdBy: r.created_by, createdAt: r.created_at,
    approvedBy: r.approved_by, approvedAt: r.approved_at, companyId: r.company_id || null
  }, extra || {});
}

function rowToPayslip(r, extra) {
  return Object.assign({
    id: r.id, payRunId: r.pay_run_id, employeeId: r.employee_id, daysWorked: Number(r.days_worked),
    dailyRate: Number(r.daily_rate), grossPay: Number(r.gross_pay), ssnitEmployee: Number(r.ssnit_employee),
    ssnitEmployer: Number(r.ssnit_employer), taxableIncome: Number(r.taxable_income), payeTax: Number(r.paye_tax),
    payeByCompany: !!r.paye_by_company, netPay: Number(r.net_pay),
    payBasis: r.pay_basis || 'daily', basicPay: Number(r.basic_pay), allowancePay: Number(r.allowance_pay),
    monthlyBasic: r.monthly_basic == null ? null : Number(r.monthly_basic), monthlyAllowance: r.monthly_allowance == null ? null : Number(r.monthly_allowance),
    workingDays: r.working_days == null ? null : r.working_days, amountsEdited: !!r.amounts_edited,
    holidaysPaid: Number(r.holidays_paid || 0), advanceDeduction: Number(r.advance_deduction || 0),
    overtimeHours: Number(r.overtime_hours || 0), overtimePay: Number(r.overtime_pay || 0),
    ssnitSalary: r.ssnit_salary == null ? null : Number(r.ssnit_salary),
    unpaidDays: Array.isArray(r.unpaid_days) ? r.unpaid_days : null, daysEdited: !!r.days_edited,
    // The days typed in on top of those counted, the days paid for, and
    // the allowances (migration 0231).
    bonusDays: Number(r.bonus_days || 0), daysAdded: Number(r.days_added || 0), lateDays: Number(r.late_days || 0),
    paidDays: Math.max(0, Math.round((Number(r.days_worked) + Number(r.bonus_days || 0) + Number(r.days_added || 0) - Number(r.late_days || 0)) * 100) / 100) + Number(r.attendance_bonus || 0),
    attendanceBonus: Number(r.attendance_bonus || 0),
    transportPay: Number(r.transport_pay || 0), commPay: Number(r.comm_pay || 0), skillPay: Number(r.skill_pay || 0),
    // A share of a restaurant's sales, and how it was worked out (migration 0235).
    salesSharePay: Number(r.sales_share_pay || 0), salesShares: Array.isArray(r.sales_shares) ? r.sales_shares : [],
    // Shifts worked from the shift board (shiftBoard.service.js), paid at the
    // shift's amount in place of the daily rate for those days: in the basic.
    shiftPay: Number(r.shift_pay || 0), shiftLines: Array.isArray(r.shift_lines) ? r.shift_lines : []
  }, extra || {});
}

// companyPaysPaye: the employee's company pays their PAYE (companies.
// pays_staff_paye), so it isn't taken off their take-home pay; it is still
// worked out the same way and still owed to GRA, as a cost to the company.
// pay: { basic, allowance } for the period. SSNIT (staff and employer) is
// on basic only; PAYE on basic less staff SSNIT (the allowance is not
// taxed), with its bands scaled to the period.
// ssnitOn: what SSNIT is worked out on for this run (the share of the
// salary for SSNIT), or null for the basic earned.
// pay.overtime (overtime.service.js) is taxed with the basic, and is not
// counted for SSNIT.
async function computeSlipFields(db, pay, periodScale, companyPaysPaye, ssnitOn) {
  var payroll = await getPayrollSettings(db);
  var basic = Math.round(pay.basic * 100) / 100, allowance = Math.round((pay.allowance || 0) * 100) / 100;
  var extra = Math.round((pay.overtime || 0) * 100) / 100;
  // A share of sales: taxed with the basic, like overtime; no SSNIT on it.
  var share = Math.round((pay.salesShare || 0) * 100) / 100;
  // Transport, communication and skill: paid on top, not taxed.
  var transport = Math.round((pay.transport || 0) * 100) / 100, comm = Math.round((pay.comm || 0) * 100) / 100, skill = Math.round((pay.skill || 0) * 100) / 100;
  var grossPay = Math.round((basic + allowance + extra + share + transport + comm + skill) * 100) / 100;
  var onSsnit = ssnitOn == null ? basic : ssnitOn;
  var ssnitEmployee = Math.round(onSsnit * (payroll.ssnitEmployeeRate / 100) * 100) / 100;
  var ssnitEmployer = Math.round(onSsnit * (payroll.ssnitEmployerRate / 100) * 100) / 100;
  var taxableIncome = Math.max(0, Math.round((basic + extra + share - ssnitEmployee) * 100) / 100);
  var payeTax = computePaye(taxableIncome, payroll.payeBands, periodScale);
  var netPay = Math.round((grossPay - ssnitEmployee - (companyPaysPaye ? 0 : payeTax)) * 100) / 100;
  return { basicPay: basic, allowancePay: allowance, transportPay: transport, commPay: comm, skillPay: skill, salesSharePay: share, grossPay: grossPay, ssnitEmployee: ssnitEmployee, ssnitEmployer: ssnitEmployer, taxableIncome: taxableIncome, payeTax: payeTax, payeByCompany: !!companyPaysPaye, netPay: netPay };
}

// A monthly amount for the days paid: monthly x paid days / the month's
// working days, never more than the period's share of the month.
function salaryShare(monthly, paidDays, workingDays, monthWorkingDays) {
  if (!monthly || !monthWorkingDays) return 0;
  return Math.round(Number(monthly) * Math.min(Number(paidDays), workingDays) / monthWorkingDays * 100) / 100;
}
function iso(d) { return d.toISOString().slice(0, 10); }
// The run's share of a month: its days over the days of the month it ends
// in, at most the whole month. A full calendar month is 1, and so is any
// run of 28 days or more (27 October to 26 November is a month's pay).
function monthShare(periodStart, periodEnd) {
  var s = String(periodStart).slice(0, 10), e = String(periodEnd).slice(0, 10);
  var days = Math.round((new Date(e + 'T00:00:00Z') - new Date(s + 'T00:00:00Z')) / 86400000) + 1;
  if (days >= 28) return 1;
  var end = new Date(e + 'T00:00:00Z');
  var inMonth = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + 1, 0)).getUTCDate();
  return Math.min(1, days / inMonth);
}
// What SSNIT is worked out on in a run: the share of the monthly salary
// for SSNIT, none when nothing was paid, null when on the basic earned.
function ssnitOnFor(monthly, daysPaid, periodStart, periodEnd) {
  if (monthly == null) return null;
  if (!(Number(daysPaid) > 0)) return 0;
  return Math.round(Number(monthly) * monthShare(periodStart, periodEnd) * 100) / 100;
}
// Second shifts worked (migration 0112): staff on two shifts a day are paid
// each shift as a day, so these are days on top of the period's working days.
async function secondShiftsWorked(db, employeeId, from, to) {
  var r = await db.query(
    "SELECT count(*)::int AS n FROM attendance WHERE employee_id = $1 AND shift_no = 2 AND status IN ('present','late') AND date BETWEEN $2 AND $3",
    [employeeId, from, to]);
  return r.rows[0].n;
}
async function holidaySet(db, companyId, from, to) {
  if (!companyId) return new Set();
  var r = await db.query("SELECT to_char(date, 'YYYY-MM-DD') AS d FROM holidays WHERE company_id = $1 AND date BETWEEN $2 AND $3", [companyId, from, to]);
  return new Set(r.rows.map(function (x) { return x.d; }));
}
// Days paid for, for a salaried employee: present or late, plus approved
// paid leave on working days not already counted as present or late.
async function paidDaysFor(db, employeeId, from, to, holidays, restDays) {
  var att = await db.query(
    "SELECT to_char(date, 'YYYY-MM-DD') AS d, status FROM attendance WHERE employee_id = $1 AND date BETWEEN $2 AND $3", [employeeId, from, to]);
  var marked = {}, days = 0;
  att.rows.forEach(function (a) {
    if (a.status === 'present' || a.status === 'late') { marked[a.d] = true; days += 1; }
  });
  var leave = await db.query(
    "SELECT to_char(greatest(lr.start_date, $2::date), 'YYYY-MM-DD') AS s, to_char(least(lr.end_date, $3::date), 'YYYY-MM-DD') AS e " +
    "FROM leave_requests lr JOIN leave_types lt ON lt.id = lr.leave_type_id " +
    "WHERE lr.employee_id = $1 AND lr.status = 'approved' AND lt.paid AND lr.start_date <= $3 AND lr.end_date >= $2", [employeeId, from, to]);
  var counted = {};
  leave.rows.forEach(function (l) {
    for (var d = new Date(l.s + 'T00:00:00Z'); iso(d) <= l.e; d = new Date(d.getTime() + 86400000)) {
      var k = iso(d);
      if (restDays.indexOf(d.getUTCDay()) >= 0 || holidays.has(k) || marked[k] || counted[k]) continue;
      counted[k] = true; days += 1;
    }
  });
  return { days: days, leave: counted };
}
// The company's holidays in a period that fall on someone's working days,
// from the day they were hired, and that they didn't work (worked = the
// set of days they were present or late).
function holidaysToPay(holidays, from, to, restDays, hireDate, worked) {
  var out = [];
  holidays.forEach(function (k) {
    if (k < from || k > to || (hireDate && k < hireDate) || worked[k]) return;
    if (restDays.indexOf(new Date(k + 'T00:00:00Z').getUTCDay()) >= 0) return;
    out.push(k);
  });
  return out;
}
async function daysPresent(db, employeeId, from, to) {
  var r = await db.query("SELECT DISTINCT to_char(date, 'YYYY-MM-DD') AS d FROM attendance WHERE employee_id = $1 AND status IN ('present','late') AND date BETWEEN $2 AND $3", [employeeId, from, to]);
  var m = {};
  r.rows.forEach(function (x) { m[x.d] = true; });
  return m;
}
function monthOf(periodEnd) {
  var e = new Date(String(periodEnd).slice(0, 10) + 'T00:00:00Z');
  return { start: iso(new Date(Date.UTC(e.getUTCFullYear(), e.getUTCMonth(), 1))), end: iso(new Date(Date.UTC(e.getUTCFullYear(), e.getUTCMonth() + 1, 0))) };
}

// A payslip's columns from days_worked on, in the order create's INSERT
// and recount's UPDATE use them.
function slipValues(f) {
  var s = f.slip, b = f.basis;
  return [f.days.daysWorked, f.dailyRate, s.grossPay, s.ssnitEmployee, s.ssnitEmployer, s.taxableIncome, s.payeTax, f.net, s.payeByCompany,
    b.basis, s.basicPay, s.allowancePay, b.monthlyBasic, b.monthlyAllowance, b.workingDays, b.monthWorkingDays, f.days.holidaysPaid, f.ssnitMonthly,
    f.advance, f.ot.hours, f.ot.pay, f.days.unpaidDays == null ? null : JSON.stringify(f.days.unpaidDays),
    f.adj.bonusDays, f.adj.daysAdded, f.adj.lateDays, s.transportPay, s.commPay, s.skillPay, f.attendanceBonus,
    s.salesSharePay, f.share.lines.length ? JSON.stringify(f.share.lines) : null,
    f.shift.amount, f.shift.lines.length ? JSON.stringify(f.shift.lines) : null];
}

// One employee as a pay run reads them.
var EMP_SQL =
  "SELECT e.id, e.daily_rate, e.hourly_rate, e.basic_salary, e.allowance, e.ssnit_salary, e.work_days, to_char(e.hire_date, 'YYYY-MM-DD') AS hire_date, " +
  'e.pay_cycle, e.transport_allowance, e.comm_allowance, e.skill_allowance, ' +
  'c.id AS company_id, coalesce(c.pays_staff_paye, false) AS pays_staff_paye FROM employees e ' +
  'LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN companies c ON c.id = d.company_id ';

// The days one payslip pays for, from Attendance, approved paid leave and
// the company's holidays as they are now. Reads only.
// Daily rate: present or late days, plus the holidays not worked (for
// someone paid for another day). Salaried: those days and paid leave out of
// the period's working days (second shifts are days on top), and the
// working days it does not pay (unpaidDays).
async function countDays(db, emp, periodStart, periodEnd) {
  var month = monthOf(periodEnd);
  var hol = await holidaySet(db, emp.company_id, month.start < periodStart ? month.start : periodStart, month.end > periodEnd ? month.end : periodEnd);
  var rest = restWeekdays(emp.work_days);
  var present = await daysPresent(db, emp.id, periodStart, periodEnd);
  var holPaid = holidaysToPay(hol, periodStart, periodEnd, rest, emp.hire_date, present);
  if (emp.basic_salary == null) {
    var worked = Number((await db.query(
      "SELECT count(*) FILTER (WHERE status IN ('present','late')) AS n FROM attendance WHERE employee_id = $1 AND date BETWEEN $2 AND $3",
      [emp.id, periodStart, periodEnd])).rows[0].n);
    if (worked > 0) worked += holPaid.length; else holPaid = [];
    return { salaried: false, daysWorked: worked, holidaysPaid: holPaid.length, workingDays: null, monthWorkingDays: null, unpaidDays: null };
  }
  // Holidays are working days here, paid like any other. A month-long run
  // (27 October to 26 November) is paid out of its own working days.
  var workingDays = businessDays(periodStart, periodEnd, null, rest);
  var monthWorkingDays = periodDays(periodStart, periodEnd) >= 28 ? workingDays : businessDays(month.start, month.end, null, rest);
  var paid = await paidDaysFor(db, emp.id, periodStart, periodEnd, hol, rest);
  var days = paid.days;
  if (days > 0) days += holPaid.length; else holPaid = [];
  // A second shift is another day's pay, over and above the working days.
  workingDays += await secondShiftsWorked(db, emp.id, periodStart, periodEnd);
  var unpaid = [];
  for (var d = new Date(periodStart + 'T00:00:00Z'); iso(d) <= periodEnd; d = new Date(d.getTime() + 86400000)) {
    var k = iso(d);
    if (rest.indexOf(d.getUTCDay()) >= 0 || present[k] || paid.leave[k] || holPaid.indexOf(k) >= 0) continue;
    unpaid.push(k);
  }
  return { salaried: true, daysWorked: days, holidaysPaid: holPaid.length, workingDays: workingDays, monthWorkingDays: monthWorkingDays, unpaidDays: unpaid };
}

// Everything on one payslip: days, pay, allowances, SSNIT, PAYE, the
// approved overtime not paid yet (attached to the run) and the salary
// advance repaid (the sheet's IOU). adj: the days typed in on top of those
// counted (adjustmentsOf), kept when a run is counted again.
async function slipFigures(client, emp, runId, periodStart, periodEnd, adj, cycle) {
  adj = adj || { bonusDays: 0, daysAdded: 0, lateDays: 0 };
  var rules = sheetRules(await getPayrollSettings(client));
  var days = await countDays(client, emp, periodStart, periodEnd);
  var daysIn = days.daysWorked - days.holidaysPaid;
  var bonus = attendanceBonus(rules, cycle || emp.pay_cycle, daysIn, periodStart, periodEnd);
  var paidDays = Math.round((paidDaysOf(days.daysWorked, adj) + bonus) * 100) / 100;
  var dailyRate = Number(emp.daily_rate);
  var basis = { basis: 'daily', monthlyBasic: null, monthlyAllowance: null, workingDays: null, monthWorkingDays: null };
  var pay = { basic: dailyRate * paidDays, allowance: 0 };
  if (days.salaried) {
    basis = { basis: 'salary', monthlyBasic: Number(emp.basic_salary), monthlyAllowance: Number(emp.allowance || 0), workingDays: days.workingDays, monthWorkingDays: days.monthWorkingDays };
    pay = {
      basic: salaryShare(basis.monthlyBasic, paidDays, days.workingDays, days.monthWorkingDays),
      allowance: salaryShare(basis.monthlyAllowance, paidDays, days.workingDays, days.monthWorkingDays)
    };
  }
  // Shifts from the shift board: each worked one is paid what the shift
  // pays, in place of the daily rate for that day (daily-paid people).
  var shift = days.salaried ? { amount: 0, count: 0, lines: [] } : await shiftBoard.forSlip(client, emp.id, periodStart, periodEnd);
  if (shift.count) pay.basic = dailyRate * Math.max(0, paidDays - shift.count) + shift.amount;
  var extras = allowancesFor(emp, rules, daysIn, paidDays, cycle || emp.pay_cycle);
  pay.transport = extras.transport; pay.comm = extras.comm; pay.skill = extras.skill;
  var ssnitMonthly = emp.ssnit_salary != null ? Number(emp.ssnit_salary) : days.salaried ? Number(emp.basic_salary) : null;
  var ot = await overtime.forSlip(client, emp, runId, periodEnd);
  pay.overtime = ot.pay;
  var share = await salesShares.forSlip(client, emp.id, periodStart, periodEnd);
  pay.salesShare = share.amount;
  var slip = await computeSlipFields(client, pay, periodScaleFor(periodStart, periodEnd), emp.pays_staff_paye, ssnitOnFor(ssnitMonthly, paidDays, periodStart, periodEnd));
  // A salary advance being repaid comes off the take-home pay (advances.service.js).
  var advance = await advances.forSlip(client, emp.id, slip.netPay);
  return { days: days, adj: adj, attendanceBonus: bonus, dailyRate: days.salaried ? 0 : dailyRate, basis: basis, slip: slip, ssnitMonthly: ssnitMonthly, advance: advance, ot: ot, share: share, shift: shift,
    net: Math.round((slip.netPay - advance) * 100) / 100 };
}

// payroll.payslipHistory — one employee's payslips across every run,
// newest pay date first, optionally narrowed to a period. Used by the
// Payroll screen's employee filter so admins can see one person's pay
// history instead of hunting through each run.
async function payslipHistory(ctx, employeeId, from, to) {
  if (!ctx.can('payroll.read')) fail('forbidden', 'Your role does not allow this action (payroll.read).');
  if (!employeeId) fail('invalid', 'employeeId is required.');
  var empRes = await pool.query('SELECT id, code, first_name, last_name FROM employees WHERE id = $1', [employeeId]);
  var employee = empRes.rows[0];
  if (!employee) fail('notfound', 'Employee not found.');

  var where = ['p.employee_id = $1'];
  var params = [employeeId];
  if (from) { params.push(V.date(from, 'From date')); where.push('pr.period_end >= $' + params.length); }
  if (to) { params.push(V.date(to, 'To date')); where.push('pr.period_start <= $' + params.length); }

  var res = await pool.query(
    'SELECT p.*, pr.run_no, pr.cycle, pr.period_start, pr.period_end, pr.pay_date, pr.status AS run_status ' +
    'FROM payslips p JOIN pay_runs pr ON pr.id = p.pay_run_id ' +
    'WHERE ' + where.join(' AND ') + ' ORDER BY pr.pay_date DESC',
    params
  );
  var payslips = res.rows.map(function (r) {
    return rowToPayslip(r, {
      runNo: r.run_no, cycle: r.cycle, periodStart: r.period_start, periodEnd: r.period_end,
      payDate: r.pay_date, runStatus: r.run_status
    });
  });
  return { employeeId: employee.id, employeeCode: employee.code, employeeName: employee.first_name + ' ' + employee.last_name, payslips: payslips };
}

// payroll.listRuns — params.companyId narrows to runs relevant to that one
// company: a run created specifically FOR that company (see create()'s
// companyId option), plus every "All companies" run (company_id null),
// since those still contain that company's payslips even though they
// weren't scoped to just it. Only a run scoped to a DIFFERENT company gets
// excluded — an "All companies" run is never hidden by this filter.
async function list(ctx, params) {
  if (!ctx.can('payroll.read')) fail('forbidden', 'Your role does not allow this action (payroll.read).');
  // With each run: its totals (what staff take home, what the company
  // pays in all — gross plus the employer's SSNIT — and the SSNIT and PAYE
  // owed to the authorities), who approved it, and how many payslips have
  // no days worked.
  var res = await pool.query(
    'SELECT pr.*, e.first_name, e.last_name, a.first_name AS a_first, a.last_name AS a_last, c.name AS company_name, t.* ' +
    'FROM pay_runs pr JOIN employees e ON e.id = pr.created_by LEFT JOIN employees a ON a.id = pr.approved_by LEFT JOIN companies c ON c.id = pr.company_id ' +
    'LEFT JOIN LATERAL (SELECT count(*)::int AS employee_count, coalesce(sum(net_pay),0) AS total_net, coalesce(sum(gross_pay),0) AS total_gross, ' +
    '  coalesce(sum(ssnit_employee),0) AS total_ssnit_ee, coalesce(sum(ssnit_employer),0) AS total_ssnit_er, coalesce(sum(paye_tax),0) AS total_paye, ' +
    '  coalesce(sum(paye_tax) FILTER (WHERE paye_by_company),0) AS total_paye_co, ' +
    '  count(*) FILTER (WHERE days_worked = 0)::int AS zero_days FROM payslips p WHERE p.pay_run_id = pr.id) t ON true ' +
    'ORDER BY pr.period_end DESC, pr.created_at DESC'
  );
  return res.rows
    .filter(function (r) { return !(params && params.companyId) || !r.company_id || r.company_id === params.companyId; })
    .map(function (r) {
      return rowToPayRun(r, {
        createdByName: r.first_name + ' ' + r.last_name, approvedByName: r.a_first ? r.a_first + ' ' + r.a_last : null,
        companyName: r.company_name || 'All companies',
        employeeCount: r.employee_count, totalNet: Number(r.total_net), totals: totalsOf(r), zeroDays: r.zero_days
      });
    });
}

function totalsOf(r) {
  var gross = Number(r.total_gross), er = Number(r.total_ssnit_er), co = Number(r.total_paye_co);
  return {
    gross: gross, net: Number(r.total_net), ssnitEmployee: Number(r.total_ssnit_ee), ssnitEmployer: er,
    paye: Number(r.total_paye), payeByCompany: co, cost: Math.round((gross + er + co) * 100) / 100
  };
}

// Days in a pay period, both ends counted.
function periodDays(start, end) {
  return Math.round((new Date(String(end).slice(0, 10) + 'T00:00:00Z') - new Date(String(start).slice(0, 10) + 'T00:00:00Z')) / 86400000) + 1;
}

// payroll.getRun — payslips are joined out to their employee's department
// and company (the Companies tier added in migration 0032) so the Payroll
// screen can filter one run's payslips by company/department client-side,
// same as it already does with the employee filter; a pay run itself still
// spans every eligible employee on its cycle regardless of company —
// filtering only narrows what's shown, never what a run contains.
async function get(ctx, id) {
  if (!ctx.can('payroll.read')) fail('forbidden', 'Your role does not allow this action (payroll.read).');
  var runRes = await pool.query(
    'SELECT pr.*, c.name AS company_name, cb.first_name AS c_first, cb.last_name AS c_last, ab.first_name AS a_first, ab.last_name AS a_last ' +
    'FROM pay_runs pr LEFT JOIN companies c ON c.id = pr.company_id LEFT JOIN employees cb ON cb.id = pr.created_by LEFT JOIN employees ab ON ab.id = pr.approved_by WHERE pr.id = $1',
    [id]
  );
  var run = runRes.rows[0];
  if (!run) fail('notfound', 'Pay run not found.');
  var slipsRes = await pool.query(
    'SELECT p.*, e.code, e.first_name, e.last_name, e.position_title, e.ssnit_number, e.tin, d.id AS department_id, d.name AS department_name, c.id AS company_id, c.name AS company_name, c.code AS company_code ' +
    'FROM payslips p JOIN employees e ON e.id = p.employee_id ' +
    'JOIN departments d ON d.id = e.department_id JOIN companies c ON c.id = d.company_id ' +
    'WHERE p.pay_run_id = $1 ORDER BY e.first_name',
    [id]
  );
  var slips = slipsRes.rows.map(function (r) {
    return rowToPayslip(r, {
      employeeCode: r.code, employeeName: r.first_name + ' ' + r.last_name, positionTitle: r.position_title,
      ssnitNumber: r.ssnit_number || null, tin: r.tin || null,
      departmentId: r.department_id, departmentName: r.department_name, companyId: r.company_id, companyName: r.company_name, companyCode: r.company_code || null
    });
  });
  var sum = function (k) { return Math.round(slips.reduce(function (a, x) { return a + x[k]; }, 0) * 100) / 100; };
  var totals = { gross: sum('grossPay'), net: sum('netPay'), ssnitEmployee: sum('ssnitEmployee'), ssnitEmployer: sum('ssnitEmployer'), paye: sum('payeTax') };
  totals.payeByCompany = Math.round(slips.reduce(function (a, x) { return a + (x.payeByCompany ? x.payeTax : 0); }, 0) * 100) / 100;
  totals.cost = Math.round((totals.gross + totals.ssnitEmployer + totals.payeByCompany) * 100) / 100;
  var outOfDate = run.status === 'draft' ? await attendanceSince(run, slips) : 0;
  return Object.assign(rowToPayRun(run), {
    companyName: run.company_name || 'All companies', payslips: slips, totals: totals, periodDays: periodDays(run.period_start, run.period_end), outOfDate: outOfDate,
    createdByName: run.c_first ? run.c_first + ' ' + run.c_last : null, approvedByName: run.a_first ? run.a_first + ' ' + run.a_last : null
  });
}

// A draft run's payslips whose people had their attendance in the period
// changed after the payslip was counted (attendance_changes, kept 35 days),
// and whose days would now come out differently: each gets attendanceNow
// ({ daysWorked, unpaidDays }). Returns how many.
async function attendanceSince(run, slips) {
  var moved = (await pool.query(
    'SELECT DISTINCT p.employee_id FROM payslips p ' +
    'JOIN attendance_changes c ON c.employee_id = p.employee_id AND c.changed_at > p.counted_at ' +
    'LEFT JOIN attendance a ON a.id = c.attendance_id ' +
    "WHERE p.pay_run_id = $1 AND coalesce(a.date, (c.before->>'date')::date) BETWEEN $2 AND $3",
    [run.id, run.period_start, run.period_end])).rows;
  var n = 0;
  for (var i = 0; i < moved.length; i++) {
    var slip = slips.find(function (x) { return x.employeeId === moved[i].employee_id; });
    var emp = slip && (await pool.query(EMP_SQL + 'WHERE e.id = $1', [slip.employeeId])).rows[0];
    if (!emp) continue;
    var now = await countDays(pool, emp, run.period_start, run.period_end);
    if (now.daysWorked === slip.daysWorked) continue;
    slip.attendanceNow = { daysWorked: now.daysWorked, unpaidDays: now.unpaidDays };
    n++;
  }
  return n;
}

// payroll.createRun — one payslip per active employee on the chosen cycle,
// days worked pulled automatically from Attendance for the period.
// p.companyId is optional — when set, the run is scoped to just that
// company's employees (and remembers the scoping on pay_runs.company_id
// for the run list/detail to show later); left unset, this behaves exactly
// as before — every active employee on the cycle, across every company.
async function create(ctx, p) {
  if (!ctx.can('payroll.manage')) fail('forbidden', 'Your role does not allow this action (payroll.manage).');
  var cycle = V.oneOf(p.cycle, ['monthly', 'biweekly', 'daily'], 'Cycle');
  var periodStart = V.date(p.periodStart, 'Period start');
  var periodEnd = V.date(p.periodEnd, 'Period end');
  var payDate = V.date(p.payDate || todayISO(), 'Pay date');
  if (periodEnd < periodStart) fail('invalid', 'Period end must be on or after period start.');

  var companyId = null, companyName = null;
  if (p.companyId) {
    var companyRes = await pool.query('SELECT id, name FROM companies WHERE id = $1', [p.companyId]);
    if (!companyRes.rows[0]) fail('invalid', 'Company is not a valid option.');
    companyId = companyRes.rows[0].id;
    companyName = companyRes.rows[0].name;
  }

  // Only the people chosen for this run (p.employeeIds), when given: each
  // must be active on this cycle (and at this company).
  var chosen = p.employeeIds == null ? null : [].concat(p.employeeIds).map(String);
  if (chosen && !chosen.length) fail('invalid', 'Choose at least one person for this run.');

  var employeesRes = companyId
    ? await pool.query(
        "SELECT e.id, e.daily_rate, e.hourly_rate, e.basic_salary, e.allowance, e.ssnit_salary, e.work_days, to_char(e.hire_date, 'YYYY-MM-DD') AS hire_date, e.pay_cycle, e.transport_allowance, e.comm_allowance, e.skill_allowance, c.id AS company_id, c.pays_staff_paye FROM employees e JOIN departments d ON d.id = e.department_id JOIN companies c ON c.id = d.company_id " +
        "WHERE e.status = 'active' AND e.pay_cycle = $1 AND d.company_id = $2",
        [cycle, companyId]
      )
    : await pool.query(
        "SELECT e.id, e.daily_rate, e.hourly_rate, e.basic_salary, e.allowance, e.ssnit_salary, e.work_days, to_char(e.hire_date, 'YYYY-MM-DD') AS hire_date, e.pay_cycle, e.transport_allowance, e.comm_allowance, e.skill_allowance, c.id AS company_id, coalesce(c.pays_staff_paye, false) AS pays_staff_paye FROM employees e " +
        "LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN companies c ON c.id = d.company_id " +
        "WHERE e.status = 'active' AND e.pay_cycle = $1", [cycle]);
  var people = employeesRes.rows;
  if (chosen) {
    var onCycle = {};
    people.forEach(function (e) { onCycle[e.id] = true; });
    var wrong = chosen.filter(function (id) { return !onCycle[id]; });
    if (wrong.length) {
      var who = (await pool.query("SELECT first_name || ' ' || last_name AS n FROM employees WHERE id::text = ANY($1::text[]) ORDER BY 1", [wrong])).rows.map(function (r) { return r.n; });
      fail('invalid', (who.length ? who.join(', ') : 'Someone chosen') + (wrong.length === 1 ? ' is' : ' are') + ' not active on the ' + cycle + ' pay cycle' + (companyName ? ' at ' + companyName : '') + '. Change their pay cycle first.');
    }
    people = people.filter(function (e) { return chosen.indexOf(e.id) >= 0; });
  }
  if (!people.length) {
    fail('invalid', 'No active employees are on the ' + cycle + ' pay cycle' + (companyName ? ' at ' + companyName : '') + '.');
  }
  // Nobody is paid twice for the same days: not on another run of any
  // cycle that covers any of them. Two runs of one month for different
  // people (the monthly staff, the officers) are fine.
  var twice = (await pool.query(
    "SELECT pr.run_no, array_agg(e.first_name || ' ' || e.last_name ORDER BY e.first_name, e.last_name) AS names FROM payslips p " +
    'JOIN pay_runs pr ON pr.id = p.pay_run_id JOIN employees e ON e.id = p.employee_id ' +
    'WHERE pr.period_start <= $2 AND pr.period_end >= $1 AND p.employee_id = ANY($3::uuid[]) GROUP BY pr.run_no ORDER BY pr.run_no',
    [periodStart, periodEnd, people.map(function (e) { return e.id; })])).rows;
  if (twice.length) {
    fail('conflict', twice.map(function (t) {
      var n = t.names.length;
      return t.run_no + ' already pays ' + (n > 4 ? t.names.slice(0, 3).join(', ') + ' and ' + (n - 3) + ' more' : t.names.join(', '));
    }).join('; ') + ' for some of these days. Leave them off this run, or delete that run if it is still a draft.');
  }

  var newId = await withTransaction(async function (client) {
    var runNo = await nextDocNumber(client, 'payrun');
    var runRes = await client.query(
      "INSERT INTO pay_runs (run_no, cycle, period_start, period_end, pay_date, status, created_by, company_id) VALUES ($1,$2,$3,$4,$5,'draft',$6,$7) RETURNING *",
      [runNo, cycle, periodStart, periodEnd, payDate, ctx.employee.id, companyId]
    );
    var run = runRes.rows[0];

    for (var i = 0; i < people.length; i++) {
      var emp = people[i];
      var f = await slipFigures(client, emp, run.id, periodStart, periodEnd, null, cycle);
      await client.query(
        'INSERT INTO payslips (pay_run_id, employee_id, days_worked, daily_rate, gross_pay, ssnit_employee, ssnit_employer, taxable_income, paye_tax, net_pay, paye_by_company, ' +
        'pay_basis, basic_pay, allowance_pay, monthly_basic, monthly_allowance, working_days, month_working_days, holidays_paid, ssnit_salary, advance_deduction, overtime_hours, overtime_pay, unpaid_days, ' +
        'bonus_days, days_added, late_days, transport_pay, comm_pay, skill_pay, attendance_bonus, sales_share_pay, sales_shares, shift_pay, shift_lines) ' +
        'VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35)',
        [run.id, emp.id].concat(slipValues(f))
      );
    }

    await audit(client, ctx, 'payroll.create', 'pay_run', run.id,
      'Created ' + cycle + ' pay run ' + run.run_no + ' for ' + periodStart + ' to ' + periodEnd +
      (companyName ? ' — ' + companyName : '') + ' (' + people.length + ' employees' + (chosen ? ', chosen' : '') + ').');
    return run.id;
  });

  return get(ctx, newId);
}

// payroll.editSlip — while still a draft, HR/Finance can correct the
// auto-computed days worked (e.g. unpaid leave not reflected in
// Attendance yet), and type the days on top as the payroll sheet does:
// bonus days, days added, and days taken off for lateness (amounts.
// bonusDays / daysAdded / lateDays; left out: as they are). Everything
// downstream — pay, allowances, SSNIT, PAYE — recalculates from that.
async function editSlip(ctx, payRunId, employeeId, daysWorked, amounts) {
  if (!ctx.can('payroll.manage')) fail('forbidden', 'Your role does not allow this action (payroll.manage).');
  var runRes = await pool.query('SELECT * FROM pay_runs WHERE id = $1', [payRunId]);
  var run = runRes.rows[0];
  if (!run) fail('notfound', 'Pay run not found.');
  if (run.status !== 'draft') fail('invalid', 'Only a draft pay run can be edited.');

  var slipRes = await pool.query('SELECT * FROM payslips WHERE pay_run_id = $1 AND employee_id = $2', [payRunId, employeeId]);
  var slip = slipRes.rows[0];
  if (!slip) fail('notfound', 'Payslip not found.');

  var days = daysWorked === undefined || daysWorked === null || daysWorked === '' ? Number(slip.days_worked) : Number(daysWorked);
  if (!(days >= 0)) fail('invalid', 'Days worked must be a non-negative number.');
  var calendarDays = periodDays(run.period_start, run.period_end);
  var extraShifts = await secondShiftsWorked(pool, employeeId, run.period_start, run.period_end);
  var maxDays = calendarDays + extraShifts;
  if (days > maxDays) fail('invalid', extraShifts ? 'This pay period only has ' + calendarDays + ' days and ' + extraShifts + ' second shifts.' : 'This pay period only has ' + maxDays + ' days.');

  amounts = amounts || {};
  var kept = function (k, col) { return amounts[k] === undefined ? Number(slip[col]) : amounts[k]; };
  var adj = adjustmentsOf({ bonusDays: kept('bonusDays', 'bonus_days'), daysAdded: kept('daysAdded', 'days_added'), lateDays: kept('lateDays', 'late_days') });
  var rules = sheetRules(await getPayrollSettings(pool));
  var daysIn = days - Number(slip.holidays_paid || 0);
  var bonus = attendanceBonus(rules, run.cycle, daysIn, run.period_start, run.period_end);
  var paidDays = Math.round((paidDaysOf(days, adj) + bonus) * 100) / 100;

  // Salaried: basic and allowance typed for this run, or else worked out
  // again from the monthly amounts for the days paid. Daily: days x rate.
  var typed = function (v) { return v !== undefined && v !== null && v !== ''; };
  var pay, edited = !!slip.amounts_edited;
  if (slip.pay_basis === 'salary') {
    if (typed(amounts.basicPay) || typed(amounts.allowancePay)) {
      var b = typed(amounts.basicPay) ? Number(amounts.basicPay) : Number(slip.basic_pay);
      var a = typed(amounts.allowancePay) ? Number(amounts.allowancePay) : Number(slip.allowance_pay);
      if (!(b >= 0) || !(a >= 0)) fail('invalid', 'Basic and allowance must be amounts of zero or more.');
      pay = { basic: b, allowance: a };
      edited = true;
    } else {
      pay = {
        basic: salaryShare(slip.monthly_basic, paidDays, slip.working_days, slip.month_working_days),
        allowance: salaryShare(slip.monthly_allowance, paidDays, slip.working_days, slip.month_working_days)
      };
      edited = false;
    }
  } else {
    if (typed(amounts.basicPay) || typed(amounts.allowancePay)) fail('invalid', 'This person is paid a daily rate. Give them a basic salary on their employee record to pay basic and allowance.');
    // Shifts from the shift board keep their own pay; the other days, the daily rate.
    var shiftCount = Array.isArray(slip.shift_lines) ? slip.shift_lines.length : 0;
    pay = { basic: Number(slip.daily_rate) * Math.max(0, paidDays - shiftCount) + Number(slip.shift_pay || 0), allowance: 0 };
  }

  // The allowances, from their record as it is now: transport for the days
  // in (counted or typed, less the public holidays).
  var emp = (await pool.query(EMP_SQL + 'WHERE e.id = $1', [employeeId])).rows[0];
  var extras = allowancesFor(emp || {}, rules, daysIn, paidDays > 0 || pay.basic > 0 ? Math.max(paidDays, 1) : 0, run.cycle);
  pay.transport = extras.transport; pay.comm = extras.comm; pay.skill = extras.skill;
  pay.overtime = Number(slip.overtime_pay || 0);
  pay.salesShare = Number(slip.sales_share_pay || 0);
  var periodScale = periodScaleFor(run.period_start, run.period_end);
  var earned = paidDays > 0 || pay.basic > 0 ? 1 : 0;
  var computed = await computeSlipFields(pool, pay, periodScale, slip.paye_by_company, ssnitOnFor(slip.ssnit_salary, earned, run.period_start, run.period_end));
  var advance = await advances.forSlip(pool, employeeId, computed.netPay);

  // Days typed in that differ from what was counted: set by hand (until
  // the run is counted again from Attendance).
  var daysEdited = !!slip.days_edited || days !== Number(slip.days_worked);
  await pool.query(
    'UPDATE payslips SET days_worked = $1, gross_pay = $2, ssnit_employee = $3, ssnit_employer = $4, taxable_income = $5, paye_tax = $6, net_pay = $7, ' +
    'basic_pay = $8, allowance_pay = $9, amounts_edited = $10, advance_deduction = $12, days_edited = $13, ' +
    'bonus_days = $14, days_added = $15, late_days = $16, transport_pay = $17, comm_pay = $18, skill_pay = $19, attendance_bonus = $20 WHERE id = $11',
    [days, computed.grossPay, computed.ssnitEmployee, computed.ssnitEmployer, computed.taxableIncome, computed.payeTax, Math.round((computed.netPay - advance) * 100) / 100,
      computed.basicPay, computed.allowancePay, edited, slip.id, advance, daysEdited,
      adj.bonusDays, adj.daysAdded, adj.lateDays, computed.transportPay, computed.commPay, computed.skillPay, bonus]
  );
  var said = edited ? 'Changed basic/allowance' : adj.bonusDays || adj.daysAdded || adj.lateDays ? 'Adjusted days worked, bonus or late days' : 'Adjusted days worked';
  await audit(pool, ctx, 'payroll.editSlip', 'pay_run', payRunId, said + ' in ' + run.run_no + '.');
  return get(ctx, payRunId);
}

// payroll.eligible — who could be on a new run: every active employee (at
// one company, if given) with their pay cycle, and the run that already
// pays them for some of the days, if any (from periodStart to periodEnd).
// The New pay run dialog ticks those on the run's cycle and lets their
// cycle be changed there.
async function eligible(ctx, q) {
  if (!ctx.can('payroll.manage')) fail('forbidden', 'Your role does not allow this action (payroll.manage).');
  q = q || {};
  var from = q.periodStart ? V.date(q.periodStart, 'Period start') : null;
  var to = q.periodEnd ? V.date(q.periodEnd, 'Period end') : null;
  var params = [], where = ["e.status = 'active'"];
  if (q.companyId) { params.push(q.companyId); where.push('d.company_id::text = $' + params.length); }
  var rows = (await pool.query(
    'SELECT e.id, e.code, e.first_name, e.last_name, e.position_title, e.pay_cycle, e.basic_salary, e.daily_rate, ' +
    'd.name AS department_name, c.id AS company_id, c.name AS company_name, c.code AS company_code ' +
    'FROM employees e LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN companies c ON c.id = d.company_id ' +
    'WHERE ' + where.join(' AND ') + ' ORDER BY e.first_name, e.last_name', params)).rows;
  var paid = {};
  if (from && to && rows.length) {
    (await pool.query(
      'SELECT p.employee_id, pr.id, pr.run_no, pr.cycle, pr.period_start, pr.period_end, pr.status FROM payslips p JOIN pay_runs pr ON pr.id = p.pay_run_id ' +
      'WHERE pr.period_start <= $2 AND pr.period_end >= $1 AND p.employee_id = ANY($3::uuid[]) ORDER BY pr.period_start',
      [from, to, rows.map(function (r) { return r.id; })])).rows.forEach(function (r) {
      if (!paid[r.employee_id]) paid[r.employee_id] = { runId: r.id, runNo: r.run_no, cycle: r.cycle, periodStart: r.period_start, periodEnd: r.period_end, status: r.status };
    });
  }
  return rows.map(function (r) {
    return {
      id: r.id, code: r.code, name: (r.first_name + ' ' + r.last_name).trim(), positionTitle: r.position_title || '',
      departmentName: r.department_name || null, companyId: r.company_id || null, companyName: r.company_name || null, companyCode: r.company_code || null,
      payCycle: r.pay_cycle, paidBy: r.basic_salary != null ? 'salary' : 'day', dailyRate: Number(r.daily_rate || 0),
      onRun: paid[r.id] || null
    };
  });
}

// payroll.settings / setSettings — the payroll sheet's rules (sheetRules):
// the day the monthly pay period starts, the days in that earn transport,
// and the communication allowance for the monthly cycle.
async function settings(ctx) {
  if (!ctx.can('payroll.read')) fail('forbidden', 'Your role does not allow this action (payroll.read).');
  return sheetRules(await getPayrollSettings(pool));
}
async function setSettings(ctx, p) {
  if (!ctx.can('payroll.manage')) fail('forbidden', 'Your role does not allow this action (payroll.manage).');
  p = p || {};
  var next = {};
  if (p.periodStartDay !== undefined) {
    var d = Number(p.periodStartDay);
    if (!(Number.isInteger(d) && d >= 1 && d <= 28)) fail('invalid', 'The pay period starts on a day from the 1st to the 28th.');
    next.periodStartDay = d;
  }
  if (p.transportMinDays !== undefined) {
    var t = Number(p.transportMinDays);
    if (!(Number.isInteger(t) && t >= 0 && t <= 31)) fail('invalid', 'Days in for transport must be a whole number from 0 to 31.');
    next.transportMinDays = t;
  }
  if (p.commMinDaysBiweekly !== undefined) {
    var cm = Number(p.commMinDaysBiweekly);
    if (!(Number.isInteger(cm) && cm >= 0 && cm <= 14)) fail('invalid', 'Days in for communication must be a whole number from 0 to 14.');
    next.commMinDaysBiweekly = cm;
  }
  if (p.fullAttendanceBonus !== undefined) {
    var fb = Number(p.fullAttendanceBonus);
    if (!(fb >= 0 && fb <= 5)) fail('invalid', 'The bonus for coming every day is from 0 to 5 days.');
    next.fullAttendanceBonus = Math.round(fb * 100) / 100;
  }
  if (p.commAllowance !== undefined) {
    var c = p.commAllowance === '' || p.commAllowance === null ? 0 : Number(p.commAllowance);
    if (!(c >= 0)) fail('invalid', 'The communication allowance must be an amount of zero or more.');
    next.commAllowance = Math.round(c * 100) / 100;
  }
  if (!Object.keys(next).length) fail('invalid', 'Nothing to change.');
  await pool.query('UPDATE settings SET payroll = payroll || $1::jsonb WHERE id = 1', [JSON.stringify(next)]);
  await audit(pool, ctx, 'payroll.settings', 'settings', null, 'Changed the payroll rules: ' + Object.keys(next).map(function (k) { return k + ' ' + next[k]; }).join(', ') + '.');
  return settings(ctx);
}

// payroll.recount — a draft run worked out again from Attendance, approved
// paid leave, the company's holidays and each person's pay as they are
// now: for some people (who: an employee id or a list of them) or
// everyone on it. For a run made before
// the month was over, or before attendance was put right. Days or amounts
// typed in by hand are replaced; overtime is attached again, not twice.
async function recount(ctx, payRunId, who) {
  var ids = who == null || who === '' ? null : [].concat(who).map(String);
  if (ids && !ids.length) fail('invalid', 'Say whose payslips to count again.');
  if (!ctx.can('payroll.manage')) fail('forbidden', 'Your role does not allow this action (payroll.manage).');
  var run = (await pool.query('SELECT * FROM pay_runs WHERE id = $1', [payRunId])).rows[0];
  if (!run) fail('notfound', 'Pay run not found.');
  if (run.status !== 'draft') fail('invalid', 'Only a draft pay run can be counted again.');
  var periodStart = run.period_start, periodEnd = run.period_end;
  var result = await withTransaction(async function (client) {
    var locked = (await client.query('SELECT status FROM pay_runs WHERE id = $1 FOR UPDATE', [payRunId])).rows[0];
    if (!locked || locked.status !== 'draft') fail('invalid', 'Only a draft pay run can be counted again.');
    var slips = (await client.query(
      'SELECT employee_id, days_worked, net_pay, bonus_days, days_added, late_days FROM payslips WHERE pay_run_id = $1' + (ids ? ' AND employee_id::text = ANY($2::text[])' : '') + ' FOR UPDATE',
      ids ? [payRunId, ids] : [payRunId])).rows;
    if (ids && slips.length !== ids.length) fail('notfound', 'Payslip not found.');
    var changed = 0;
    for (var i = 0; i < slips.length; i++) {
      var emp = (await client.query(EMP_SQL + 'WHERE e.id = $1', [slips[i].employee_id])).rows[0];
      // Their overtime on this run goes back, to be attached again.
      await client.query("UPDATE overtime_requests SET pay_run_id = NULL, amount = NULL, updated_at = now() WHERE pay_run_id = $1 AND employee_id = $2 AND status = 'approved'", [payRunId, emp.id]);
      // The days typed in on top stay; the counted days are counted again.
      var f = await slipFigures(client, emp, payRunId, periodStart, periodEnd,
        { bonusDays: Number(slips[i].bonus_days), daysAdded: Number(slips[i].days_added), lateDays: Number(slips[i].late_days) }, run.cycle);
      await client.query(
        'UPDATE payslips SET days_worked = $3, daily_rate = $4, gross_pay = $5, ssnit_employee = $6, ssnit_employer = $7, taxable_income = $8, paye_tax = $9, net_pay = $10, paye_by_company = $11, ' +
        'pay_basis = $12, basic_pay = $13, allowance_pay = $14, monthly_basic = $15, monthly_allowance = $16, working_days = $17, month_working_days = $18, holidays_paid = $19, ssnit_salary = $20, ' +
        'advance_deduction = $21, overtime_hours = $22, overtime_pay = $23, unpaid_days = $24, bonus_days = $25, days_added = $26, late_days = $27, transport_pay = $28, comm_pay = $29, skill_pay = $30, attendance_bonus = $31, ' +
        'sales_share_pay = $32, sales_shares = $33, shift_pay = $34, shift_lines = $35, ' +
        'amounts_edited = false, days_edited = false, counted_at = clock_timestamp() ' +
        'WHERE pay_run_id = $1 AND employee_id = $2',
        [payRunId, emp.id].concat(slipValues(f)));
      if (f.days.daysWorked !== Number(slips[i].days_worked) || f.net !== Number(slips[i].net_pay)) changed++;
    }
    return { counted: slips.length, changed: changed };
  });
  await audit(pool, ctx, 'payroll.recount', 'pay_run', payRunId,
    'Counted ' + (ids ? ids.length + ' payslip(s)' : 'every payslip') + ' in ' + run.run_no + ' again from Attendance (' + result.changed + ' changed).');
  return Object.assign(await get(ctx, payRunId), { recounted: result });
}

// payroll.approveRun
async function approve(ctx, id) {
  if (!ctx.can('payroll.manage')) fail('forbidden', 'Your role does not allow this action (payroll.manage).');
  var res = await pool.query('SELECT * FROM pay_runs WHERE id = $1', [id]);
  var run = res.rows[0];
  if (!run) fail('notfound', 'Pay run not found.');
  if (run.status !== 'draft') fail('invalid', 'Only a draft pay run can be approved.');
  await pool.query("UPDATE pay_runs SET status = 'approved', approved_by = $1, approved_at = now() WHERE id = $2", [ctx.employee.id, id]);
  await audit(pool, ctx, 'payroll.approve', 'pay_run', id, 'Approved pay run ' + run.run_no + '.');
  return get(ctx, id);
}

// payroll.markPaid
async function markPaid(ctx, id) {
  if (!ctx.can('payroll.manage')) fail('forbidden', 'Your role does not allow this action (payroll.manage).');
  var res = await pool.query('SELECT * FROM pay_runs WHERE id = $1', [id]);
  var run = res.rows[0];
  if (!run) fail('notfound', 'Pay run not found.');
  if (run.status !== 'approved') fail('invalid', 'Only an approved pay run can be marked paid.');
  var repaid = await withTransaction(async function (client) {
    await client.query("UPDATE pay_runs SET status = 'paid' WHERE id = $1", [id]);
    // Its overtime is paid.
    await overtime.onRunPaid(client, id);
    // What the payslips took for salary advances is now repaid.
    return advances.onRunPaid(client, id);
  });
  await audit(pool, ctx, 'payroll.paid', 'pay_run', id, 'Marked pay run ' + run.run_no + ' as paid' + (repaid ? ' (' + repaid + ' salary advance instalment(s) repaid)' : '') + '.');
  return get(ctx, id);
}

// payroll.deleteRun — a draft made by mistake (wrong dates, wrong cycle)
// can be thrown away; approved and paid runs are the record and stay.
async function remove(ctx, id) {
  if (!ctx.can('payroll.manage')) fail('forbidden', 'Your role does not allow this action (payroll.manage).');
  var run = (await pool.query('SELECT * FROM pay_runs WHERE id = $1', [id])).rows[0];
  if (!run) fail('notfound', 'Pay run not found.');
  if (run.status !== 'draft') fail('invalid', 'Only a draft pay run can be deleted.');
  await withTransaction(async function (client) {
    // Its overtime waits for the next run.
    await overtime.releaseRun(client, id);
    await client.query('DELETE FROM payslips WHERE pay_run_id = $1', [id]);
    await client.query('DELETE FROM pay_runs WHERE id = $1', [id]);
    await audit(client, ctx, 'payroll.delete', 'pay_run', id, 'Deleted draft pay run ' + run.run_no + '.');
  });
  return true;
}

// Who pays PAYE, company by company. Turning it on or off changes the
// payslips of draft runs straight away; approved and paid runs keep what
// they were paid.
async function payePolicy(ctx) {
  if (!ctx.can('payroll.read')) fail('forbidden', 'Your role does not allow this action (payroll.read).');
  var r = await pool.query(
    "SELECT c.id, c.code, c.name, c.pays_staff_paye, (SELECT count(*)::int FROM employees e JOIN departments d ON d.id = e.department_id WHERE d.company_id = c.id AND e.status = 'active') AS staff " +
    'FROM companies c ORDER BY c.name');
  return r.rows.map(function (c) { return { id: c.id, code: c.code, name: c.name, paysStaffPaye: c.pays_staff_paye, staff: c.staff }; });
}

async function setPayePolicy(ctx, companyId, pays) {
  if (!ctx.can('payroll.manage')) fail('forbidden', 'Your role does not allow this action (payroll.manage).');
  if (typeof pays !== 'boolean') fail('invalid', 'Say whether the company pays its staff\'s PAYE.');
  var drafts = 0, name = null;
  await withTransaction(async function (client) {
    var c = (await client.query('UPDATE companies SET pays_staff_paye = $2 WHERE id = $1 RETURNING name', [companyId, pays])).rows[0];
    if (!c) fail('notfound', 'Company not found.');
    name = c.name;
    var upd = await client.query(
      'UPDATE payslips p SET paye_by_company = $2, net_pay = round(greatest(0, p.gross_pay - p.ssnit_employee - CASE WHEN $2 THEN 0 ELSE p.paye_tax END - p.advance_deduction), 2), ' +
      'advance_deduction = least(p.advance_deduction, greatest(0, round(p.gross_pay - p.ssnit_employee - CASE WHEN $2 THEN 0 ELSE p.paye_tax END, 2))) ' +
      "FROM pay_runs pr, employees e, departments d WHERE pr.id = p.pay_run_id AND pr.status = 'draft' AND e.id = p.employee_id AND d.id = e.department_id AND d.company_id = $1 AND p.paye_by_company <> $2",
      [companyId, pays]);
    drafts = upd.rowCount;
    await audit(client, ctx, 'payroll.payePolicy', 'company', companyId,
      (pays ? name + ' now pays its staff\'s PAYE' : name + '\'s staff now pay their own PAYE') + (drafts ? ' (' + drafts + ' draft payslip(s) updated).' : '.'));
  });
  return { companies: await payePolicy(ctx), draftPayslipsUpdated: drafts };
}

module.exports = {
  payePolicy: payePolicy, setPayePolicy: setPayePolicy,
  list: list, get: get, create: create, editSlip: editSlip, recount: recount, settings: settings, setSettings: setSettings, eligible: eligible, approve: approve, markPaid: markPaid, remove: remove, payslipHistory: payslipHistory,
  rowToPayslip: rowToPayslip };
