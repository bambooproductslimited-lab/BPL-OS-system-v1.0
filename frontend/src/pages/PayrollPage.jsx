import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import SearchInput, { matchesQuery } from '../components/SearchInput';
import RowMenu from '../components/RowMenu';
import { Glossary, Icon, Insights, Section, Status, avatarColor, fmtDate, initials, jump } from '../components/DashKit';
import { FxFacts, FxHero, FxMoneyChart, FxRing } from './finance/FinFun';
import { money } from '../lib/currency';
import { downloadCsv, rowsToCsv } from '../lib/csvExport';
import { activeIntlLocale, tr, msg } from '../lib/i18n.jsx';
import { codeLabel } from '../lib/codeLabels.js';
import './EmployeesPage.css';
import './ToolRoomPage.css';
import './RestaurantsPage.css';
import './PokiRentals.css';
import './CustomersPage.css';
import './EstimatesPage.css';
import './PayrollPage.css';
import './InvoicesPage.css'; // styles it uses (the page is loaded on its own)

// Payroll — paying staff. Employees earn a daily rate on one of three
// cycles (monthly, biweekly, or daily for staff paid per day worked). A
// pay run makes one payslip per active employee on the cycle, with days
// worked taken from Attendance and SSNIT/PAYE worked out
// (payroll.service.js; see computePaye() in utils/payroll.js for the
// caveat on the tax figures). Days stay editable while the run is a draft,
// then lock once approved.
//
// Same "explains itself" layout as the dashboards (components/DashKit.jsx):
// what the last run cost and what it owes GRA and SSNIT, runs waiting to be
// approved or paid, the cost over six months; what stands out (a month not
// run yet, a run past its pay date, payslips with no days worked, staff
// with no daily rate); take-home pay against tax and SSNIT by month; the
// runs as cards or a list, each opening a window with its payslips; and
// one person's pay history. Runs on the same cycle can't overlap
// (payroll.service.js create), so nobody is paid twice for the same days.

const STEPS = [{ key: 'draft', label: msg('Draft') }, { key: 'approved', label: msg('Approved') }, { key: 'paid', label: msg('Paid') }];
const CYCLES = [['monthly', msg('Monthly')], ['biweekly', msg('Every two weeks')], ['daily', msg('Daily')]];

