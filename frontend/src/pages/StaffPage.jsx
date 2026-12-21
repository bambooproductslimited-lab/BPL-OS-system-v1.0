import { useCallback, useEffect, useMemo, useState } from 'react';
import { API_URL } from '../api/client';
import { tr, activeIntlLocale } from '../lib/i18n.jsx';
import './StaffPage.css';

// The staff page: each employee's own page on their phone (installed from
// /staff, staff.html and staff-manifest.webmanifest). No OS account needed:
// they sign in with the phone number on their staff record and a six-digit
// code texted to it, and stay signed in on that phone for 90 days. Two
// people sharing one phone pick who they are.
//
// What it shows is theirs alone: today's clock, their attendance month by
// month (a calendar and day by day: in, out, hours, how late; absent, day
// off, leave or public holiday — as HR's report reads it), their leave
// (what is left, what they asked for; asking for leave and calling off a
// request still waiting), the work orders they are on, their payslips
// (each one as a payslip, to print or save as a PDF), and who they are on
// the record. Payslips are shown only on a phone number that is theirs
// alone. Backend: staffPage.service.js, under /api/staff.

const TOKEN_KEY = 'bos.staff.token';
const PHONE_KEY = 'bos.staff.phone';
const REFRESH_MS = 5 * 60 * 1000;
const RESEND_S = 45;

function readStore(k) { try { return localStorage.getItem(k); } catch { return null; } }
function writeStore(k, v) { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* this visit only */ } }

