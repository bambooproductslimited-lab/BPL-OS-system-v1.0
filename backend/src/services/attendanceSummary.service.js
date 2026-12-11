var { pool } = require('../db/pool');
var { fail } = require('../utils/errors');
var { V } = require('../utils/validate');
var att = require('./attendance.service');

// The attendance report (GET /api/attendance/summary): for a date range,
// one line per person — the days they were expected, worked, late, missed,
// on leave, resting or on a public holiday; the hours they worked; when
// they usually arrive against their start; how late, how often, and their
// worst day; the shifts left open (clocked out by the system). Each person
// is put in a punctuality group, so the people who are late again and
// again stand apart from those who are late now and then:
//   always       late on half or more of the days they worked (3 at least)
//   often        late on a quarter or more of them (2 at least)
//   sometimes    late at least once
//   onTime       never late, over 3 days or more
//   notEnough    too few days worked to say
//   noShift      no start time set, so lateness cannot be judged fairly
// Lateness is judged as everywhere else: their own shift start plus the
// grace minutes of the day (attendance.service.js judgeLateness), worked
// out again for each day rather than read off the stored status.
// Also by group (department) and by weekday (which day of the week is late
// most), and the totals. Anyone with attendance.read.all, in their reach.

var GROUPS = ['always', 'often', 'sometimes', 'onTime', 'notEnough', 'noShift'];
var MAX_DAYS = 400;

function hm(t) { return t ? String(t).slice(0, 5) : null; }
function mins(t) { var p = String(t).split(':').map(Number); return p[0] * 60 + p[1]; }
function round1(n) { return Math.round(n * 10) / 10; }
function pct(a, b) { return b ? Math.round((a / b) * 1000) / 10 : null; }
function hhmm(m) { m = ((Math.round(m) % 1440) + 1440) % 1440; return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); }
// Hours between a clock-in and a clock-out (past midnight when out < in).
function hoursOf(inT, outT) {
  if (!inT || !outT) return 0;
  var a = mins(inT), b = mins(outT);
  return ((b >= a ? b : b + 1440) - a) / 60;
}

function groupOf(r) {
  if (!r.hasShift) return 'noShift';
  if (r.worked < 3) return r.late ? (r.late >= 2 ? 'often' : 'sometimes') : 'notEnough';
  var share = r.late / r.worked;
  if (r.late >= 3 && share >= 0.5) return 'always';
  if (r.late >= 2 && share >= 0.25) return 'often';
  if (r.late > 0) return 'sometimes';
  return 'onTime';
}