function readPref(key, fallback) { try { return localStorage.getItem(key) || fallback; } catch { return fallback; } }
function writePref(key, value) { try { localStorage.setItem(key, value); } catch { /* remembered for this visit only */ } }
function iso(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
function todayIso() { return iso(new Date()); }
// Days a payslip does not pay, short: "Fri 30 Oct, Sat 31 Oct", the first
// six and how many more.
function dayList(days) {
  const fmt = (d) => new Date(d + 'T00:00:00Z').toLocaleDateString(activeIntlLocale(), { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  const shown = days.slice(0, 6).map(fmt).join(', ');
  return days.length > 6 ? shown + ' ' + tr('+{n} more', { n: days.length - 6 }) : shown;
}

// The last monthly pay period that is over: last calendar month, or, when
// the period starts on the 27th, the 27th of one month to the 26th of the
// next (paid at the end of that month).
function lastMonth(startDay) {
  const t = new Date();
  const d = startDay > 1 ? startDay : 1;
  if (d === 1) {
    const start = new Date(t.getFullYear(), t.getMonth() - 1, 1);
    const end = new Date(t.getFullYear(), t.getMonth(), 0);
    return { start: iso(start), end: iso(end), pay: iso(new Date(t.getFullYear(), t.getMonth(), 5)) };
  }
  let end = new Date(t.getFullYear(), t.getMonth(), d - 1);
  if (end >= new Date(t.getFullYear(), t.getMonth(), t.getDate())) end = new Date(t.getFullYear(), t.getMonth() - 1, d - 1);
  const start = new Date(end.getFullYear(), end.getMonth() - 1, d);
  return { start: iso(start), end: iso(end), pay: iso(new Date(end.getFullYear(), end.getMonth() + 1, 0)) };
}
// A run's group, as the payroll sheet names it: the company's code and the
// cycle's letter ("BPL - M").
function reportGroup(s, cycle) { return (s.companyCode || s.companyName || '—') + ' - ' + ({ monthly: 'M', biweekly: 'B', daily: 'D' }[cycle] || cycle); }
// A run's payslips in the sheet's order: by group, then by staff ID.
function sheetRows(run) {
  return run.payslips.slice().sort((a, b) => reportGroup(a, run.cycle).localeCompare(reportGroup(b, run.cycle)) || String(a.employeeCode).localeCompare(String(b.employeeCode), undefined, { numeric: true }));
}
function num(n) { return Number(n || 0).toLocaleString(activeIntlLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
function days(n) { return Number(n || 0).toLocaleString(activeIntlLocale(), { maximumFractionDigits: 2 }); }
function monthName(isoDate) { return new Date(String(isoDate).slice(0, 10) + 'T00:00').toLocaleDateString(activeIntlLocale(), { month: 'long', year: 'numeric' }); }
function periodText(r) {
  const a = new Date(String(r.periodStart).slice(0, 10) + 'T00:00'), b = new Date(String(r.periodEnd).slice(0, 10) + 'T00:00');
  const wholeMonth = a.getDate() === 1 && new Date(b.getFullYear(), b.getMonth() + 1, 0).getDate() === b.getDate() && a.getMonth() === b.getMonth();
  return wholeMonth ? monthName(r.periodStart) : fmtDate(r.periodStart) + ' – ' + fmtDate(r.periodEnd);
}
function cycleLabel(c) { return tr((CYCLES.find(([k]) => k === c) || CYCLES[0])[1]); }
function statusTone(s) { return s === 'paid' ? 'good' : s === 'approved' ? 'info' : 'warn'; }
function toAuthorities(t) { return (t.ssnitEmployee || 0) + (t.ssnitEmployer || 0) + (t.paye || 0); }

function Mark({ name, size = 36 }) {
  return <span className="pk-avatar cu-mark" style={{ width: size, height: size, background: avatarColor(name), fontSize: Math.round(size * 0.36) }} aria-hidden="true">{initials(name)}</span>;
}

const EMPTY_FORM = { cycle: 'monthly', periodStart: '', periodEnd: '', payDate: todayIso(), companyId: '' };

// Who is on a new run: each active person with a tick (on this run) and
// their pay cycle, which can be changed here. Only those on the run's cycle
// can be ticked; someone already paid for these days by another run is
// shown with it and left off.
function RunPeople({ people, cycle, pick, setPick, tab, setTab, search, setSearch, setCycle, busy }) {
  const count = (c) => people.filter((p) => p.payCycle === c).length;
  const tabs = [['cycle', tr('On this run\'s cycle'), count(cycle)], ...CYCLES.filter(([k]) => k !== cycle).map(([k, l]) => [k, tr(l), count(k)]), ['all', tr('Everyone'), people.length]];
  const can = (p) => p.payCycle === cycle && !p.onRun;
  // Those who can be on the run first; those already paid for these days last.
  const shown = people.filter((p) => (tab === 'all' ? true : tab === 'cycle' ? p.payCycle === cycle : p.payCycle === tab) && matchesQuery(search, p.name, p.code, p.departmentName, p.companyName, p.positionTitle))
    .sort((a, b) => (can(b) - can(a)) || (!!a.onRun - !!b.onRun) || a.name.localeCompare(b.name));

  const ticked = Object.keys(pick).length;
  const all = (on) => setPick((cur) => { const next = { ...cur }; shown.forEach((p) => { if (on && can(p)) next[p.id] = true; if (!on) delete next[p.id]; }); return next; });
  return (
    <div className="prl-people">
      <div className="prl-people-head">
        <strong>{tr('Who is on this run')}</strong>
        <span className="dk-muted tl-small">{ticked === 1 ? tr('1 person ticked') : tr('{n} people ticked', { n: ticked })}</span>
        <div className="prl-people-search"><SearchInput value={search} onChange={setSearch} placeholder={tr('Search people…')} /></div>
      </div>
      <div className="ppl-view prl-people-tabs" role="tablist" aria-label={tr('Pay cycle')}>
        {tabs.map(([k, l, n]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'is-on' : ''} onClick={() => setTab(k)}>{l}<span className="prl-tab-n">{n}</span></button>)}
      </div>
      {shown.some(can) && (
        <div className="prl-people-tools">
          <button type="button" className="prl-link" onClick={() => all(true)}>{tr('Tick all shown')}</button>
          <button type="button" className="prl-link" onClick={() => all(false)}>{tr('Untick all shown')}</button>
        </div>
      )}
      <ul className="prl-people-list">
        {shown.map((p) => (
          <li key={p.id} className={pick[p.id] ? 'is-on' : ''}>
            <label className="prl-person">
              <input type="checkbox" checked={!!pick[p.id]} disabled={!can(p)} onChange={(e) => setPick((cur) => { const next = { ...cur }; if (e.target.checked) next[p.id] = true; else delete next[p.id]; return next; })} />
              <span className="prl-person-main">
                <b>{p.name}</b>
                <small className="dk-muted">{[p.code, p.departmentName, p.companyName].filter(Boolean).join(' · ')}</small>
                {p.onRun
                  ? <small className="pk-owe">{tr('Already paid for these days on {run}', { run: p.onRun.runNo })}</small>
                  : p.payCycle !== cycle && <small className="dk-muted">{tr('Set their cycle to {cycle} to add them.', { cycle: cycleLabel(cycle) })}</small>}
              </span>
            </label>
            <select className="input prl-person-cycle" value={p.payCycle} disabled={busy === p.id} onChange={(e) => setCycle(p, e.target.value)} aria-label={tr('Pay cycle of {name}', { name: p.name })}>
              {CYCLES.map(([k, l]) => <option key={k} value={k}>{tr(l)}</option>)}
            </select>
          </li>
        ))}
        {!shown.length && <li className="prl-people-none dk-muted">{tr('Nobody here.')}</li>}
      </ul>
    </div>
  );
}

// One run laid out as the payroll sheet: a row a person under their report
// group, a total for each group and for the run.
function RunSheet({ run, slips }) {
  const rows = sheetRows({ ...run, payslips: slips });
  const any = (f) => rows.some(f);
  const cols = [
    { key: 'in', label: tr('Days In'), cell: (s) => days(s.daysWorked - (s.holidaysPaid || 0)) },
    ...(any((s) => s.holidaysPaid) ? [{ key: 'hol', label: tr('Holidays'), cell: (s) => (s.holidaysPaid ? days(s.holidaysPaid) : '') }] : []),
    { key: 'bonus', label: tr('Bonus Days'), cell: (s) => (s.bonusDays + s.daysAdded + (s.attendanceBonus || 0) ? days(s.bonusDays + s.daysAdded + (s.attendanceBonus || 0)) : '') },
    ...(any((s) => s.lateDays) ? [{ key: 'late', label: tr('Late'), cell: (s) => (s.lateDays ? '−' + days(s.lateDays) : '') }] : []),
    { key: 'base', label: tr('Base Pay'), sum: (s) => s.basicPay + s.allowancePay },
    { key: 'tr', label: tr('Transport'), sum: (s) => s.transportPay },
    { key: 'comm', label: tr('Comm.'), sum: (s) => s.commPay },
    ...(any((s) => s.overtimePay > 0) ? [{ key: 'ot', label: tr('Overtime'), sum: (s) => s.overtimePay || 0 }] : []),
    ...(any((s) => s.salesSharePay > 0) ? [{ key: 'share', label: tr('Sales share'), sum: (s) => s.salesSharePay || 0 }] : []),
    { key: 'iou', label: tr('IOU'), sum: (s) => s.advanceDeduction || 0 },
    { key: 'skill', label: tr('Skill'), sum: (s) => s.skillPay },
    { key: 'ssnit', label: 'SSNIT', sum: (s) => s.ssnitEmployee },
    ...(any((s) => !s.payeByCompany && s.payeTax > 0) ? [{ key: 'paye', label: 'PAYE', sum: (s) => (s.payeByCompany ? 0 : s.payeTax) }] : []),
    { key: 'net', label: tr('Net Pay'), sum: (s) => s.netPay }
  ];
  const groups = [];
  rows.forEach((s) => {
    const g = reportGroup(s, run.cycle);
    if (!groups.length || groups[groups.length - 1].name !== g) groups.push({ name: g, rows: [] });
    groups[groups.length - 1].rows.push(s);
  });
  const total = (list) => cols.map((c) => (c.sum ? num(list.reduce((n, s) => n + Number(c.sum(s) || 0), 0)) : ''));
  return (
    <div className="tl-table-wrap prl-sheet">
      <table className="tl-table prl-sheet-table">
        <thead><tr><th>{tr('Report Group')}</th><th>{tr('ID')}</th><th>{tr('Name')}</th>{cols.map((c) => <th key={c.key} className="is-num">{c.label}</th>)}</tr></thead>
        <tbody>
          {groups.map((g) => [
            ...g.rows.map((s, i) => (
              <tr key={s.employeeId}>
                <td>{i === 0 ? g.name : ''}</td><td>{s.employeeCode}</td><td>{s.employeeName}</td>
                {cols.map((c) => <td key={c.key} className="is-num">{c.cell ? c.cell(s) : num(c.sum(s))}</td>)}
              </tr>
            )),
            <tr key={g.name + '-total'} className="prl-sheet-total"><td colSpan={3}>{tr('{group} Total', { group: g.name })}</td>{total(g.rows).map((v, k) => <td key={k} className="is-num">{v}</td>)}</tr>
          ])}
        </tbody>
        {groups.length > 0 && <tfoot><tr className="prl-sheet-grand"><td colSpan={3}>{tr('Grand Total')}</td>{total(rows).map((v, k) => <td key={k} className="is-num">{v}</td>)}</tr></tfoot>}
      </table>
    </div>
  );
}

export default function PayrollPage() {
  const { can } = useAuth();
  const canManage = can('payroll.manage');

  const [runs, setRuns] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [toast, setToast] = useState(null);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [dialogError, setDialogError] = useState(null);
  // Who is on a new run: everyone who could be (payroll.eligible), the ones
  // ticked, and the list's tab and search.
  const [people, setPeople] = useState(null);
  const [pick, setPick] = useState({});
  const [peopleTab, setPeopleTab] = useState('cycle');
  const [peopleSearch, setPeopleSearch] = useState('');
  const [cycleBusy, setCycleBusy] = useState(null);
  const [saving, setSaving] = useState(false);

  const [activeRun, setActiveRun] = useState(null);
  const [runError, setRunError] = useState(null);
  const [runBusy, setRunBusy] = useState(false);
  const [editingSlip, setEditingSlip] = useState(null);
  const [editDays, setEditDays] = useState('');
  const [editPay, setEditPay] = useState(null); // { basic, allowance, basic0, allowance0 } for a salaried payslip
  const [slipSearch, setSlipSearch] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmRecount, setConfirmRecount] = useState(false);
  const [editAdj, setEditAdj] = useState({ bonus: '', added: '', late: '' });
  const [runView, setRunView] = useState('slips');
  const [rules, setRules] = useState(null);
  const [rulesForm, setRulesForm] = useState(null);
  const [rulesBusy, setRulesBusy] = useState(false);

  const [search, setSearch] = useState('');
  const [chip, setChip] = useState('all');
  const [view, setView] = useState(() => readPref('bos.payrollView', 'cards'));
  const [employees, setEmployees] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [companyFilter, setCompanyFilter] = useState('');
  const [employeeFilter, setEmployeeFilter] = useState('');
  const [history, setHistory] = useState(null);
  const [payePolicy, setPayePolicy] = useState([]);
  const [policyBusy, setPolicyBusy] = useState(null);
  const [historyError, setHistoryError] = useState(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const params = new URLSearchParams();
      if (companyFilter) params.set('companyId', companyFilter);
      setRuns(await api.get('/payroll/runs?' + params.toString()));
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [companyFilter]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    api.get('/employees').then(setEmployees).catch(() => setEmployees([]));
    api.get('/departments').then(setDepartments).catch(() => setDepartments([]));
    api.get('/payroll/paye-policy').then(setPayePolicy).catch(() => setPayePolicy([]));
    api.get('/payroll/settings').then((r) => { setRules(r); setRulesForm(r); }).catch(() => {});
  }, []);
  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  // Departments carry companyId/companyName (departments.service.js list),
  // so the company list comes from that one fetch, as on Employees.
  const companies = useMemo(() => {
    const seen = new Map();
    departments.forEach((d) => { if (!seen.has(d.companyId)) seen.set(d.companyId, { id: d.companyId, name: d.companyName }); });
    return Array.from(seen.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [departments]);
  const deptCompany = useMemo(() => new Map(departments.map((d) => [d.id, d.companyId])), [departments]);
  const staff = useMemo(() => employees.filter((e) => e.status === 'active' && (!companyFilter || deptCompany.get(e.departmentId) === companyFilter)), [employees, companyFilter, deptCompany]);

  useEffect(() => {
    if (!employeeFilter) { setHistory(null); return undefined; }
    let cancelled = false;
    setHistoryError(null);
    api.get('/payroll/payslips?employeeId=' + employeeFilter)
      .then((res) => { if (!cancelled) setHistory(res); })
      .catch((err) => { if (!cancelled) setHistoryError(err.message); });
    return () => { cancelled = true; };
  }, [employeeFilter]);

  function openNew(cycle) {
    setDialogError(null);
    const lm = lastMonth(rules && rules.periodStartDay);
    setForm({ ...EMPTY_FORM, cycle: cycle || 'monthly', periodStart: lm.start, periodEnd: lm.end, payDate: lm.pay < todayIso() ? todayIso() : lm.pay, companyId: companyFilter });
    setDialogOpen(true);
  }
  // The people who could be on the run, as the cycle, company and days are
  // chosen; those on its cycle and not already paid for the days ticked.
  useEffect(() => {
    if (!dialogOpen) { setPeople(null); return undefined; }
    let live = true;
    const qs = new URLSearchParams();
    if (form.companyId) qs.set('companyId', form.companyId);
    if (form.periodStart && form.periodEnd && form.periodEnd >= form.periodStart) { qs.set('periodStart', form.periodStart); qs.set('periodEnd', form.periodEnd); }
    api.get('/payroll/eligible?' + qs.toString()).then((list) => {
      if (!live) return;
      setPeople(list);
      const next = {};
      list.forEach((p) => { if (p.payCycle === form.cycle && !p.onRun) next[p.id] = true; });
      setPick(next);
    }).catch((err) => { if (live) { setPeople(null); setDialogError(err.message); } });
    return () => { live = false; };
  }, [dialogOpen, form.companyId, form.periodStart, form.periodEnd, form.cycle]);
  // A person's pay cycle, changed here and on their record.
  async function setCycle(p, payCycle) {
    setCycleBusy(p.id);
    setDialogError(null);
    try {
      await api.patch('/employees/' + p.id, { payCycle });
      setPeople((list) => list.map((x) => (x.id === p.id ? { ...x, payCycle } : x)));
      setEmployees((list) => list.map((x) => (x.id === p.id ? { ...x, payCycle } : x)));
      setPick((cur) => { const next = { ...cur }; if (payCycle === form.cycle && !p.onRun) next[p.id] = true; else delete next[p.id]; return next; });
    } catch (err) {
      setDialogError(err.message);
    } finally {
      setCycleBusy(null);
    }
  }
  async function handleSubmit(e) {
    e.preventDefault();
    setSaving(true);
    setDialogError(null);
    try {
      const body = people ? { ...form, employeeIds: Object.keys(pick) } : form;
      const created = await api.post('/payroll/runs', body);
      setToast(tr('{runNo} created with {n} payslip(s).', { runNo: created.runNo, n: created.payslips.length }));
      setDialogOpen(false);
      await load();
      setActiveRun(created);
    } catch (err) {
      setDialogError(err.message);
    } finally {
      setSaving(false);
    }
  }
  async function openRun(id) {
    setRunError(null);
    setEditingSlip(null);
    setSlipSearch('');
    setConfirmDelete(false);
    setConfirmRecount(false);
    try {
      setActiveRun(await api.get('/payroll/runs/' + id));
    } catch (err) {
      setError(err.message);
    }
  }
  async function runAction(fn, done) {
    setRunBusy(true);
    setRunError(null);
    try {
      const updated = await fn();
      if (done) setToast(done(updated));
      await load();
      return updated;
    } catch (err) {
      setRunError(err.message);
      return null;
    } finally {
      setRunBusy(false);
    }
  }
  function startEdit(s) {
    setEditingSlip(s.employeeId);
    setEditDays(String(s.daysWorked));
    setEditAdj({ bonus: s.bonusDays ? String(s.bonusDays) : '', added: s.daysAdded ? String(s.daysAdded) : '', late: s.lateDays ? String(s.lateDays) : '' });
    setEditPay(s.payBasis === 'salary' ? { basic: String(s.basicPay), allowance: String(s.allowancePay), basic0: String(s.basicPay), allowance0: String(s.allowancePay) } : null);
  }
  async function saveSlipEdit(employeeId) {
    // Typed amounts win; otherwise the days work the amounts out again.
    const typed = editPay && (editPay.basic !== editPay.basic0 || editPay.allowance !== editPay.allowance0);
    const adj = { bonusDays: editAdj.bonus || 0, daysAdded: editAdj.added || 0, lateDays: editAdj.late || 0 };
    const body = typed ? { daysWorked: editDays, basicPay: editPay.basic, allowancePay: editPay.allowance, ...adj } : { daysWorked: editDays, ...adj };
    const updated = await runAction(() => api.put('/payroll/runs/' + activeRun.id + '/payslips/' + employeeId, body));
    if (updated) { setActiveRun(updated); setEditingSlip(null); }
  }
  // Count a draft again from Attendance: everyone, or the people named.
  async function recountRun(employeeIds) {
    const updated = await runAction(
      () => api.post('/payroll/runs/' + activeRun.id + '/recount', employeeIds ? { employeeIds } : {}),
      (u) => (u.recounted.changed === 0 ? tr('Counted again from Attendance: nothing changed.')
        : u.recounted.changed === 1 ? tr('Counted again from Attendance: 1 payslip changed.')
          : tr('Counted again from Attendance: {n} payslips changed.', { n: u.recounted.changed })));
    if (updated) { setActiveRun(updated); setConfirmRecount(false); setEditingSlip(null); }
  }
  async function approveRun() {
    const updated = await runAction(() => api.post('/payroll/runs/' + activeRun.id + '/approve'), (u) => tr('{runNo} approved.', { runNo: u.runNo }));
    if (updated) setActiveRun(updated);
  }
  async function markPaid() {
    const updated = await runAction(() => api.post('/payroll/runs/' + activeRun.id + '/paid'), (u) => tr('{runNo} marked paid.', { runNo: u.runNo }));
    if (updated) setActiveRun(updated);
  }
  async function deleteRun() {
    const no = activeRun.runNo;
    const ok = await runAction(() => api.del('/payroll/runs/' + activeRun.id), () => tr('{runNo} deleted.', { runNo: no }));
    if (ok) setActiveRun(null);
  }
  // Who pays PAYE for one company: its staff (taken from pay) or the company.
  async function setCompanyPays(c, pays) {
    setPolicyBusy(c.id);
    setError(null);
    try {
      const r = await api.put('/payroll/paye-policy/' + c.id, { paysStaffPaye: pays });
      setPayePolicy(r.companies);
      const what = pays ? tr('{name} now pays its staff\'s PAYE.', { name: c.name }) : tr('{name}\'s staff now pay their own PAYE.', { name: c.name });
      setToast(r.draftPayslipsUpdated ? what + ' ' + tr('{n} draft payslips updated.', { n: r.draftPayslipsUpdated }) : what);
      await load();
      if (activeRun && activeRun.status === 'draft') setActiveRun(await api.get('/payroll/runs/' + activeRun.id));
    } catch (err) {
      setError(err.message);
    } finally {
      setPolicyBusy(null);
    }
  }
  async function saveRules() {
    setRulesBusy(true);
    setError(null);
    try {
      const r = await api.put('/payroll/settings', {
        periodStartDay: Number(rulesForm.periodStartDay), transportMinDays: Number(rulesForm.transportMinDays), commAllowance: rulesForm.commAllowance === '' ? 0 : Number(rulesForm.commAllowance),
        commMinDaysBiweekly: Number(rulesForm.commMinDaysBiweekly || 0), fullAttendanceBonus: Number(rulesForm.fullAttendanceBonus || 0)
      });
      setRules(r); setRulesForm(r);
      setToast(tr('Pay rules saved.'));
    } catch (err) {
      setError(err.message);
    } finally {
      setRulesBusy(false);
    }
  }
  // As the payroll sheet lays it out, then the rest of each payslip.
  function exportRun(run) {
    const rows = [[tr('Report group'), tr('ID'), tr('Employee'), tr('Days in'), tr('Bonus days'), tr('Days added'), tr('Late days'), tr('Public holidays'), tr('Days paid'), tr('Daily rate'), tr('Base pay'), tr('Transport allowance'), tr('Comm. allowance'), tr('Skill'), tr('Overtime'), tr('Sales share'), tr('IOU'), 'SSNIT', 'PAYE', tr('PAYE paid by'), tr('Net pay'), tr('SSNIT (employer)'), tr('Salary for SSNIT'), tr('SSNIT number'), tr('TIN'), tr('Company'), tr('Department')]]
      .concat(sheetRows(run).map((s) => [reportGroup(s, run.cycle), s.employeeCode, s.employeeName, s.daysWorked - (s.holidaysPaid || 0), s.bonusDays + (s.attendanceBonus || 0), s.daysAdded, s.lateDays, s.holidaysPaid || 0, s.paidDays, s.payBasis === 'salary' ? '' : s.dailyRate,
        Math.round((s.basicPay + s.allowancePay) * 100) / 100, s.transportPay, s.commPay, s.skillPay, s.overtimePay || 0, s.salesSharePay || 0, s.advanceDeduction || 0, s.ssnitEmployee, s.payeTax, s.payeByCompany ? tr('Company') : tr('Employee'), s.netPay, s.ssnitEmployer,
        s.ssnitSalary == null ? '' : s.ssnitSalary, s.ssnitNumber || '', s.tin || '', s.companyName, s.departmentName]));
    downloadCsv(run.runNo + '.csv', rowsToCsv(rows));
  }

  if (loading) return <div className="eyebrow">{tr('Loading…')}</div>;

  // ── what the page shows ────────────────────────────────────────────
  const done = runs.filter((r) => r.status !== 'draft');
  const latest = done[0] || runs[0];
  const drafts = runs.filter((r) => r.status === 'draft');
  const unpaid = runs.filter((r) => r.status === 'approved');
  const overdue = unpaid.filter((r) => String(r.payDate).slice(0, 10) < todayIso());
  const zeroDrafts = drafts.filter((r) => r.zeroDays > 0);
  const sixAgo = (() => { const t = new Date(); return iso(new Date(t.getFullYear(), t.getMonth() - 5, 1)); })();
  const recent = done.filter((r) => String(r.periodEnd).slice(0, 10) >= sixAgo);
  const cost6 = recent.reduce((s, r) => s + r.totals.cost, 0);
  const lm = lastMonth(rules && rules.periodStartDay);
  const monthlyStaff = employees.filter((e) => e.status === 'active' && e.payCycle === 'monthly');
  const monthlyMissing = monthlyStaff.length > 0 && !runs.some((r) => r.cycle === 'monthly' && String(r.periodStart).slice(0, 10) <= lm.end && String(r.periodEnd).slice(0, 10) >= lm.start);
  const noRate = employees.filter((e) => e.status === 'active' && e.dailyRate !== undefined && !(e.dailyRate > 0));
  const prevSame = latest ? done.find((r) => r.id !== latest.id && r.cycle === latest.cycle && (r.companyId || '') === (latest.companyId || '')) : null;
  const change = latest && prevSame && prevSame.totals.cost > 0 ? Math.round(((latest.totals.cost - prevSame.totals.cost) / prevSame.totals.cost) * 100) : null;

  function showOnly(key) { setChip(chip === key ? 'all' : key); jump('pr-list'); }
  const stats = [
    { icon: 'people', value: latest ? money(latest.totals.cost) : '—', label: tr('the last pay run cost'), note: latest ? tr('{runNo}: {n} people, {net} take-home', { runNo: latest.runNo, n: latest.employeeCount, net: money(latest.totals.net) }) : tr('no pay runs yet'), onClick: () => latest && openRun(latest.id) },
    { icon: 'scale', value: latest ? money(toAuthorities(latest.totals)) : '—', label: tr('to GRA and SSNIT from it'), note: latest ? tr('PAYE {paye} · SSNIT {ssnit}', { paye: money(latest.totals.paye), ssnit: money(latest.totals.ssnitEmployee + latest.totals.ssnitEmployer) }) : '—', onClick: () => latest && openRun(latest.id) },
    { icon: 'clock', value: String(drafts.length + unpaid.length), label: tr('runs waiting'), note: tr('{d} to approve, {p} to pay', { d: drafts.length, p: unpaid.length }), tone: overdue.length ? 'bad' : drafts.length + unpaid.length ? 'warn' : 'good', onClick: () => showOnly('waiting') },
    { icon: 'cash', value: money(cost6), label: tr('payroll cost, last 6 months'), note: change === null ? tr('{n} runs approved or paid', { n: recent.length }) : change >= 0 ? tr('the last run cost {pct}% more than the one before', { pct: change }) : tr('the last run cost {pct}% less than the one before', { pct: -change }), onClick: () => jump('pr-months') }
  ];

  const insights = [];
  if (overdue.length) insights.push({ tone: 'bad', icon: 'warn', text: overdue.length === 1 ? tr('{runNo} was due to be paid on {date} and isn\'t marked paid.', { runNo: overdue[0].runNo, date: fmtDate(overdue[0].payDate) }) : tr('{n} approved runs are past their pay date and not marked paid.', { n: overdue.length }), action: { label: overdue.length === 1 ? tr('Open') : tr('Show them'), run: () => (overdue.length === 1 ? openRun(overdue[0].id) : showOnly('approved')) } });
  if (monthlyMissing) insights.push({ tone: 'warn', icon: 'calendar', text: tr('No monthly pay run covers {month} yet, for {n} staff on the monthly cycle.', { month: monthName(lm.start), n: monthlyStaff.length }), action: canManage ? { label: tr('Make it'), run: () => openNew('monthly') } : null });
  if (zeroDrafts.length) insights.push({ tone: 'warn', icon: 'people', text: zeroDrafts.length === 1 ? (zeroDrafts[0].zeroDays === 1 ? tr('Someone in {runNo} has no days worked. Check Attendance before approving.', { runNo: zeroDrafts[0].runNo }) : tr('{n} people in {runNo} have no days worked. Check Attendance before approving.', { n: zeroDrafts[0].zeroDays, runNo: zeroDrafts[0].runNo })) : tr('{n} draft runs have payslips with no days worked. Check Attendance before approving.', { n: zeroDrafts.length }), action: { label: tr('Open'), run: () => openRun(zeroDrafts[0].id) } });
  if (drafts.length && !zeroDrafts.length) insights.push({ tone: 'info', icon: 'check', text: drafts.length === 1 ? tr('{runNo} is waiting to be approved.', { runNo: drafts[0].runNo }) : tr('{n} pay runs are waiting to be approved.', { n: drafts.length }), action: { label: drafts.length === 1 ? tr('Open') : tr('Show them'), run: () => (drafts.length === 1 ? openRun(drafts[0].id) : showOnly('draft')) } });
  // SSNIT number / TIN are only sent to payroll.manage (undefined otherwise).
  const noIds = staff.filter((e) => e.ssnitNumber === null || e.tin === null);
  if (noIds.length) insights.push({ tone: 'info', icon: 'info', text: noIds.length === 1 ? tr('{name} has no SSNIT number or TIN on their record, needed for filing SSNIT and PAYE.', { name: noIds[0].firstName + ' ' + noIds[0].lastName }) : tr('{n} active staff are missing an SSNIT number or TIN, needed for filing SSNIT and PAYE. Add them on each person\'s employee record.', { n: noIds.length }), action: null });
  if (noRate.length) insights.push({ tone: 'warn', icon: 'owed', text: noRate.length === 1 ? tr('{name} has no daily rate, so their payslips come out at zero.', { name: noRate[0].firstName + ' ' + noRate[0].lastName }) : tr('{n} active staff have no daily rate, so their payslips come out at zero.', { n: noRate.length }), action: null });
  if (!insights.length && runs.length) insights.push({ tone: 'good', icon: 'check', text: tr('Every pay run is approved and paid, and last month is covered.') });

  // the last six months, by the month each run's period ends in
  const months = [];
  for (let i = 5; i >= 0; i--) {
    const t = new Date(); const d = new Date(t.getFullYear(), t.getMonth() - i, 1);
    const key = iso(d).slice(0, 7);
    const inMonth = done.filter((r) => String(r.periodEnd).slice(0, 7) === key);
    months.push({ label: d.toLocaleDateString(activeIntlLocale(), { month: 'short' }), a: inMonth.reduce((s, r) => s + r.totals.net, 0), b: inMonth.reduce((s, r) => s + toAuthorities(r.totals), 0) });
  }

  const chipTest = { all: () => true, waiting: (r) => r.status !== 'paid', draft: (r) => r.status === 'draft', approved: (r) => r.status === 'approved', paid: (r) => r.status === 'paid', monthly: (r) => r.cycle === 'monthly', biweekly: (r) => r.cycle === 'biweekly', daily: (r) => r.cycle === 'daily' };
  const visible = runs.filter(chipTest[chip] || chipTest.all).filter((r) => matchesQuery(search, r.runNo, r.companyName, periodText(r), cycleLabel(r.cycle)));
  const chips = [
    ['all', tr('All'), runs.length], ['waiting', tr('Waiting'), drafts.length + unpaid.length], ['draft', tr('To approve'), drafts.length], ['approved', tr('To pay'), unpaid.length],
    ['paid', tr('Paid'), runs.filter(chipTest.paid).length], ...CYCLES.map(([k, l]) => [k, tr(l), runs.filter(chipTest[k]).length])
  ].filter(([k, , c]) => c > 0 || k === 'all' || k === chip);

  function stateOf(r) {
    if (r.status === 'paid') return { tone: 'good', text: tr('Paid') };
    if (r.status === 'approved') return String(r.payDate).slice(0, 10) < todayIso() ? { tone: 'bad', text: tr('Approved · pay date passed') } : { tone: 'info', text: tr('Approved · pay on {date}', { date: fmtDate(r.payDate) }) };
    return r.zeroDays ? { tone: 'warn', text: tr('Draft · {n} with no days', { n: r.zeroDays }) } : { tone: 'warn', text: tr('Draft · to approve') };
  }

  const run = activeRun;
  const slips = run ? run.payslips.filter((s) => (!companyFilter || s.companyId === companyFilter) && matchesQuery(slipSearch, s.employeeName, s.employeeCode, s.departmentName, s.positionTitle)) : [];
  const stepAt = run ? STEPS.findIndex((s) => s.key === run.status) : 0;
  const newStaff = employees.filter((e) => e.status === 'active' && e.payCycle === form.cycle && (!form.companyId || deptCompany.get(e.departmentId) === form.companyId));

  // The banner's ring: days to the next pay day, else how much of the last
  // run's cost reached staff as take-home pay. And lighter facts.
  const today = todayIso();
  const nextPay = runs.filter((r) => r.status !== 'paid' && String(r.payDate).slice(0, 10) >= today).sort((a, b) => String(a.payDate).localeCompare(String(b.payDate)))[0];
  const daysTo = nextPay ? Math.round((new Date(String(nextPay.payDate).slice(0, 10) + 'T00:00') - new Date(today + 'T00:00')) / 86400000) : null;
  const yearRuns = done.filter((r) => String(r.periodEnd).slice(0, 4) === today.slice(0, 4));
  const yearNet = yearRuns.reduce((s, r) => s + r.totals.net, 0);
  const yearGov = yearRuns.reduce((s, r) => s + toAuthorities(r.totals), 0);
  const yearSlips = yearRuns.reduce((s, r) => s + r.employeeCount, 0);
  const facts = [
    latest && latest.employeeCount ? { icon: 'people', tone: 'violet', label: tr('Average take-home'), value: money(latest.totals.net / latest.employeeCount), note: tr('in {runNo}, for {n} people', { runNo: latest.runNo, n: latest.employeeCount }) } : null,
    yearRuns.length ? { icon: 'cash', tone: 'mint', label: tr('Take-home paid this year'), value: money(yearNet), note: yearSlips === 1 ? tr('on 1 payslip') : tr('on {n} payslips', { n: yearSlips }) } : null,
    yearRuns.length ? { icon: 'scale', tone: 'sky', label: tr('To GRA and SSNIT this year'), value: money(yearGov), note: yearRuns.length === 1 ? tr('from 1 run') : tr('from {n} runs', { n: yearRuns.length }) } : null,
    latest && latest.totals.cost ? { icon: 'percent', tone: 'sun', label: tr('Of each cedi paid out'), value: Math.round((latest.totals.net / latest.totals.cost) * 100) + '%', note: tr('reaches staff as take-home; the rest is PAYE and SSNIT') } : null
  ];

  return (
    <div className="dk tl pk cu prl fnx">
      {error && <div className="error-banner" role="alert">{error}</div>}

      <FxHero theme="payroll" art="payroll"
        side={nextPay
          ? <FxRing value={Math.max(0.04, 1 - Math.min(daysTo, 30) / 30)} size={160} big={daysTo === 0 ? tr('Today') : String(daysTo)} label={daysTo === 0 ? tr('is pay day') : daysTo === 1 ? tr('day to pay day') : tr('days to pay day')} sub={nextPay.runNo + ' · ' + fmtDate(nextPay.payDate)} />
          : <FxRing value={latest && latest.totals.cost ? latest.totals.net / latest.totals.cost : null} size={160} big={latest && latest.totals.cost ? Math.round((latest.totals.net / latest.totals.cost) * 100) + '%' : '—'} label={tr('take-home')} sub={tr('of the last run\'s cost')} />}
        eyebrow={tr('Finance')}
        title={tr('Payroll')}
        sub={tr('Paying staff: what each pay run cost, what goes to GRA and SSNIT, and which runs still need approving or paying. Days worked come from Attendance, and public holidays count as days paid.')}
        actions={(
          <>
            {canManage && <button type="button" className="fnx-pill is-main" onClick={() => openNew()}><Icon name="cash" /> {tr('New pay run')}</button>}
            {companies.length > 1 && (
              <select className="input prl-company" value={companyFilter} onChange={(e) => setCompanyFilter(e.target.value)} aria-label={tr('Company')}>
                <option value="">{tr('All companies')}</option>
                {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            )}
          </>
        )}
        stats={stats} />

      <FxFacts items={facts} />

      <Insights items={insights.slice(0, 5)} />

      <Section id="pr-months" title={tr('Take-home pay and deductions, by month')} sub={tr('Approved and paid runs over the last six months, by the month their period ends. Deductions are PAYE plus SSNIT from staff and employer.')} card>
        <FxMoneyChart rows={months} aLabel={tr('Take-home pay')} bLabel={tr('PAYE and SSNIT')} format={(n) => money(n)} noNet bestLabel={tr('the biggest month')} />
      </Section>

      <Section id="pr-list" title={tr('Pay runs')} sub={tr('Press a run to see every payslip, change days worked while it is a draft, approve it and mark it paid.')}
        action={(
          <div className="ppl-view" role="radiogroup" aria-label={tr('View')}>
            {[['cards', tr('Cards')], ['list', tr('List')]].map(([k, label]) => (
              <button key={k} type="button" role="radio" aria-checked={view === k} className={view === k ? 'is-on' : ''} onClick={() => { setView(k); writePref('bos.payrollView', k); }}>{label}</button>
            ))}
          </div>
        )}>
        <div className="tl-tools"><div className="tl-search"><SearchInput value={search} onChange={setSearch} placeholder={tr('Search pay runs…')} /></div></div>
        <div className="ppl-chips" role="radiogroup" aria-label={tr('Show')}>
          {chips.map(([key, label, c]) => (
            <button key={key} type="button" role="radio" aria-checked={chip === key} className={'ppl-chip' + (chip === key ? ' is-on' : '')} onClick={() => setChip(key)}>
              {label} <span className="ppl-chip-n">{c}</span>
            </button>
          ))}
        </div>
        {!visible.length ? (
          <div className="dk-empty tl-empty">
            <p>{runs.length ? tr('Nothing matches. Try another search or filter.') : tr('No pay runs yet')}</p>
            {canManage && !runs.length && <button type="button" className="btn btn-primary" onClick={() => openNew()}>{tr('New pay run')}</button>}
          </div>
        ) : view === 'cards' ? (
          <div className="tl-grid">
            {visible.map((r) => {
              const st = stateOf(r);
              return (
                <article key={r.id} className={'tl-card' + (st.tone === 'bad' ? ' st-late' : '')}>
                  <button type="button" className="tl-card-open" onClick={() => openRun(r.id)}>
                    <span className={'pk-unit-code prl-cycle is-' + r.cycle} aria-hidden="true">{cycleLabel(r.cycle).slice(0, 1)}</span>
                    <span className="tl-card-head">
                      <span className="dk-muted tl-small">{r.runNo} · {cycleLabel(r.cycle)} · {r.companyName === 'All companies' ? tr('All companies') : r.companyName}</span>
                      <span className="tl-name">{periodText(r)}</span>
                    </span>
                  </button>
                  <span className="tl-menu"><RowMenu actions={[{ label: tr('Open'), onClick: () => openRun(r.id) }]} /></span>
                  <div className="tl-tags"><Status tone={st.tone}>{st.text}</Status></div>
                  <div className="tl-foot">
                    <span className="iv-owe"><span className="es-total">{money(r.totals.net)}</span><span className="dk-muted tl-small">{tr('take-home for {n} people', { n: r.employeeCount })}</span></span>
                    <span className="dk-muted tl-small prl-cost">{tr('cost {amount}', { amount: money(r.totals.cost) })}</span>
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <div className="tl-table-wrap">
            <table className="tl-table">
              <thead><tr><th>{tr('Run')}</th><th>{tr('Period')}</th><th>{tr('Pay date')}</th><th className="is-num">{tr('People')}</th><th className="is-num">{tr('Take-home')}</th><th className="is-num">{tr('PAYE and SSNIT')}</th><th className="is-num">{tr('Cost')}</th><th>{tr('Where it stands')}</th></tr></thead>
              <tbody>
                {visible.map((r) => {
                  const st = stateOf(r);
                  return (
                    <tr key={r.id}>
                      <td><button type="button" className="tl-row-open" onClick={() => openRun(r.id)}><span className="tl-name">{r.runNo}</span></button><span className="dk-muted tl-small">{cycleLabel(r.cycle)} · {r.companyName === 'All companies' ? tr('All companies') : r.companyName}</span></td>
                      <td>{periodText(r)}</td>
                      <td>{fmtDate(r.payDate)}</td>
                      <td className="is-num">{r.employeeCount}</td>
                      <td className="is-num">{money(r.totals.net)}</td>
                      <td className="is-num">{money(toAuthorities(r.totals))}</td>
                      <td className="is-num">{money(r.totals.cost)}</td>
                      <td><Status tone={st.tone}>{st.text}</Status></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      {payePolicy.length > 0 && (
        <Section id="pr-paye" title={tr('Who pays PAYE')} sub={tr('By law PAYE is worked out on every payslip and paid to GRA. Each company decides who bears it: its staff, taken off their pay, or the company itself as a cost, so take-home pay keeps it. A change updates draft runs at once; approved and paid runs stay as they were paid.')} card>
          <ul className="dk-rows prl-paye">
            {payePolicy.filter((c) => (c.staff > 0 || c.paysStaffPaye) && (!companyFilter || c.id === companyFilter)).map((c) => (
              <li key={c.id} className="dk-row">
                <Mark name={c.name} size={32} />
                <div className="dk-row-main">
                  <div className="dk-row-title">{c.name}</div>
                  <div className="dk-muted dk-row-meta">{c.paysStaffPaye ? tr('The company pays its staff\'s PAYE. Take-home = gross − SSNIT.') : tr('Staff pay their own PAYE. Take-home = gross − SSNIT − PAYE.')} · {c.staff === 1 ? tr('1 person') : tr('{n} people', { n: c.staff })}</div>
                </div>
                {canManage ? (
                  <div className="ppl-view prl-paye-pick" role="radiogroup" aria-label={tr('Who pays PAYE at {name}', { name: c.name })}>
                    {[[false, tr('Staff pay it')], [true, tr('Company pays it')]].map(([v, label]) => (
                      <button key={String(v)} type="button" role="radio" aria-checked={c.paysStaffPaye === v} className={c.paysStaffPaye === v ? 'is-on' : ''} disabled={policyBusy === c.id} onClick={() => c.paysStaffPaye !== v && setCompanyPays(c, v)}>{label}</button>
                    ))}
                  </div>
                ) : <Status tone={c.paysStaffPaye ? 'good' : 'muted'}>{c.paysStaffPaye ? tr('Company pays it') : tr('Staff pay it')}</Status>}
              </li>
            ))}
          </ul>
        </Section>
      )}

      {rulesForm && (
        <Section id="pr-rules" title={tr('Pay rules')} sub={tr('As the monthly payroll sheet works it out: base pay is the daily rate × (days in + bonus days + days added − late days), or a monthly salary for the days paid; transport, communication and skill allowances on top; IOU (salary advances) and SSNIT taken off.')} card>
          <div className="prl-rules">
            <label className="field"><span>{tr('The monthly pay period starts on day')}</span>
              <input className="input" type="number" min="1" max="28" step="1" value={rulesForm.periodStartDay} disabled={!canManage} onChange={(e) => setRulesForm({ ...rulesForm, periodStartDay: e.target.value })} /></label>
            <label className="field"><span>{tr('Transport allowance from this many days in')}</span>
              <input className="input" type="number" min="0" max="31" step="1" value={rulesForm.transportMinDays} disabled={!canManage} onChange={(e) => setRulesForm({ ...rulesForm, transportMinDays: e.target.value })} /></label>
            <label className="field"><span>{tr('Communication allowance for the monthly cycle')}</span>
              <input className="input" type="number" min="0" step="0.01" value={rulesForm.commAllowance} disabled={!canManage} onChange={(e) => setRulesForm({ ...rulesForm, commAllowance: e.target.value })} /></label>
            <label className="field"><span>{tr('Every two weeks: communication from this many days in')}</span>
              <input className="input" type="number" min="0" max="14" step="1" value={rulesForm.commMinDaysBiweekly} disabled={!canManage} onChange={(e) => setRulesForm({ ...rulesForm, commMinDaysBiweekly: e.target.value })} /></label>
            <label className="field"><span>{tr('Every two weeks: bonus days for coming every day')}</span>
              <input className="input" type="number" min="0" max="5" step="0.5" value={rulesForm.fullAttendanceBonus} disabled={!canManage} onChange={(e) => setRulesForm({ ...rulesForm, fullAttendanceBonus: e.target.value })} /></label>
            {canManage && <button type="button" className="btn btn-primary" disabled={rulesBusy || (rules && ['periodStartDay', 'transportMinDays', 'commAllowance', 'commMinDaysBiweekly', 'fullAttendanceBonus'].every((k) => String(rules[k]) === String(rulesForm[k])))} onClick={saveRules}>{rulesBusy ? tr('Saving…') : tr('Save')}</button>}
          </div>
          <p className="dk-muted tl-small">{Number(rulesForm.periodStartDay) > 1
            ? tr('A month\'s pay runs from day {a} of one month to day {b} of the next.', { a: Number(rulesForm.periodStartDay), b: Number(rulesForm.periodStartDay) - 1 })
            : tr('A month\'s pay runs from the first day to the last day of the month.')}{' '}
            {tr('Each person\'s daily rate, transport and skill allowance (and their own communication allowance, if different) are on their employee record, or brought in from the staff file with Employees → Bring in staff records. A change applies to runs made from now on, and to a draft when it is counted again.')}</p>
        </Section>
      )}

      <Section id="pr-person" title={tr('One person\'s pay')} sub={tr('Every payslip for one employee, newest first.')} card>
        <select className="input prl-person" value={employeeFilter} onChange={(e) => setEmployeeFilter(e.target.value)} aria-label={tr('Employee')}>
          <option value="">{tr('Choose an employee…')}</option>
          {staff.map((e) => <option key={e.id} value={e.id}>{e.firstName} {e.lastName}</option>)}
        </select>
        {historyError && <div className="error-banner">{historyError}</div>}
        {history && (history.payslips.length ? (
          <div className="tl-table-wrap prl-history">
            <table className="tl-table">
              <thead><tr><th>{tr('Pay date')}</th><th>{tr('Run')}</th><th>{tr('Period')}</th><th className="is-num">{tr('Days')}</th><th className="is-num">{tr('Basic')}</th><th className="is-num">{tr('Allowance')}</th><th className="is-num">{tr('Gross')}</th><th className="is-num">SSNIT</th><th className="is-num">PAYE</th><th className="is-num">{tr('Net')}</th><th>{tr('Status')}</th></tr></thead>
              <tbody>
                {history.payslips.map((s) => (
                  <tr key={s.id}>
                    <td>{fmtDate(s.payDate)}</td>
                    <td><button type="button" className="tl-row-open" onClick={() => openRun(s.payRunId)}><span className="tl-name">{s.runNo}</span></button></td>
                    <td>{periodText(s)}</td>
                    <td className="is-num">{s.daysWorked}</td>
                    <td className="is-num">{money(s.basicPay)}{s.shiftPay > 0 && <span className="dk-muted tl-small prl-co"> {tr('incl. {amount} for {n} shifts', { amount: money(s.shiftPay), n: (s.shiftLines || []).length })}</span>}</td>
                    <td className="is-num">{money(s.allowancePay)}</td>
                    <td className="is-num">{money(s.grossPay)}{s.overtimePay > 0 && <span className="dk-muted tl-small prl-co"> {tr('incl. {amount} overtime', { amount: money(s.overtimePay) })}</span>}{s.salesSharePay > 0 && <span className="dk-muted tl-small prl-co"> {tr('incl. {amount} share of sales', { amount: money(s.salesSharePay) })}</span>}</td>
                    <td className="is-num">{money(s.ssnitEmployee)}</td>
                    <td className="is-num">{money(s.payeTax)}{s.payeByCompany && <span className="dk-muted tl-small prl-co"> {tr('by the company')}</span>}</td>
                    <td className="is-num"><strong>{money(s.netPay)}</strong>{s.advanceDeduction > 0 && <span className="dk-muted tl-small prl-co"> {tr('after {amount} advance', { amount: money(s.advanceDeduction) })}</span>}</td>
                    <td><Status tone={statusTone(s.runStatus)}>{codeLabel(s.runStatus)}</Status></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="dk-muted tl-small">{tr('No payslips for {employeeName} yet.', { employeeName: history.employeeName })}</p>)}
      </Section>

      <Glossary items={[
        [tr('Pay run'), tr('One payment of every active employee on a cycle, for a period. It holds one payslip each.')],
        [tr('Take-home'), tr('What staff receive: gross pay less their SSNIT, and less PAYE unless their company pays it for them.')],
        [tr('Cost'), tr('What the company pays in all: gross pay plus the employer\'s SSNIT, plus PAYE where the company pays it.')],
        [tr('Basic and allowance'), tr('Staff with a monthly basic salary are paid basic + allowance, cut by the days paid for (worked or on paid leave) out of the month\'s working days. Staff without one are paid their daily rate × days worked, all of it basic.')],
        ['SSNIT', tr('Social security on each person\'s salary for SSNIT (their basic salary unless another figure is set on their record), whatever days they worked: 5.5% taken from staff pay and 13% the employer adds on top, both paid to SSNIT. A run shorter than a month charges its share; nothing earned, none. A daily-rate person with no salary for SSNIT pays on what they earned.')],
        ['PAYE', tr('Income tax on basic pay less staff SSNIT (the allowance is not taxed), paid to GRA. Taken from their pay, or paid by the company where that is its policy (see Who pays PAYE).')],
        [tr('Days worked'), tr('Present or late days in Attendance for the period, plus approved paid leave for salaried staff. They can be changed while the run is a draft.')],
        [tr('Count again from Attendance'), tr('A draft run keeps the days Attendance had when it was made. If attendance is put in or corrected afterwards, or the run was made before the period was over, the run says whose payslips are out of date: count them again, or the whole run, before approving it. Each salaried payslip names the working days it does not pay.')],
        [tr('Public holidays'), tr('The company\'s public holidays (set in Leave types & balances) on someone\'s working days are days paid, for daily-rate and salaried staff alike. A holiday they worked is paid once. Not for someone with no other day paid in the period, or before they were hired.')]
      ]} />

      {/* ── one pay run ── */}
      {run && (
        <div className="dialog-backdrop" onClick={() => !runBusy && setActiveRun(null)}>
          <div className={'dialog tl-dialog prl-dialog' + (runView === 'sheet' ? ' is-wide' : '')} onClick={(e) => e.stopPropagation()}>
            <div className="tl-detail-head">
              <span className={'pk-unit-code is-big prl-cycle is-' + run.cycle} aria-hidden="true">{cycleLabel(run.cycle).slice(0, 1)}</span>
              <div>
                <span className="dk-muted tl-small">{run.runNo} · {cycleLabel(run.cycle)} · {run.companyName === 'All companies' ? tr('All companies') : run.companyName}</span>
                <h2>{periodText(run)}</h2>
                <div className="tl-tags"><Status tone={stateOf({ ...run, zeroDays: run.payslips.filter((s) => s.daysWorked === 0).length }).tone}>{stateOf({ ...run, zeroDays: run.payslips.filter((s) => s.daysWorked === 0).length }).text}</Status></div>
              </div>
              <button type="button" className="tl-close" onClick={() => setActiveRun(null)} aria-label={tr('Close')}>×</button>
            </div>
            <ol className="es-path" aria-label={tr('Where it stands')}>
              {STEPS.map((s, i) => <li key={s.key} className={i <= stepAt ? 'is-done' : ''}>{tr(s.label)}</li>)}
            </ol>
            {runError && <div className="error-banner">{runError}</div>}
            {run.status === 'draft' && run.outOfDate > 0 && (
              <div className="prl-stale" role="status">
                <Icon name="warn" />
                <span>{run.outOfDate === 1
                  ? tr('Attendance changed for 1 person after this run was made, and their payslip doesn\'t show it yet.')
                  : tr('Attendance changed for {n} people after this run was made, and their payslips don\'t show it yet.', { n: run.outOfDate })}</span>
                {canManage && <button type="button" className="btn btn-primary" disabled={runBusy} onClick={() => recountRun(run.payslips.filter((x) => x.attendanceNow).map((x) => x.employeeId))}>{run.outOfDate === 1 ? tr('Count it again') : tr('Count them again')}</button>}
              </div>
            )}
            <dl className="tl-facts">
              <div><dt>{tr('Take-home')}</dt><dd><strong>{money(run.totals.net)}</strong></dd></div>
              <div><dt>PAYE</dt><dd>{money(run.totals.paye)}{run.totals.payeByCompany > 0 && <span className="dk-muted tl-small"> · {run.totals.payeByCompany === run.totals.paye ? tr('paid by the company') : tr('{amount} of it paid by the company', { amount: money(run.totals.payeByCompany) })}</span>}</dd></div>
              <div><dt>{tr('SSNIT, staff + employer')}</dt><dd>{money(run.totals.ssnitEmployee)} + {money(run.totals.ssnitEmployer)}</dd></div>
              <div><dt>{tr('Cost')}</dt><dd><strong>{money(run.totals.cost)}</strong></dd></div>
              <div><dt>{tr('Pay date')}</dt><dd>{fmtDate(run.payDate)}</dd></div>
              <div><dt>{tr('Made / approved')}</dt><dd>{run.createdByName || '—'}{run.approvedByName ? ' · ' + run.approvedByName + (run.approvedAt ? ', ' + fmtDate(run.approvedAt) : '') : ''}</dd></div>
            </dl>
            <div className="prl-slip-head">
              <h3 className="tl-h3">{tr('Payslips ({n})', { n: run.payslips.length })}</h3>
              <div className="ppl-view prl-run-view" role="tablist" aria-label={tr('Show')}>
                {[['slips', tr('Payslips')], ['sheet', tr('Sheet')]].map(([k, l]) => (
                  <button key={k} type="button" role="tab" aria-selected={runView === k} className={runView === k ? 'is-on' : ''} onClick={() => setRunView(k)}>{l}</button>
                ))}
              </div>
              {run.payslips.length > 6 && <div className="tl-search"><SearchInput value={slipSearch} onChange={setSlipSearch} placeholder={tr('Search people…')} /></div>}
            </div>
            {companyFilter && !run.companyId && <p className="dk-muted tl-small">{tr('Showing {n} of {n2} payslip(s) — filtered to {name}. Clear the Company filter above to see everyone in this run.', { n: run.payslips.filter((s) => s.companyId === companyFilter).length, n2: run.payslips.length, name: (companies.find((c) => c.id === companyFilter) || {}).name })}</p>}
            {runView === 'sheet' && slips.length > 0 && <RunSheet run={run} slips={slips} />}
            {runView === 'slips' && <ul className="rs-list prl-slips">
              {slips.map((s) => (
                <li key={s.employeeId} className={'rs-row' + (s.daysWorked === 0 ? ' is-short' : '')}>
                  <div className="rs-row-open prl-slip">
                    <Mark name={s.employeeName} />
                    <span className="rs-row-main">
                      <strong>{s.employeeName}</strong>
                      <span className="dk-muted tl-small">{[s.employeeCode, s.positionTitle, s.departmentName].filter(Boolean).join(' · ')}</span>
                      <span className="dk-muted tl-small">
                        {editingSlip === s.employeeId ? (
                          <span className="prl-days-edit">
                            <label className="prl-edit-field"><span>{tr('Days in')}</span><input className="input" type="number" min="0" max={run.periodDays} step="0.5" value={editDays} onChange={(e) => setEditDays(e.target.value)} aria-label={tr('Days worked')} autoFocus /></label>
                            <label className="prl-edit-field"><span>{tr('Bonus days')}</span><input className="input" type="number" min="0" step="0.5" value={editAdj.bonus} placeholder="0" onChange={(e) => setEditAdj({ ...editAdj, bonus: e.target.value })} /></label>
                            <label className="prl-edit-field"><span>{tr('Days added')}</span><input className="input" type="number" min="0" step="0.5" value={editAdj.added} placeholder="0" onChange={(e) => setEditAdj({ ...editAdj, added: e.target.value })} /></label>
                            <label className="prl-edit-field"><span>{tr('Late (days off)')}</span><input className="input" type="number" min="0" step="0.5" value={editAdj.late} placeholder="0" onChange={(e) => setEditAdj({ ...editAdj, late: e.target.value })} /></label>
                            {editPay && (
                              <>
                                <label className="prl-edit-field"><span>{tr('Basic')}</span><input className="input" type="number" min="0" step="0.01" value={editPay.basic} onChange={(e) => setEditPay({ ...editPay, basic: e.target.value })} aria-label={tr('Basic')} /></label>
                                <label className="prl-edit-field"><span>{tr('Allowance')}</span><input className="input" type="number" min="0" step="0.01" value={editPay.allowance} onChange={(e) => setEditPay({ ...editPay, allowance: e.target.value })} aria-label={tr('Allowance')} /></label>
                              </>
                            )}
                            <button type="button" className="btn btn-primary" disabled={runBusy} onClick={() => saveSlipEdit(s.employeeId)}>{tr('Save')}</button>
                            <button type="button" className="btn btn-secondary" onClick={() => setEditingSlip(null)}>{tr('Cancel')}</button>
                          </span>
                        ) : [
                          ...(s.bonusDays || s.daysAdded || s.lateDays || s.attendanceBonus ? [[tr('{d} days in', { d: days(s.daysWorked) }), s.attendanceBonus ? tr('+{n} for coming every day', { n: days(s.attendanceBonus) }) : '', s.bonusDays ? tr('+{n} bonus', { n: days(s.bonusDays) }) : '', s.daysAdded ? tr('+{n} added', { n: days(s.daysAdded) }) : '', s.lateDays ? tr('−{n} late', { n: days(s.lateDays) }) : ''].filter(Boolean).join(' ')] : []),
                          s.payBasis === 'salary'
                            ? (s.amountsEdited
                              ? tr('basic {basic} + allowance {allowance}, set for this run', { basic: money(s.basicPay), allowance: money(s.allowancePay) })
                              : tr('{d} of {w} days paid · basic {basic} + allowance {allowance}', { d: days(s.paidDays), w: s.workingDays, basic: money(s.basicPay), allowance: money(s.allowancePay) }))
                            : s.shiftPay > 0
                              ? tr('{n} shifts {shifts} + {d} other days × {rate} = {base}', { n: (s.shiftLines || []).length, shifts: money(s.shiftPay), d: days(Math.max(0, s.paidDays - (s.shiftLines || []).length)), rate: money(s.dailyRate), base: money(s.basicPay) })
                              : (Number(s.paidDays) === 1 ? tr('1 day × {rate} = {base}', { rate: money(s.dailyRate), base: money(s.basicPay) }) : tr('{d} days × {rate} = {base}', { d: days(s.paidDays), rate: money(s.dailyRate), base: money(s.basicPay) })),
                          ...(s.transportPay || s.commPay || s.skillPay ? ['+ ' + [s.transportPay ? tr('transport {amount}', { amount: money(s.transportPay) }) : '', s.commPay ? tr('comm. {amount}', { amount: money(s.commPay) }) : '', s.skillPay ? tr('skill {amount}', { amount: money(s.skillPay) }) : ''].filter(Boolean).join(', ')] : []),
                          tr('gross {gross}', { gross: money(s.grossPay) }),
                          ...(s.holidaysPaid ? [s.holidaysPaid === 1 ? tr('incl. 1 public holiday') : tr('incl. {n} public holidays', { n: s.holidaysPaid })] : []),
                          ...(s.daysEdited ? [tr('days set by hand')] : []),
                          ...(s.unpaidDays && s.unpaidDays.length && !s.daysEdited && !s.amountsEdited ? [tr('not paid: {days}', { days: dayList(s.unpaidDays) })] : []),
                          ...(s.overtimePay > 0 ? ['⏱️ ' + tr('+ overtime {h} h {amount}', { h: s.overtimeHours, amount: money(s.overtimePay) })] : []),
                          ...(s.salesShares || []).map((x) => tr('+ {percent}% of {name} sales {base} = {amount}', { percent: x.percent, name: x.name, base: money(x.base), amount: money(x.amount) })),
                          s.payeByCompany
                            ? tr('SSNIT {ssnit} · PAYE {paye}, paid by the company', { paye: money(s.payeTax), ssnit: money(s.ssnitEmployee) })
                            : tr('SSNIT {ssnit} · PAYE {paye}', { paye: money(s.payeTax), ssnit: money(s.ssnitEmployee) }),
                          ...(s.ssnitSalary != null ? [tr('SSNIT on a salary of {amount}', { amount: money(s.ssnitSalary) })] : []),
                          ...(s.advanceDeduction > 0 ? ['💵 ' + tr('salary advance repaid {amount}', { amount: money(s.advanceDeduction) })] : [])
                        ].join(' · ')}
                      </span>
                      {s.attendanceNow && editingSlip !== s.employeeId && (
                        <span className="prl-now">
                          <Icon name="warn" /> {s.attendanceNow.daysWorked === 1 ? tr('Attendance now gives 1 day.') : tr('Attendance now gives {d} days.', { d: s.attendanceNow.daysWorked })}
                          {canManage && <button type="button" className="prl-now-btn" disabled={runBusy} onClick={() => recountRun([s.employeeId])}>{tr('Count again')}</button>}
                        </span>
                      )}
                    </span>
                    <span className="rs-row-side">
                      <strong className="rs-amount">{money(s.netPay)}</strong>
                      <span className="dk-muted tl-small">{tr('take-home')}</span>
                    </span>
                  </div>
                  {canManage && run.status === 'draft' && editingSlip !== s.employeeId && <span className="rs-row-menu"><RowMenu actions={[{ label: s.payBasis === 'salary' ? tr('Change days or pay') : tr('Change days worked'), onClick: () => startEdit(s) }, { label: tr('Count again from Attendance'), onClick: () => recountRun([s.employeeId]) }]} /></span>}
                </li>
              ))}
            </ul>}
            {!slips.length && <p className="dk-muted tl-small">{tr('No payslips match.')}</p>}
            {confirmRecount ? (
              <div className="dialog-actions tl-actions">
                <span className="dk-muted tl-small prl-confirm">{tr('Work every payslip out again from Attendance, leave, public holidays and each person\'s pay as they are now? Days or pay changed by hand are replaced.')}</span>
                <button type="button" className="btn btn-secondary" onClick={() => setConfirmRecount(false)}>{tr('Cancel')}</button>
                <button type="button" className="btn btn-primary" disabled={runBusy} onClick={() => recountRun()}>{runBusy ? tr('Counting…') : tr('Count again')}</button>
              </div>
            ) : confirmDelete ? (
              <div className="dialog-actions tl-actions">
                <span className="dk-muted tl-small prl-confirm">{tr('Delete this draft and its {n} payslips?', { n: run.payslips.length })}</span>
                <button type="button" className="btn btn-secondary" onClick={() => setConfirmDelete(false)}>{tr('Cancel')}</button>
                <button type="button" className="btn btn-primary" disabled={runBusy} onClick={deleteRun}>{tr('Delete')}</button>
              </div>
            ) : (
              <div className="dialog-actions tl-actions">
                {canManage && run.status === 'draft' && <button type="button" className="btn btn-secondary" onClick={() => setConfirmDelete(true)}>{tr('Delete')}</button>}
                {canManage && run.status === 'draft' && <button type="button" className="btn btn-secondary" onClick={() => setConfirmRecount(true)}>{tr('Count again from Attendance')}</button>}
                <button type="button" className="btn btn-secondary" onClick={() => exportRun(run)}>{tr('Download CSV')}</button>
                {canManage && run.status === 'draft' && <button type="button" className="btn btn-primary" disabled={runBusy} onClick={approveRun}>{runBusy ? tr('Approving…') : tr('Approve')}</button>}
                {canManage && run.status === 'approved' && <button type="button" className="btn btn-primary" disabled={runBusy} onClick={markPaid}>{runBusy ? tr('Saving…') : tr('Mark paid')}</button>}
              </div>
            )}
          </div>
        </div>
      )}

      {dialogOpen && (
        <div className="dialog-backdrop" onClick={() => !saving && setDialogOpen(false)}>
          <form className="dialog tl-dialog" onClick={(e) => e.stopPropagation()} onSubmit={handleSubmit}>
            <h2>{tr('New pay run')}</h2>
            <p className="dk-muted tl-small">{tr('Makes one payslip for each person ticked below, with days worked taken from Attendance for the period. Set who is paid monthly and who every two weeks in the list.')}</p>
            {dialogError && <div className="error-banner">{dialogError}</div>}
            <div className="tl-form">
              <div className="field tl-span">
                <span className="iv-label" id="pr-cycle-l">{tr('Cycle')}</span>
                <div className="tl-seg" role="radiogroup" aria-labelledby="pr-cycle-l">
                  {CYCLES.map(([k, label]) => <button key={k} type="button" role="radio" aria-checked={form.cycle === k} className={'tl-seg-btn' + (form.cycle === k ? ' is-on' : '')} onClick={() => setForm({ ...form, cycle: k })}>{tr(label)}</button>)}
                </div>
              </div>
              <div className="field tl-span">
                <label htmlFor="pr-company">{tr('Company')}</label>
                <select id="pr-company" className="input" value={form.companyId} onChange={(e) => setForm({ ...form, companyId: e.target.value })}>
                  <option value="">{tr('All companies')}</option>
                  {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="pr-start">{tr('Period start')}</label>
                <input id="pr-start" className="input" type="date" value={form.periodStart} onChange={(e) => setForm({ ...form, periodStart: e.target.value })} required />
              </div>
              <div className="field">
                <label htmlFor="pr-end">{tr('Period end')}</label>
                <input id="pr-end" className="input" type="date" min={form.periodStart} value={form.periodEnd} onChange={(e) => setForm({ ...form, periodEnd: e.target.value })} required />
              </div>
              <div className="field">
                <label htmlFor="pr-paydate">{tr('Pay date')}</label>
                <input id="pr-paydate" className="input" type="date" value={form.payDate} onChange={(e) => setForm({ ...form, payDate: e.target.value })} required />
              </div>
            </div>
            {form.periodEnd && form.periodEnd >= todayIso() && (
              <p className="prl-stale is-small" role="status"><Icon name="warn" /><span>{tr('This period isn\'t over until the end of {date}. Days from today on have no attendance yet, so they would be paid as not worked. Make the run after the period ends, or count it again from Attendance then.', { date: fmtDate(form.periodEnd) })}</span></p>
            )}
            {people ? (
              <RunPeople people={people} cycle={form.cycle} pick={pick} setPick={setPick} tab={peopleTab} setTab={setPeopleTab}
                search={peopleSearch} setSearch={setPeopleSearch} setCycle={setCycle} busy={cycleBusy} />
            ) : (
              <p className={'tl-small ' + (newStaff.length ? 'dk-muted' : 'pk-owe')}>{newStaff.length === 1 ? tr('1 active employee is on this cycle.') : tr('{n} active employees are on this cycle.', { n: newStaff.length })}</p>
            )}
            <div className="dialog-actions">
              <button type="button" className="btn btn-secondary" onClick={() => setDialogOpen(false)}>{tr('Cancel')}</button>
              <button type="submit" className="btn btn-primary" disabled={saving || (people && !Object.keys(pick).length)}>
                {saving ? tr('Generating…') : people ? (Object.keys(pick).length === 1 ? tr('Pay 1 person') : tr('Pay {n} people', { n: Object.keys(pick).length })) : tr('Generate pay run')}
              </button>
            </div>
          </form>
        </div>
      )}

      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}