// A call to the staff page's API: its answer, or an Error with the
// server's words and the status.
async function staffCall(method, path, body, token) {
  let res;
  try {
    res = await fetch(API_URL + '/staff' + path, {
      method,
      headers: Object.assign({}, token ? { Authorization: 'Bearer ' + token } : {}, body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
  } catch {
    throw Object.assign(new Error(tr('No connection. Check the internet and try again.')), { status: 0 });
  }
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  if (!res.ok) throw Object.assign(new Error(data && data.error ? data.error.message : tr('Something went wrong.')), { status: res.status });
  return data;
}

function d0(iso) { return new Date(String(iso).slice(0, 10) + 'T00:00'); }
function niceDay(iso) { return iso ? d0(iso).toLocaleDateString(activeIntlLocale(), { weekday: 'short', day: 'numeric', month: 'short' }) : ''; }
function longDay(iso) { return iso ? d0(iso).toLocaleDateString(activeIntlLocale(), { weekday: 'long', day: 'numeric', month: 'long' }) : ''; }
function fullDate(iso) { return iso ? d0(iso).toLocaleDateString(activeIntlLocale(), { day: 'numeric', month: 'long', year: 'numeric' }) : ''; }
function monthName(m) { return new Date(m + '-01T00:00').toLocaleDateString(activeIntlLocale(), { month: 'long', year: 'numeric' }); }
function addMonths(m, n) { const d = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + n, 1)); return d.toISOString().slice(0, 7); }
function hoursText(h) { if (h === null || h === undefined) return ''; const hh = Math.floor(h), mm = Math.round((h - hh) * 60); return mm ? tr('{h} h {m} min', { h: hh, m: mm }) : tr('{h} h', { h: hh }); }
function minutesText(n) { return n >= 60 ? tr('{h} h {m} min', { h: Math.floor(n / 60), m: n % 60 }) : tr('{n} min', { n }); }
function money(n) { try { return new Intl.NumberFormat(activeIntlLocale(), { style: 'currency', currency: 'GHS' }).format(n || 0); } catch { return 'GHS ' + Number(n || 0).toFixed(2); } }
function wholeMonth(a, b) { return a && b && a.slice(8) === '01' && d0(b).getDate() === new Date(d0(b).getFullYear(), d0(b).getMonth() + 1, 0).getDate() && a.slice(0, 7) === b.slice(0, 7); }
function periodText(a, b) { return wholeMonth(a, b) ? monthName(a.slice(0, 7)) : niceDay(a) + ' – ' + niceDay(b); }
function greeting(name) { const h = new Date().getHours(); return h < 12 ? tr('Good morning, {name}', { name }) : h < 17 ? tr('Good afternoon, {name}', { name }) : tr('Good evening, {name}', { name }); }

const STATUS = {
  present: { icon: '✓', label: () => tr('On time') },
  late: { icon: '⏰', label: () => tr('Late') },
  half_day: { icon: '◐', label: () => tr('Half day') },
  absent: { icon: '✕', label: () => tr('Absent') },
  off: { icon: '·', label: () => tr('Day off') },
  leave: { icon: '🌴', label: () => tr('On leave') },
  holiday: { icon: '🎉', label: () => tr('Public holiday') },
  today: { icon: '…', label: () => tr('Not clocked in yet') }
};
function statusLabel(s) { return STATUS[s] ? STATUS[s].label() : s; }
const LEAVE_STATUS = { pending: () => tr('Waiting for approval'), approved: () => tr('Approved'), rejected: () => tr('Not approved'), cancelled: () => tr('Called off') };
const WO_STATUS = { discussing: () => tr('Discussing'), not_started: () => tr('Issued'), in_progress: () => tr('In process'), awaiting_material: () => tr('Awaiting material'), waiting: () => tr('Suspended'), under_review: () => tr('Ready for check') };
// Marketing names the same steps for its own work (lib/workOrders.js MK_LABELS).
const MK_WO_STATUS = { discussing: () => tr('Idea'), not_started: () => tr('Briefed'), in_progress: () => tr('In progress'), awaiting_material: () => tr('Waiting for content'), waiting: () => tr('On hold'), under_review: () => tr('For approval'), scheduled: () => tr('Scheduled to post'), completed: () => tr('Done') };
const WORK_WEEK = { mon_fri: () => tr('Monday to Friday'), all: () => tr('Every day') };

// ── signing in ───────────────────────────────────────────────────────────
function SignIn({ notice, onSignedIn }) {
  const [step, setStep] = useState('phone');
  const [phone, setPhone] = useState(() => readStore(PHONE_KEY) || '');
  const [code, setCode] = useState('');
  const [sentTo, setSentTo] = useState('');
  const [wait, setWait] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  useEffect(() => { if (wait <= 0) return undefined; const t = setTimeout(() => setWait((w) => w - 1), 1000); return () => clearTimeout(t); }, [wait]);

  async function send(e) {
    if (e) e.preventDefault();
    setBusy(true); setErr(null);
    try {
      const r = await staffCall('POST', '/code', { phone });
      writeStore(PHONE_KEY, phone);
      setSentTo(r.to); setStep('code'); setCode(''); setWait(RESEND_S);
    } catch (x) { setErr(x.message); }
    setBusy(false);
  }
  async function verify(e) {
    if (e) e.preventDefault();
    setBusy(true); setErr(null);
    try {
      const r = await staffCall('POST', '/sign-in', { phone, code });
      writeStore(TOKEN_KEY, r.token);
      onSignedIn(r.token);
    } catch (x) { setErr(x.message); setBusy(false); }
  }
  return (
    <div className="sp-page sp-signin">
      <header className="sp-bar"><span className="sp-brand"><img src="/icon-192.png" alt="" width="28" height="28" /> {tr('My Info')}</span></header>
      <main className="sp-main">
        {notice && <p className="sp-notice" role="status">{notice}</p>}
        {step === 'phone' ? (
          <form className="sp-box" onSubmit={send}>
            <h1>{tr('Your staff page')}</h1>
            <p>{tr('See your attendance, your leave, your work and your payslips. Type the phone number on your staff record; we send you a code by text message.')}</p>
            <label className="sp-field"><span>{tr('Your phone number')}</span>
              <input className="input sp-input" type="tel" inputMode="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="024 412 3456" autoFocus />
            </label>
            {err && <p className="sp-error" role="alert">{err}</p>}
            <button type="submit" className="sp-big" disabled={busy || phone.replace(/\D/g, '').length < 9}>{busy ? tr('Sending…') : tr('Send me a code')}</button>
            <p className="spg-small">{tr('No account or password needed. A new phone number? Ask HR to put it on your record first.')}</p>
          </form>
        ) : (
          <form className="sp-box" onSubmit={verify}>
            <h1>{tr('Type the code')}</h1>
            <p>{tr('If {phone} is on a staff record, a 6-digit code is on its way by text. It works for 10 minutes.', { phone: sentTo })}</p>
            <input className="input sp-input sp-code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]*" maxLength={6} value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="••••••" aria-label={tr('The 6-digit code')} autoFocus />
            {err && <p className="sp-error" role="alert">{err}</p>}
            <button type="submit" className="sp-big" disabled={busy || code.length !== 6}>{busy ? tr('Signing in…') : tr('Sign in')}</button>
            <div className="spg-row">
              <button type="button" className="sp-link" disabled={busy || wait > 0} onClick={() => send()}>{wait > 0 ? tr('Send a new code in {n} s', { n: wait }) : tr('Send a new code')}</button>
              <button type="button" className="sp-link" onClick={() => { setStep('phone'); setErr(null); }}>{tr('Change the number')}</button>
            </div>
            <p className="spg-small">{tr('No text after a minute? Your number may not be on your staff record. Ask HR to check it.')}</p>
          </form>
        )}
      </main>
    </div>
  );
}

function Choose({ people, onChoose, onSignOut, busy, err }) {
  return (
    <div className="sp-page sp-signin">
      <header className="sp-bar"><span className="sp-brand"><img src="/icon-192.png" alt="" width="28" height="28" /> {tr('My Info')}</span></header>
      <main className="sp-main">
        <div className="sp-box">
          <h1>{tr('Who are you?')}</h1>
          <p>{tr('More than one person has this phone number on their record. Choose your name.')}</p>
          <div className="sp-people">
            {people.map((p) => (
              <button key={p.id} type="button" className="sp-person" disabled={busy} onClick={() => onChoose(p.id)}>
                <b>{p.name}</b>{p.position && <small>{p.position}</small>}
              </button>
            ))}
          </div>
          {err && <p className="sp-error" role="alert">{err}</p>}
          <button type="button" className="sp-link" onClick={onSignOut}>{tr('Sign out')}</button>
        </div>
      </main>
    </div>
  );
}

// ── attendance ───────────────────────────────────────────────────────────
function Calendar({ month, days, picked, onPick }) {
  const byDate = useMemo(() => {
    const m = {};
    days.forEach((d) => { (m[d.date] = m[d.date] || []).push(d); });
    return m;
  }, [days]);
  const first = d0(month + '-01');
  const lead = (first.getDay() + 6) % 7; // Monday first
  const count = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  const cells = [];
  for (let i = 0; i < lead; i++) cells.push(null);
  for (let n = 1; n <= count; n++) cells.push(month + '-' + String(n).padStart(2, '0'));
  const heads = [1, 2, 3, 4, 5, 6, 0].map((w) => new Date(2024, 0, 7 + w).toLocaleDateString(activeIntlLocale(), { weekday: 'narrow' }));
  const now = new Date(), todayIso = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
  return (
    <div className="sp-cal" role="grid" aria-label={monthName(month)}>
      {heads.map((h, i) => <span key={'h' + i} className="sp-cal-head" aria-hidden="true">{h}</span>)}
      {cells.map((iso, i) => {
        if (!iso) return <span key={'e' + i} />;
        const recs = byDate[iso];
        const st = recs ? (recs.some((r) => r.status === 'late') ? 'late' : recs[0].status) : 'future';
        return (
          <button key={iso} type="button" className={'sp-cal-day is-' + st + (iso === todayIso ? ' is-now' : '') + (picked === iso ? ' is-picked' : '')} disabled={!recs} onClick={() => onPick(iso)}
            aria-label={niceDay(iso) + (iso === todayIso ? ' · ' + tr('today') : '') + (recs ? ' · ' + statusLabel(st) : '')} aria-pressed={picked === iso}>
            <span>{Number(iso.slice(8))}</span>
          </button>
        );
      })}
    </div>
  );
}

function DayRow({ d }) {
  return (
    <li className={'sp-day is-' + d.status}>
      <span className="sp-day-ico" aria-hidden="true">{(STATUS[d.status] || {}).icon}</span>
      <span className="sp-day-main">
        <b>{niceDay(d.date)}{d.shift > 1 ? ' · ' + tr('shift {n}', { n: d.shift }) : ''}</b>
        <small>
          {d.clockIn ? tr('In {time}', { time: d.clockIn }) : null}
          {d.clockIn && (d.clockOut ? ' · ' + tr('Out {time}', { time: d.clockOut }) : ' · ' + tr('not clocked out'))}
          {d.hours ? ' · ' + hoursText(d.hours) : ''}
          {!d.clockIn && d.holiday ? d.holiday : ''}
        </small>
        {d.autoClockedOut && <small className="sp-warn">{tr('Clocked out by the system: you forgot to clock out.')}</small>}
      </span>
      <span className={'sp-chip is-' + d.status}>{d.status === 'late' && d.minutesLate ? tr('Late {time}', { time: minutesText(d.minutesLate) }) : statusLabel(d.status)}</span>
    </li>
  );
}

function Attendance({ first, token, onAuth }) {
  const [month, setMonth] = useState(first.month);
  const [data, setData] = useState(first);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [picked, setPicked] = useState(null);
  useEffect(() => { if (month === first.month) setData(first); }, [first, month]);
  async function go(m) {
    setMonth(m); setPicked(null); setErr(null);
    if (m === first.month) { setData(first); return; }
    setBusy(true);
    try { setData(await staffCall('GET', '/attendance?month=' + m, undefined, token)); } catch (x) { if (x.status === 401) onAuth(); else setErr(x.message); }
    setBusy(false);
  }
  const t = data.totals;
  const shown = data.days.slice().reverse();
  const pickedDays = picked ? data.days.filter((d) => d.date === picked) : [];
  const thisMonth = new Date().toISOString().slice(0, 7);
  return (
    <section aria-label={tr('Attendance')}>
      <div className="sp-month">
        <button type="button" className="sp-month-btn" disabled={busy || month <= data.oldest || (data.hiredOn && month <= data.hiredOn.slice(0, 7))} onClick={() => go(addMonths(month, -1))} aria-label={tr('Month before')}>‹</button>
        <b>{monthName(month)}</b>
        <button type="button" className="sp-month-btn" disabled={busy || month >= thisMonth} onClick={() => go(addMonths(month, 1))} aria-label={tr('Month after')}>›</button>
      </div>
      {err && <p className="sp-error" role="alert">{err}</p>}
      <div className={'sp-tiles' + (busy ? ' is-busy' : '')}>
        <div className="sp-tile is-good"><b>{t.daysWorked}</b><span>{tr('days worked')}</span></div>
        <div className={'sp-tile' + (t.late ? ' is-warn' : '')}><b>{t.late}</b><span>{t.minutesLate ? tr('late · {time} in all', { time: minutesText(t.minutesLate) }) : tr('times late')}</span></div>
        <div className={'sp-tile' + (t.absent ? ' is-bad' : '')}><b>{t.absent}</b><span>{tr('absent')}</span></div>
        <div className="sp-tile"><b>{t.hours}</b><span>{tr('hours')}</span></div>
      </div>
      {(t.leave > 0 || t.holidays > 0 || t.autoClockedOut > 0) && (
        <p className="spg-small sp-also">
          {[t.leave ? tr('{n} days on leave', { n: t.leave }) : '', t.holidays ? tr('{n} public holidays', { n: t.holidays }) : '', t.autoClockedOut ? tr('{n} times clocked out by the system', { n: t.autoClockedOut }) : ''].filter(Boolean).join(' · ')}
        </p>
      )}
      <Calendar month={month} days={data.days} picked={picked} onPick={(d) => setPicked(picked === d ? null : d)} />
      <div className="sp-legend" aria-hidden="true">
        {['present', 'late', 'absent', 'off', 'leave', 'holiday'].map((s) => <span key={s}><i className={'is-' + s} />{statusLabel(s)}</span>)}
      </div>
      {pickedDays.length > 0 && <ul className="sp-days is-picked">{pickedDays.map((d) => <DayRow key={d.date + d.shift} d={d} />)}</ul>}
      <h2 className="sp-h2">{tr('Day by day')}</h2>
      {shown.length ? <ul className="sp-days">{shown.map((d) => <DayRow key={d.date + d.shift} d={d} />)}</ul> : <p className="spg-empty">{tr('Nothing in this month yet.')}</p>}
      <p className="spg-small">{tr('Something wrong, like a day you worked shown as absent? Tell your manager or HR: they can correct it.')}</p>
    </section>
  );
}

// ── leave ────────────────────────────────────────────────────────────────
function AskLeave({ types, token, onDone, onClose }) {
  const [f, setF] = useState({ leaveTypeId: types[0] ? types[0].id : '', startDate: '', endDate: '', reason: '' });
  const [pre, setPre] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const set = (k, v) => setF((o) => ({ ...o, [k]: v, ...(k === 'startDate' && (!o.endDate || o.endDate < v) ? { endDate: v } : {}) }));
  useEffect(() => {
    setPre(null);
    if (!f.leaveTypeId || !f.startDate || !f.endDate || f.endDate < f.startDate) return undefined;
    let live = true;
    staffCall('POST', '/leave/preview', { leaveTypeId: f.leaveTypeId, startDate: f.startDate, endDate: f.endDate }, token).then((p) => { if (live) setPre(p); }).catch(() => {});
    return () => { live = false; };
  }, [f.leaveTypeId, f.startDate, f.endDate, token]);
  async function send(e) {
    e.preventDefault();
    setBusy(true); setErr(null);
    try { await staffCall('POST', '/leave', f, token); onDone(); } catch (x) { setErr(x.message); setBusy(false); }
  }
  const today = new Date().toISOString().slice(0, 10);
  return (
    <form className="spg-card sp-ask" onSubmit={send}>
      <h2>{tr('Ask for leave')}</h2>
      <label className="sp-field"><span>{tr('Kind of leave')}</span>
        <select className="input" value={f.leaveTypeId} onChange={(e) => set('leaveTypeId', e.target.value)}>
          {types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      </label>
      <div className="sp-two">
        <label className="sp-field"><span>{tr('From')}</span><input className="input" type="date" min={today} value={f.startDate} onChange={(e) => set('startDate', e.target.value)} required /></label>
        <label className="sp-field"><span>{tr('To')}</span><input className="input" type="date" min={f.startDate || today} value={f.endDate} onChange={(e) => set('endDate', e.target.value)} required /></label>
      </div>
      {pre && <p className="spg-small sp-pre">{pre.days === 1 ? tr('1 working day') : tr('{n} working days', { n: pre.days })}{pre.wouldOwe ? ' · ' + tr('more than you have left: you would owe {n} day(s)', { n: pre.wouldOwe }) : ''}</p>}
      <label className="sp-field"><span>{tr('Why')}</span><textarea className="input" rows={2} maxLength={300} value={f.reason} onChange={(e) => set('reason', e.target.value)} placeholder={tr('A family event, a hospital visit…')} required /></label>
      {err && <p className="sp-error" role="alert">{err}</p>}
      <button type="submit" className="sp-big" disabled={busy || !f.startDate || !f.endDate || !f.reason.trim()}>{busy ? tr('Sending…') : tr('Send for approval')}</button>
      <button type="button" className="sp-link" onClick={onClose}>{tr('Cancel')}</button>
    </form>
  );
}

function Leave({ leave, token, onChanged, say }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(null);
  async function callOff(r) {
    if (!window.confirm(tr('Call off this leave request?'))) return;
    setBusy(r.id);
    try { await staffCall('POST', '/leave/' + r.id + '/cancel', {}, token); say(tr('Leave request called off.')); await onChanged(); } catch (x) { say(x.message); }
    setBusy(null);
  }
  return (
    <section aria-label={tr('Leave')}>
      <h2 className="sp-h2">{tr('Leave left in {year}', { year: leave.year })}</h2>
      {leave.balances.length ? (
        <div className="sp-bal">
          {leave.balances.map((b) => (
            <div key={b.typeId} className="sp-bal-one">
              <b>{b.paid ? b.left : '—'}</b>
              <span>{b.name}</span>
              <small>{b.paid ? tr('of {n} days', { n: b.entitled }) : tr('unpaid, as needed')}{b.pending ? ' · ' + tr('{n} waiting', { n: b.pending }) : ''}</small>
            </div>
          ))}
        </div>
      ) : <p className="spg-empty">{tr('HR has not set your leave for this year yet.')}</p>}
      {asking
        ? <AskLeave types={leave.types} token={token} onClose={() => setAsking(false)} onDone={async () => { setAsking(false); say(tr('Sent. Your manager will approve it.')); await onChanged(); }} />
        : <button type="button" className="sp-big is-outline" onClick={() => setAsking(true)}>🌴 {tr('Ask for leave')}</button>}
      <h2 className="sp-h2">{tr('Your requests')}</h2>
      {leave.requests.length ? (
        <ul className="spg-list">
          {leave.requests.map((r) => (
            <li key={r.id} className={'sp-req is-' + r.status}>
              <span className="sp-req-main">
                <b>{r.typeName}</b>
                <small>{niceDay(r.startDate)}{r.endDate !== r.startDate ? ' → ' + niceDay(r.endDate) : ''} · {r.days === 1 ? tr('1 day') : tr('{n} days', { n: r.days })}</small>
                {r.decisionNote && <small>“{r.decisionNote}”</small>}
              </span>
              <span className="sp-req-foot">
                <span className={'sp-chip is-' + r.status}>{(LEAVE_STATUS[r.status] || (() => r.status))()}</span>
                {r.status === 'pending' && <button type="button" className="sp-link" disabled={busy === r.id} onClick={() => callOff(r)}>{tr('Call off')}</button>}
              </span>
            </li>
          ))}
        </ul>
      ) : <p className="spg-empty">{tr('No leave asked for yet.')}</p>}
    </section>
  );
}

// ── pay ──────────────────────────────────────────────────────────────────
// One payslip, laid out as a payslip: what was paid, what was taken off,
// what they took home. "Print or save as PDF" prints this alone.
function Payslip({ slip, person, onClose }) {
  const overtime = slip.overtimePay || 0;
  const extras = (slip.transportPay || 0) + (slip.commPay || 0) + (slip.skillPay || 0);
  const share = slip.salesSharePay || 0;
  const basic = slip.basicPay || Math.max(0, slip.grossPay - (slip.allowancePay || 0) - overtime - share - extras);
  const paid = slip.paidDays != null ? slip.paidDays : slip.daysWorked;
  // Shifts from the shift board, paid at their own amounts; the other days at the daily rate.
  const shiftPay = slip.payBasis === 'salary' ? 0 : slip.shiftPay || 0;
  const shiftCount = (slip.shiftLines || []).length;
  const dayPart = Math.round((basic - shiftPay) * 100) / 100;
  const earn = [
    shiftPay ? [shiftCount === 1 ? tr('1 shift worked') : tr('{n} shifts worked', { n: shiftCount }), shiftPay] : null,
    slip.payBasis === 'salary' || !shiftPay || dayPart > 0 ? [slip.payBasis === 'salary'
      ? tr('Basic salary') + (slip.workingDays ? ' · ' + tr('{n} of {m} working days', { n: paid, m: slip.workingDays }) : '')
      : tr('Pay for {n} days', { n: Math.max(0, paid - shiftCount) }) + (slip.dailyRate ? ' × ' + money(slip.dailyRate) : ''), shiftPay ? dayPart : basic] : null,
    slip.allowancePay ? [tr('Allowance'), slip.allowancePay] : null,
    slip.transportPay ? [tr('Transport allowance'), slip.transportPay] : null,
    slip.commPay ? [tr('Communication allowance'), slip.commPay] : null,
    slip.skillPay ? [tr('Skill allowance'), slip.skillPay] : null,
    overtime ? [tr('Overtime ({h} h)', { h: slip.overtimeHours }), overtime] : null,
    // A share of a restaurant's sales (payroll salesShares): each with its percent of what it was taken of.
    ...(slip.salesShares || []).filter((x) => x.amount > 0).map((x) => [tr('{percent}% of {name} sales ({base})', { percent: x.percent, name: x.name, base: money(x.base) }), x.amount])
  ].filter(Boolean);
  const adjusted = slip.bonusDays || slip.daysAdded || slip.lateDays;
  const take = [
    [tr('SSNIT (your part)'), slip.ssnitEmployee],
    slip.payeByCompany ? null : [tr('PAYE income tax'), slip.payeTax],
    slip.advanceDeduction ? [tr('Salary advance repaid'), slip.advanceDeduction] : null
  ].filter((r) => r && r[1] > 0);
  const takenOff = take.reduce((n, r) => n + r[1], 0);
  return (
    <section className="sp-slip-wrap" aria-label={tr('Payslip')}>
      <div className="sp-slip-bar no-print">
        <button type="button" className="sp-link" onClick={onClose}>‹ {tr('Back')}</button>
        <button type="button" className="sp-big sp-slip-print" onClick={() => window.print()}>🖨 {tr('Print or save as PDF')}</button>
      </div>
      <article className="sp-slip">
        <header className="sp-slip-head">
          <img src="/logo.png" alt="" />
          <span><b>{slip.company || person.company}</b><small>{tr('Payslip')} · {slip.runNo}</small></span>
        </header>
        <div className="sp-slip-period">
          <b>{periodText(slip.periodStart, slip.periodEnd)}</b>
          <span className={'sp-chip is-' + (slip.status === 'paid' ? 'approved' : 'pending')}>{slip.status === 'paid' ? tr('Paid on {date}', { date: fullDate(slip.payDate) }) : tr('To be paid on {date}', { date: fullDate(slip.payDate) })}</span>
        </div>
        <dl className="sp-slip-who">
          {[[tr('Name'), person.name], [tr('Staff number'), person.code], [tr('Position'), person.position], [tr('Department'), person.department], [tr('SSNIT number'), person.ssnitNumber], [tr('TIN'), person.tin], [tr('Period'), niceDay(slip.periodStart) + ' – ' + niceDay(slip.periodEnd)]]
            .filter(([, v]) => v).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
        </dl>
        <table className="sp-slip-table">
          <thead><tr><th>{tr('Paid')}</th><th className="is-num">{tr('Amount')}</th></tr></thead>
          <tbody>
            {earn.map(([k, v]) => <tr key={k}><td>{k}</td><td className="is-num">{money(v)}</td></tr>)}
            {adjusted ? <tr className="is-note"><td colSpan={2}>{[tr('{n} days in', { n: slip.daysWorked }), slip.bonusDays ? tr('{n} bonus days', { n: slip.bonusDays }) : '', slip.daysAdded ? tr('{n} days added', { n: slip.daysAdded }) : '', slip.lateDays ? tr('{n} days off for lateness', { n: slip.lateDays }) : ''].filter(Boolean).join(' · ')}</td></tr> : null}
            {slip.holidaysPaid > 0 && <tr className="is-note"><td colSpan={2}>{slip.holidaysPaid === 1 ? tr('Includes 1 public holiday') : tr('Includes {n} public holidays', { n: slip.holidaysPaid })}</td></tr>}
            {slip.unpaidDays && slip.unpaidDays.length > 0 && !slip.daysEdited && !slip.amountsEdited && (
              <tr className="is-note"><td colSpan={2}>{tr('Working days not paid (no attendance): {days}', { days: slip.unpaidDays.map(niceDay).join(', ') })}</td></tr>
            )}
          </tbody>
          <tfoot><tr><td>{tr('Gross pay')}</td><td className="is-num">{money(slip.grossPay)}</td></tr></tfoot>
        </table>
        <table className="sp-slip-table">
          <thead><tr><th>{tr('Taken off')}</th><th className="is-num">{tr('Amount')}</th></tr></thead>
          <tbody>
            {take.length ? take.map(([k, v]) => <tr key={k}><td>{k}</td><td className="is-num">− {money(v)}</td></tr>) : <tr><td colSpan={2} className="sp-slip-none">{tr('Nothing')}</td></tr>}
          </tbody>
          <tfoot><tr><td>{tr('Total taken off')}</td><td className="is-num">− {money(takenOff)}</td></tr></tfoot>
        </table>
        <div className="sp-slip-net"><span>{tr('Take-home pay')}</span><b>{money(slip.netPay)}</b></div>
        <ul className="sp-slip-notes">
          {slip.payeByCompany && slip.payeTax > 0 && <li>{tr('Your PAYE of {amount} is paid by the company, not taken from your pay.', { amount: money(slip.payeTax) })}</li>}
          {slip.ssnitEmployer > 0 && <li>{tr('The company also paid {amount} SSNIT for you.', { amount: money(slip.ssnitEmployer) })}</li>}
          <li>{tr('Something wrong on this payslip? Tell HR or payroll.')}</li>
        </ul>
      </article>
    </section>
  );
}

function Pay({ token, onAuth }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const [open, setOpen] = useState(null);
  useEffect(() => {
    let live = true;
    staffCall('GET', '/payslips', undefined, token).then((x) => { if (live) setD(x); }).catch((x) => { if (!live) return; if (x.status === 401) onAuth(); else setErr(x.message); });
    return () => { live = false; };
  }, [token, onAuth]);
  if (err) return <p className="sp-error" role="alert">{err}</p>;
  if (!d) return <p className="spg-empty">{tr('Loading…')}</p>;
  if (d.shared) {
    return (
      <section aria-label={tr('Payslips')}>
        <div className="spg-card sp-pay-shared">
          <b>🔒 {tr('Payslips are not shown on a shared number')}</b>
          <p>{tr('This phone number is on more than one person’s staff record, so anyone signing in with it could see the other person’s pay. Ask HR to put your own phone number on your record, then sign in with it to see your payslips.')}</p>
        </div>
      </section>
    );
  }
  const slip = open !== null ? d.payslips[open] : null;
  if (slip) return <Payslip slip={slip} person={d.person} onClose={() => setOpen(null)} />;
  const year = String(new Date().getFullYear());
  const thisYear = d.payslips.filter((x) => (x.payDate || x.periodEnd).slice(0, 4) === year);
  const yearNet = thisYear.reduce((n, x) => n + x.netPay, 0);
  const last = d.payslips[0];
  return (
    <section aria-label={tr('Payslips')}>
      {last ? (
        <>
          <button type="button" className="spg-card sp-pay-last" onClick={() => setOpen(0)}>
            <small>{tr('Latest take-home pay')} · {periodText(last.periodStart, last.periodEnd)}</small>
            <b>{money(last.netPay)}</b>
            <span>{last.status === 'paid' ? tr('Paid on {date}', { date: fullDate(last.payDate) }) : tr('To be paid on {date}', { date: fullDate(last.payDate) })} · {tr('of {gross} gross', { gross: money(last.grossPay) })}</span>
            <em>{tr('Open the payslip')} ›</em>
          </button>
          {thisYear.length > 0 && <p className="spg-small sp-pay-year">{thisYear.length === 1 ? tr('{year}: {amount} take-home on 1 payslip', { year, amount: money(yearNet) }) : tr('{year}: {amount} take-home on {n} payslips', { year, amount: money(yearNet), n: thisYear.length })}</p>}
          <h2 className="sp-h2">{tr('All your payslips')}</h2>
          <ul className="spg-list">
            {d.payslips.map((x, i) => (
              <li key={x.id}>
                <button type="button" className="sp-pay-row" onClick={() => setOpen(i)}>
                  <span className="sp-req-main"><b>{periodText(x.periodStart, x.periodEnd)}</b><small>{x.status === 'paid' ? tr('Paid on {date}', { date: niceDay(x.payDate) }) : tr('To be paid on {date}', { date: niceDay(x.payDate) })} · {x.runNo}</small></span>
                  <span className="sp-pay-amt">{money(x.netPay)}</span>
                  <span aria-hidden="true">›</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : <p className="spg-empty">{tr('No payslips yet. Yours show here once payroll approves a pay run.')}</p>}
      <p className="spg-small">{tr('Payslips of the last two years. Pay runs still being checked by payroll show once they are approved.')}</p>
    </section>
  );
}

// ── work, and who they are ───────────────────────────────────────────────
// The Shifts tab: the restaurant's shift board (backend shiftBoard.service.js).
// Their shifts to come and what they pay, this month's so far, and the
// places they may pick from: a place taken is theirs, and gone for
// everyone else. A shift they picked goes back until the hours before it
// that the restaurant allows; one management gave them, only management
// changes.
function Shifts({ token, onAuth, say }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(null);
  const load = useCallback(() => staffCall('GET', '/shifts', undefined, token).then(setD).catch((x) => { if (x.status === 401) onAuth(); else setErr(x.message); }), [token, onAuth]);
  useEffect(() => { load(); }, [load]);
  async function act(path, id, done) {
    setBusy(id); setErr(null);
    try { setD(await staffCall('POST', '/shifts/' + id + path, {}, token)); say(done); } catch (x) { if (x.status === 401) onAuth(); else { setErr(x.message); load(); } }
    setBusy(null);
  }
  if (!d) return err ? <p className="sp-error" role="alert">{err}</p> : <p className="spg-empty">{tr('Loading…')}</p>;
  if (!d.board) return <section aria-label={tr('Shifts')}><p className="spg-empty">{tr('Your restaurant has no shift board yet. Your manager tells you your shifts.')}</p></section>;
  const days = [];
  d.open.forEach((g) => { const last = days[days.length - 1]; if (last && last.day === g.day) last.items.push(g); else days.push({ day: g.day, items: [g] }); });
  return (
    <section aria-label={tr('Shifts')} className="sp-shifts">
      <div className="sp-shift-sum">
        <div><b>{money(d.month.pay)}</b><small>{d.month.shifts === 1 ? tr('1 shift worked this month') : tr('{n} shifts worked this month', { n: d.month.shifts })}</small></div>
        <div><b>{money(d.upcomingPay)}</b><small>{d.mine.length === 1 ? tr('1 shift coming up') : tr('{n} shifts coming up', { n: d.mine.length })}</small></div>
      </div>
      {d.month.missed > 0 && <p className="sp-error">{d.month.missed === 1 ? tr('1 shift this month was missed: no clock-in, so it is not paid.') : tr('{n} shifts this month were missed: no clock-in, so they are not paid.', { n: d.month.missed })}</p>}
      {err && <p className="sp-error" role="alert">{err}</p>}

      <h2 className="sp-h2">{tr('My shifts')}</h2>
      {d.mine.length ? (
        <ul className="spg-list">
          {d.mine.map((x) => (
            <li key={x.id} className="sp-shift is-mine">
              <span className="sp-shift-day"><b>{niceDay(x.day)}</b><small>{x.starts}–{x.ends}</small></span>
              <span className="sp-shift-main"><b>{x.name}</b><small>{money(x.pay)}{x.role ? ' · ' + x.role : ''} · {x.takenBy === 'manager' ? tr('set by your manager') : tr('you picked it')}</small></span>
              {x.canGiveBack && <button type="button" className="sp-shift-btn is-back" disabled={busy === x.id} onClick={() => { if (window.confirm(tr('Give back {name} on {day}? Someone else can then take it.', { name: x.name, day: niceDay(x.day) }))) act('/give-back', x.id, tr('Given back.')); }}>{tr('Give back')}</button>}
            </li>
          ))}
        </ul>
      ) : <p className="spg-empty">{tr('No shifts yet. Pick some below.')}</p>}

      <h2 className="sp-h2">{tr('Pick your shifts')}</h2>
      <p className="spg-small">{d.pickFrom > d.today
        ? tr('Your manager sets the shifts until {date}. From then on, pick the days and shifts you want to work. A shift you take is yours: nobody else can take it.', { date: longDay(d.pickFrom) })
        : tr('Pick the days and shifts you want to work, up to {date}. A shift you take is yours: nobody else can take it. Each shift pays what it says, for that day.', { date: longDay(d.until) })}</p>
      {!days.length ? <p className="spg-empty">{tr('Nothing open to pick yet.')}</p> : days.map((g) => (
        <div key={g.day} className="sp-shift-dayblock">
          <h3>{longDay(g.day)}</h3>
          <ul className="spg-list">
            {g.items.map((x) => {
              const mine = !!x.mineSlotId;
              const full = !mine && !x.free;
              return (
                <li key={x.key} className={'sp-shift' + (mine ? ' is-mine' : '') + (full ? ' is-full' : '')}>
                  <span className="sp-shift-day"><b>{x.starts}–{x.ends}</b><small>{hoursText(x.hours)}</small></span>
                  <span className="sp-shift-main"><b>{x.name}</b><small>{money(x.pay)}{x.role ? ' · ' + x.role : ''} · {mine ? tr('yours') : x.free ? (x.free === 1 ? tr('1 place left') : tr('{n} places left', { n: x.free })) : tr('taken')}</small></span>
                  {mine ? <span className="sp-shift-tag">✓ {tr('Yours')}</span>
                    : full ? <span className="sp-shift-tag is-full">{tr('Full')}</span>
                    : <button type="button" className="sp-shift-btn" disabled={!!busy} onClick={() => act('/pick', x.freeSlotId, tr('{name} on {day} is yours.', { name: x.name, day: niceDay(x.day) }))}>{busy === x.freeSlotId ? tr('Taking…') : tr('Take it')}</button>}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </section>
  );
}

function Work({ work }) {
  return (
    <section aria-label={tr('Work')}>
      <h2 className="sp-h2">{tr('Work orders you are on')}</h2>
      {work.orders.length ? (
        <ul className="spg-list">
          {work.orders.map((w) => (
            <li key={w.id} className="sp-wo">
              <span className="sp-wo-no">{w.number}</span>
              <span className="sp-req-main"><b>{w.title}</b><small>{((w.board === 'marketing' && MK_WO_STATUS[w.status]) || WO_STATUS[w.status] || (() => w.status))()}{w.due ? ' · ' + tr('due {date}', { date: niceDay(w.due) }) : ''}{w.manages ? ' · ' + tr('you manage it') : ''}</small></span>
            </li>
          ))}
        </ul>
      ) : <p className="spg-empty">{tr('No open work orders with your name on them.')}</p>}
      {work.maintenanceJobs > 0 && (
        <a className="spg-card sp-jobs" href="/myjobs">
          <span aria-hidden="true">🛠️</span>
          <span><b>{work.maintenanceJobs === 1 ? tr('1 maintenance job for you') : tr('{n} maintenance jobs for you', { n: work.maintenanceJobs })}</b><small>{tr('Open My Jobs to work on them')}</small></span>
          <span aria-hidden="true">›</span>
        </a>
      )}
    </section>
  );
}

function Me({ me, others, onSwitch, onSignOut }) {
  const shift = me.shift.start ? me.shift.start + (me.shift.end ? '–' + me.shift.end : '') + (me.shift.name ? ' (' + me.shift.name + ')' : '') : '';
  const facts = [
    [tr('Staff number'), me.code],
    [tr('Position'), me.position],
    [tr('Department'), me.department],
    [tr('Company'), me.company],
    [tr('Manager'), me.manager],
    [tr('Started on'), me.hiredOn ? fullDate(me.hiredOn) : ''],
    [tr('Shift'), shift + (me.shift.second ? ' · ' + tr('second shift from {time}', { time: me.shift.second }) : '')],
    [tr('Work week'), me.workDays && WORK_WEEK[me.workDays] ? WORK_WEEK[me.workDays]() : tr('Monday to Saturday')],
    [tr('Phone'), me.phone]
  ].filter(([, v]) => v);
  return (
    <section aria-label={tr('Me')}>
      <dl className="spg-card spg-facts">
        {facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
      </dl>
      <p className="spg-small">{tr('Something wrong or out of date? Tell HR: they keep your record.')}</p>
      {others.map((p) => <button key={p.id} type="button" className="sp-big is-outline" onClick={() => onSwitch(p.id)}>{tr('Switch to {name}', { name: p.name })}</button>)}
      <button type="button" className="sp-big is-outline is-quiet" onClick={onSignOut}>{tr('Sign out of this phone')}</button>
    </section>
  );
}

// ── the page ─────────────────────────────────────────────────────────────
export default function StaffPage() {
  const [token, setToken] = useState(() => readStore(TOKEN_KEY));
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);
  const [notice, setNotice] = useState(null);
  const [tab, setTab] = useState('attendance');
  const [toast, setToast] = useState(null);
  const [busy, setBusy] = useState(false);

  const ended = useCallback((why) => { writeStore(TOKEN_KEY, null); setToken(null); setData(null); setNotice(why || null); }, []);
  const load = useCallback(async () => {
    if (!token) return;
    try { setData(await staffCall('GET', '/me', undefined, token)); setErr(null); } catch (x) { if (x.status === 401) ended(tr('You were signed out. Sign in again with your phone number.')); else setErr(x.message); }
  }, [token, ended]);
  useEffect(() => {
    load();
    const t = setInterval(load, REFRESH_MS);
    const back = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', back);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', back); };
  }, [load]);
  useEffect(() => { document.title = tr('My Info') + ' · Bamboo'; }, []);

  const signedOutHere = useCallback(() => ended(tr('You were signed out. Sign in again with your phone number.')), [ended]);
  function say(t) { setToast(t); setTimeout(() => setToast(null), 3500); }
  async function choose(id) {
    setBusy(true); setErr(null);
    try { await staffCall('POST', '/choose', { employeeId: id }, token); setData(null); await load(); setTab('attendance'); } catch (x) { setErr(x.message); }
    setBusy(false);
  }
  async function signOut() {
    try { await staffCall('POST', '/sign-out', {}, token); } catch { /* signed out here either way */ }
    ended(null);
  }

  if (!token) return <SignIn notice={notice} onSignedIn={(t) => { setNotice(null); setToken(t); }} />;
  if (!data) {
    return (
      <div className="sp-page sp-wait">
        {err ? <div className="sp-box"><p className="sp-error" role="alert">{err}</p><button type="button" className="sp-big" onClick={load}>{tr('Try again')}</button></div> : <p>{tr('Loading…')}</p>}
      </div>
    );
  }
  if (data.choose) return <Choose people={data.choose} onChoose={choose} onSignOut={signOut} busy={busy} err={err} />;

  const today = data.today;
  const s = today.shifts[today.shifts.length - 1];
  const todayDay = data.attendance.days.find((d) => d.date === today.date);
  const tabs = [['attendance', tr('Attendance')], ['shifts', tr('Shifts')], ['leave', tr('Leave')], ['work', tr('Work')], ['pay', tr('Pay')], ['me', tr('Me')]];
  return (
    <div className="sp-page">
      <header className="sp-bar">
        <span className="sp-brand"><img src="/icon-192.png" alt="" width="28" height="28" /> {tr('My Info')}</span>
        <button type="button" className="sp-icon-btn" onClick={load} aria-label={tr('Refresh')} title={tr('Refresh')}>⟳</button>
      </header>
      <main className="sp-main">
        <div className="sp-hello">
          <h1>{greeting(data.me.firstName || data.me.name)}</h1>
          <p>{longDay(today.date)}{data.me.position ? ' · ' + data.me.position : ''}</p>
        </div>
        <div className={'sp-today is-' + (s ? s.status : todayDay ? todayDay.status : 'today')}>
          <span className="sp-today-ico" aria-hidden="true">{s ? (s.clockOut ? '🏁' : '🟢') : todayDay && todayDay.status === 'off' ? '😌' : todayDay && (todayDay.status === 'leave' || todayDay.status === 'holiday') ? (STATUS[todayDay.status] || {}).icon : '🕗'}</span>
          <span>
            <b>{s ? (s.clockOut ? tr('Today: in {in}, out {out}', { in: s.clockIn, out: s.clockOut }) : tr('Today: clocked in at {time}', { time: s.clockIn })) : todayDay && todayDay.status !== 'today' && todayDay.status !== 'absent' ? statusLabel(todayDay.status) : tr('Not clocked in yet today')}</b>
            <small>{s ? (s.status === 'late' ? tr('Marked late') : tr('On time')) + (s.hours ? ' · ' + hoursText(s.hours) : '') : data.me.shift.start ? tr('Your shift starts at {time}', { time: data.me.shift.start }) : tr('Clock in at the kiosk when you arrive.')}</small>
          </span>
        </div>
        {err && <p className="sp-error" role="alert">{err}</p>}
        <nav className="sp-tabs" role="tablist" aria-label={tr('Your page')}>
          {tabs.map(([k, label]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'is-on' : ''} onClick={() => setTab(k)}>{label}</button>)}
        </nav>
        {tab === 'attendance' && <Attendance first={data.attendance} token={token} onAuth={() => ended(tr('You were signed out. Sign in again with your phone number.'))} />}
        {tab === 'shifts' && <Shifts token={token} onAuth={signedOutHere} say={say} />}
        {tab === 'leave' && <Leave leave={data.leave} token={token} onChanged={load} say={say} />}
        {tab === 'work' && <Work work={data.work} />}
        {tab === 'pay' && <Pay token={token} onAuth={signedOutHere} />}
        {tab === 'me' && <Me me={data.me} others={data.others} onSwitch={choose} onSignOut={signOut} />}
      </main>
      {toast && <div className="sp-toast" role="status">{toast}</div>}
    </div>
  );
}