async function summary(ctx, from, to, filters) {
  if (!ctx.can('attendance.read.all')) fail('forbidden', 'Your role does not allow this action (attendance.read.all).');
  var start = V.date(from, 'From date');
  var end = V.date(to, 'To date');
  if (end < start) fail('invalid', 'The end date comes before the start date.');
  var span = Math.round((new Date(end + 'T00:00:00Z') - new Date(start + 'T00:00:00Z')) / 86400000) + 1;
  if (span > MAX_DAYS) fail('invalid', 'Pick at most ' + MAX_DAYS + ' days for the report.');

  // Every day of every person: worked, or why not (leave, rest day, holiday, absent).
  var days = await att.report(ctx, start, end, filters || {});
  var empty = { from: start, to: end, days: span, people: [], groups: {}, departments: [], weekdays: [], totals: null };
  if (!days.rows.length) return empty;
  var ids = Array.from(new Set(days.rows.map(function (r) { return r.employeeId; })));

  // Each clock-in with the start it is judged against.
  var recs = (await pool.query(
    'SELECT a.employee_id, a.date::text AS date, a.shift_no, a.clock_in, ' +
    '       CASE WHEN a.shift_no = 2 AND e.second_shift_start IS NOT NULL THEN e.second_shift_start ELSE COALESCE(s.start_time, e.shift_start) END AS shift_start, s.name AS shift_name ' +
    'FROM attendance a JOIN employees e ON e.id = a.employee_id LEFT JOIN shifts s ON s.id = e.shift_id ' +
    'WHERE a.employee_id = ANY($1::uuid[]) AND a.date BETWEEN $2 AND $3 AND a.clock_in IS NOT NULL', [ids, start, end])).rows;
  var settings = (await pool.query('SELECT late_after FROM settings WHERE id = 1')).rows[0];
  var fallback = settings ? hm(settings.late_after) : '07:10';
  var schedule = await att.graceSchedule();
  var judged = {};
  recs.forEach(function (r) {
    var startAt = hm(r.shift_start);
    var rule = startAt ? { cutoff: addMinutes(startAt, att.graceOn(schedule, r.date)), shiftStart: startAt } : { cutoff: fallback, shiftStart: null };
    var j = att.judgeLateness(rule, hm(r.clock_in));
    judged[r.employee_id + '|' + r.date + '|' + Number(r.shift_no || 1)] = {
      late: j.status === 'late', minutes: j.minutesLate, hasShift: !!startAt, shiftName: r.shift_name || null,
      // Arrival against the start itself (early is negative), for "usually arrives".
      offset: startAt ? signedOffset(startAt, hm(r.clock_in)) : null
    };
  });

  var byPerson = {};
  var weekdays = [0, 1, 2, 3, 4, 5, 6].map(function (d) { return { weekday: d, worked: 0, late: 0, minutesLate: 0 }; });
  days.rows.forEach(function (d) {
    var p = byPerson[d.employeeId];
    if (!p) {
      p = byPerson[d.employeeId] = {
        employeeId: d.employeeId, code: d.code, name: d.name, positionTitle: d.positionTitle, department: d.department, company: d.company,
        expected: 0, worked: 0, late: 0, absent: 0, leave: 0, off: 0, holiday: 0, hours: 0, openShifts: 0,
        minutesLate: 0, worstMinutes: 0, worstDate: null, offsets: [], hasShift: false, shiftName: null, lateDates: [], absentDates: []
      };
    }
    var st = d.status;
    if (st === 'present' || st === 'late') {
      p.worked += 1; p.expected += 1;
      p.hours += hoursOf(d.clockIn, d.clockOut);
      if (d.autoClockedOut || (d.clockIn && !d.clockOut && d.date < todayISO())) p.openShifts += 1;
      var j = judged[d.employeeId + '|' + d.date + '|' + (d.shiftNo || 1)];
      var wd = new Date(d.date + 'T00:00:00Z').getUTCDay();
      weekdays[wd].worked += 1;
      if (j) {
        if (j.hasShift) { p.hasShift = true; if (j.shiftName) p.shiftName = j.shiftName; }
        if (j.offset != null) p.offsets.push(j.offset);
        if (j.late) {
          p.late += 1; p.minutesLate += j.minutes; p.lateDates.push(d.date);
          weekdays[wd].late += 1; weekdays[wd].minutesLate += j.minutes;
          if (j.minutes > p.worstMinutes) { p.worstMinutes = j.minutes; p.worstDate = d.date; }
        }
      }
    } else if (st === 'absent') { p.absent += 1; p.expected += 1; p.absentDates.push(d.date); }
    else if (st === 'leave') p.leave += 1;
    else if (st === 'off') p.off += 1;
    else if (st === 'holiday') p.holiday += 1;
  });

  var people = Object.keys(byPerson).map(function (k) {
    var p = byPerson[k];
    p.hours = round1(p.hours);
    p.attendancePercent = pct(p.worked, p.expected);
    p.onTimePercent = p.worked ? pct(p.worked - p.late, p.worked) : null;
    p.latePercent = pct(p.late, p.worked);
    p.averageMinutesLate = p.late ? Math.round(p.minutesLate / p.late) : 0;
    p.averageHours = p.worked ? round1(p.hours / p.worked) : 0;
    // Usually arrives: the middle of their arrivals against their start.
    var o = p.offsets.slice().sort(function (a, b) { return a - b; });
    p.usualArrival = o.length ? Math.round(o[Math.floor(o.length / 2)]) : null;
    delete p.offsets;
    p.lateDates = p.lateDates.slice(-31);
    p.absentDates = p.absentDates.slice(-31);
    p.group = groupOf(p);
    return p;
  });
  // The worst first: most late days, then most minutes.
  people.sort(function (a, b) { return GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group) || b.late - a.late || b.minutesLate - a.minutesLate || a.name.localeCompare(b.name); });

  var groups = {};
  GROUPS.forEach(function (g) { groups[g] = people.filter(function (p) { return p.group === g; }).length; });

  var deps = {};
  people.forEach(function (p) {
    var k = (p.company || '—') + ' · ' + (p.department || '—');
    var d = deps[k] = deps[k] || { company: p.company, department: p.department, people: 0, expected: 0, worked: 0, late: 0, absent: 0, hours: 0, alwaysLate: 0 };
    d.people += 1; d.expected += p.expected; d.worked += p.worked; d.late += p.late; d.absent += p.absent; d.hours += p.hours;
    if (p.group === 'always') d.alwaysLate += 1;
  });
  var departments = Object.keys(deps).map(function (k) {
    var d = deps[k];
    d.hours = round1(d.hours);
    d.attendancePercent = pct(d.worked, d.expected);
    d.onTimePercent = pct(d.worked - d.late, d.worked);
    return d;
  }).sort(function (a, b) { return (a.onTimePercent == null ? 101 : a.onTimePercent) - (b.onTimePercent == null ? 101 : b.onTimePercent) || a.department.localeCompare(b.department); });

  weekdays.forEach(function (w) { w.latePercent = pct(w.late, w.worked); w.averageMinutesLate = w.late ? Math.round(w.minutesLate / w.late) : 0; });

  var t = people.reduce(function (s, p) {
    s.expected += p.expected; s.worked += p.worked; s.late += p.late; s.absent += p.absent; s.leave += p.leave; s.hours += p.hours; s.minutesLate += p.minutesLate; s.openShifts += p.openShifts;
    return s;
  }, { expected: 0, worked: 0, late: 0, absent: 0, leave: 0, hours: 0, minutesLate: 0, openShifts: 0 });
  t.people = people.length;
  t.hours = round1(t.hours);
  t.attendancePercent = pct(t.worked, t.expected);
  t.onTimePercent = pct(t.worked - t.late, t.worked);
  t.averageMinutesLate = t.late ? Math.round(t.minutesLate / t.late) : 0;

  return { from: start, to: end, days: span, fallbackCutoff: fallback, people: people, groups: groups, departments: departments, weekdays: weekdays, totals: t };
}

function addMinutes(t, m) { return hhmm(mins(t) + m); }
// Minutes after the start (negative: before), the short way round midnight.
function signedOffset(startAt, inAt) {
  var d = mins(inAt) - mins(startAt);
  if (d > 720) d -= 1440;
  if (d < -720) d += 1440;
  return d;
}
function todayISO() { return new Date().toISOString().slice(0, 10); }

module.exports = { summary: summary, groupOf: groupOf, GROUPS: GROUPS };
