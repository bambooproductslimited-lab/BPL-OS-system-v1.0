import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../api/client';
import Photo from '../components/Photo';
import PeoplePicker from '../components/PeoplePicker';
import { fmtDate } from '../components/DashKit';
import { activeIntlLocale, tr } from '../lib/i18n.jsx';
import './AttendanceRegisterPage.css';

// A supervisor's attendance register (backend attendanceRegister.service.js):
// the factory's P / A / H sheet, kept in the OS. The supervisor (a keeper)
// enters each day; HR sees it beside the kiosk clock-ins, every day the two
// disagree, and records what they found. Keepers never see the kiosk here,
// so the register stays the supervisor's own count.

function readPref(key, fallback) { try { return localStorage.getItem(key) || fallback; } catch { return fallback; } }
function writePref(key, value) { try { localStorage.setItem(key, value); } catch { /* remembered for this visit only */ } }
function today() { return new Date().toISOString().slice(0, 10); }
function addDays(d, n) { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); }
function monthOf(d) { return d.slice(0, 7); }
function shiftMonth(m, n) { const x = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + n, 1)); return x.toISOString().slice(0, 7); }
function monthName(m) { return new Date(m + '-01T00:00:00Z').toLocaleDateString(activeIntlLocale(), { month: 'long', year: 'numeric', timeZone: 'UTC' }); }
function dayShort(d) { return new Date(d + 'T00:00:00Z').toLocaleDateString(activeIntlLocale(), { weekday: 'short', timeZone: 'UTC' }); }
function dayLong(d) { return new Date(d + 'T00:00:00Z').toLocaleDateString(activeIntlLocale(), { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }); }

const MARKS = ['P', 'A', 'H', 'L', 'O'];
function markName(m) {
  return { P: tr('Present'), A: tr('Absent'), H: tr('Holiday'), L: tr('On leave'), O: tr('Off (rest day)') }[m] || '';
}
// What each disagreement may mean, in words for the person looking into it.
function kindText(kind) {
  return {
    absent_but_clocked: tr('Absent on the register, but clocked in at the kiosk'),
    present_no_clock: tr('Present on the register, but no clock-in at the kiosk'),
    clocked_not_marked: tr('Clocked in at the kiosk, but not on the register'),
    holiday_but_clocked: tr('Holiday on the register, but clocked in'),
    leave_but_present: tr('On approved leave, yet present or clocked in'),
    leave_not_in_os: tr('On leave on the register, but no approved leave in the OS'),
    off_but_clocked: tr('Off on the register, but clocked in')
  }[kind] || kind;
}
function kindHint(kind) {
  return {
    absent_but_clocked: tr('Someone may have clocked in for them, or the register was filled before they arrived.'),
    present_no_clock: tr('They may have forgotten to clock in, the kiosk may have been down, or the register is wrong.'),
    clocked_not_marked: tr('The supervisor may have missed them.'),
    holiday_but_clocked: tr('Did they work the holiday? It may be overtime.'),
    leave_but_present: tr('The leave may need cancelling, or the days given back.'),
    leave_not_in_os: tr('The leave may need recording in the OS.'),
    off_but_clocked: tr('Did they work their rest day? It may be overtime.')
  }[kind] || '';
}
function shiftFrom(f) {
  return { rota: tr('the restaurant rota'), board: tr('the shift board'), shift: tr('their shift'), record: tr('the times on their record') }[f] || '';
}
function outcomeName(o) {
  return { register_right: tr('The register is right'), kiosk_right: tr('The kiosk is right'), other: tr('Something else') }[o] || o;
}
function kioskText(k, leave) {
  if (k && k.source === 'register') return k.in ? tr('Clocked from the register, {from}–{to}', { from: k.in, to: k.out }) : tr('Marked present from the register');
  if (leave && !(k && k.came)) return tr('On approved leave');
  if (!k || !k.came) return tr('No clock-in');
  return k.in ? tr('Clocked in {time}', { time: k.in }) : tr('Present (recorded by hand)');
}

// ── The register's setup (HR) ────────────────────────────────────────
function RegisterDialog({ value, employees, departments, onClose, onSaved, onRemoved }) {
  const [name, setName] = useState(value ? value.name : tr('Factory workers'));
  const [memberIds, setMemberIds] = useState(value ? value.memberIds : []);
  const [keeperIds, setKeeperIds] = useState(value ? value.keeperIds : []);
  const [dept, setDept] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  function addGroup(id) {
    setDept('');
    if (!id) return;
    const add = employees.filter((e) => e.departmentId === id).map((e) => e.id);
    setMemberIds((v) => v.concat(add.filter((x) => !v.includes(x))));
  }
  async function save() {
    setBusy(true); setErr(null);
    try {
      const body = { name, memberIds, keeperIds };
      const r = value ? await api.put('/attendance-register/' + value.id, body) : await api.post('/attendance-register', body);
      onSaved(r.id);
    } catch (e) { setErr(e.message); setBusy(false); }
  }
  async function removeIt() {
    if (!window.confirm(tr('Remove this register and every mark on it? This cannot be undone.'))) return;
    setBusy(true);
    try { await api.del('/attendance-register/' + value.id); onRemoved(); } catch (e) { setErr(e.message); setBusy(false); }
  }
  return createPortal(
    <div className="dialog-backdrop" onClick={busy ? undefined : onClose}>
      <div className="dialog arg-dialog" role="dialog" aria-modal="true" aria-labelledby="arg-reg-h" onClick={(e) => e.stopPropagation()}>
        <h2 id="arg-reg-h">{value ? tr('Change the register') : tr('Start a register')}</h2>
        <label className="arg-field"><span>{tr('Name')}</span><input className="input" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} /></label>
        <div className="arg-field">
          <span>{tr('Who keeps it')}</span>
          <small className="dk-muted">{tr('They enter the marks each day. They do not see the kiosk on the register.')}</small>
          <PeoplePicker employees={employees} value={keeperIds} onChange={setKeeperIds} emptyText={tr('Nobody yet')} placeholder={tr('Type the supervisor’s name…')} />
        </div>
        <div className="arg-field">
          <span>{tr('People on the register')} <b className="arg-count">{memberIds.length}</b></span>
          <select className="input" value={dept} onChange={(e) => addGroup(e.target.value)} aria-label={tr('Add a whole group')}>
            <option value="">{tr('Add a whole group…')}</option>
            {departments.map((d) => <option key={d.id} value={d.id}>{d.name}{d.companyName ? ' · ' + d.companyName : ''}</option>)}
          </select>
          <PeoplePicker employees={employees} value={memberIds} onChange={setMemberIds} emptyText={tr('Nobody yet')} />
        </div>
        {err && <div className="error-banner" role="alert">{err}</div>}
        <div className="dialog-actions">
          {value && <button type="button" className="arg-link is-bad" disabled={busy} onClick={removeIt}>{tr('Remove the register')}</button>}
          <span className="arg-fill" />
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>{tr('Cancel')}</button>
          <button type="button" className="btn btn-primary" disabled={busy || !name.trim() || !keeperIds.length} onClick={save}>{busy ? tr('Saving…') : tr('Save')}</button>
        </div>
      </div>
    </div>,
    document.body
  );
}

// ── Bringing in the old Google Sheet (HR) ────────────────────────────
function ImportDialog({ reg, onClose, onDone }) {
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [done, setDone] = useState(null);
  function form(f) { const fd = new FormData(); fd.append('file', f); return fd; }
  async function pick(f) {
    setFile(f); setPreview(null); setErr(null);
    if (!f) return;
    setBusy(true);
    try { setPreview(await api.upload('/attendance-register/' + reg.id + '/import/preview', form(f))); } catch (e) { setErr(e.message); } finally { setBusy(false); }
  }
  async function go() {
    setBusy(true); setErr(null);
    try { setDone(await api.upload('/attendance-register/' + reg.id + '/import', form(file))); } catch (e) { setErr(e.message); } finally { setBusy(false); }
  }
  return createPortal(
    <div className="dialog-backdrop" onClick={busy ? undefined : onClose}>
      <div className="dialog arg-dialog" role="dialog" aria-modal="true" aria-labelledby="arg-imp-h" onClick={(e) => e.stopPropagation()}>
        <h2 id="arg-imp-h">{tr('Bring in the old sheet')}</h2>
        {done ? (
          <>
            <p className="arg-done">✅ {tr('{n} marks brought in for {people} people.', { n: done.added, people: done.people })}</p>
            <div className="dialog-actions"><button type="button" className="btn btn-primary" onClick={onDone}>{tr('Done')}</button></div>
          </>
        ) : (
          <>
            <ol className="arg-how">
              <li>{tr('In Google Sheets: File → Download → Microsoft Excel (.xlsx).')}</li>
              <li>{tr('Choose that file here. Every month tab with NAME, ID and a column a day is read.')}</li>
              <li>{tr('People are found by their ID (employee code), else by their full name. A day already on the register keeps what is there.')}</li>
            </ol>
            <input type="file" accept=".xlsx" disabled={busy} onChange={(e) => pick(e.target.files[0] || null)} />
            {busy && !preview && <p className="dk-muted">{tr('Reading the workbook…')}</p>}
            {preview && (
              <div className="arg-preview">
                <div className="arg-preview-nums">
                  <span><b>{preview.toAdd}</b>{tr('marks to bring in')}</span>
                  <span><b>{preview.people}</b>{tr('people found')}</span>
                  <span><b>{preview.newPeople}</b>{tr('new on the register')}</span>
                  <span><b>{preview.same + preview.kept}</b>{tr('days already there (kept)')}</span>
                </div>
                {preview.from && <p className="dk-muted">{tr('From {from} to {to}, from {n} month tabs.', { from: fmtDate(preview.from), to: fmtDate(preview.to), n: preview.tabs.length })}</p>}
                {preview.unmatched.length > 0 && (
                  <div className="arg-unmatched">
                    <b>{tr('Not found in the directory ({n}), left out:', { n: preview.unmatched.length })}</b>
                    <ul>{preview.unmatched.slice(0, 12).map((u) => <li key={u.code + u.name}>{u.name}{u.code ? ' · ' + u.code : ''} <span className="dk-muted">({tr('{n} marks', { n: u.marks })})</span></li>)}</ul>
                    <small className="dk-muted">{tr('Give them their ID as the employee code in the directory, then bring the sheet in again: nothing is added twice.')}</small>
                  </div>
                )}
              </div>
            )}
            {err && <div className="error-banner" role="alert">{err}</div>}
            <div className="dialog-actions">
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>{tr('Cancel')}</button>
              <button type="button" className="btn btn-primary" disabled={busy || !preview || !preview.toAdd} onClick={go}>{busy && preview ? tr('Bringing in…') : tr('Bring them in')}</button>
            </div>
          </>
        )}
      </div>
    </div>,
    document.body
  );
}

// ── Looking into a disagreement (HR) ─────────────────────────────────
function CheckDialog({ reg, issue, onClose, onSaved }) {
  const [outcome, setOutcome] = useState(issue.checked ? issue.checked.outcome : '');
  const [note, setNote] = useState(issue.checked ? issue.checked.note : '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  async function save(reopen) {
    setBusy(true); setErr(null);
    try {
      await api.post('/attendance-register/' + reg.id + '/check', { employeeId: issue.employeeId, date: issue.date, kind: issue.kind, outcome: reopen ? null : outcome, note });
      onSaved();
    } catch (e) { setErr(e.message); setBusy(false); }
  }
  return createPortal(
    <div className="dialog-backdrop" onClick={busy ? undefined : onClose}>
      <div className="dialog arg-dialog" role="dialog" aria-modal="true" aria-labelledby="arg-chk-h" onClick={(e) => e.stopPropagation()}>
        <h2 id="arg-chk-h">{issue.name} · {dayLong(issue.date)}</h2>
        <p className={'arg-kind is-' + issue.tone}>{kindText(issue.kind)}</p>
        <div className="arg-vs">
          <div><small>{tr('Register')}</small><b>{issue.mark ? issue.mark + ' · ' + markName(issue.mark) : tr('Not marked')}</b></div>
          <div><small>{tr('Kiosk')}</small><b>{kioskText(issue.kiosk, issue.leave)}</b></div>
        </div>
        <p className="dk-muted">{kindHint(issue.kind)}</p>
        <div className="arg-outcomes" role="radiogroup" aria-label={tr('What did you find?')}>
          {['register_right', 'kiosk_right', 'other'].map((o) => (
            <button key={o} type="button" role="radio" aria-checked={outcome === o} className={outcome === o ? 'is-on' : ''} onClick={() => setOutcome(o)}>{outcomeName(o)}</button>
          ))}
        </div>
        {issue.kind === 'present_no_clock' && outcome === 'register_right' && (
          <p className="arg-will">⏱ {issue.shift
            ? tr('They will be clocked in at {from} and out at {to}, their shift that day ({where}).', { from: issue.shift.starts, to: issue.shift.ends, where: shiftFrom(issue.shift.from) })
            : tr('There is no shift on their record, so they will be marked present without times. Add the times on the Attendance page.')}</p>
        )}
        <label className="arg-field">
          <span>{tr('What you found')} <b aria-hidden="true" className="arg-req">*</b></span>
          <textarea className="input" rows={3} maxLength={500} value={note} placeholder={tr('For example: the kiosk was off in the morning; spoke to the supervisor')} onChange={(e) => setNote(e.target.value)} />
        </label>
        <p className="dk-muted arg-small">{tr('If a record is wrong, correct it on the Attendance page or here on the register.')}</p>
        {err && <div className="error-banner" role="alert">{err}</div>}
        <div className="dialog-actions">
          {issue.checked && <button type="button" className="arg-link" disabled={busy} onClick={() => save(true)}>{tr('Open it again')}</button>}
          <span className="arg-fill" />
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>{tr('Cancel')}</button>
          <button type="button" className="btn btn-primary" disabled={busy || !outcome || note.trim().length < 3} onClick={() => save(false)}>{busy ? tr('Saving…') : tr('Save what I found')}</button>
        </div>
      </div>
    </div>,
    document.body
  );
}

// ── One day, as the supervisor enters it ─────────────────────────────
function DayView({ reg, date, setDate, onSaved }) {
  const [data, setData] = useState(null);
  const [draft, setDraft] = useState({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [msg, setMsg] = useState(null);
  const load = useCallback(() => {
    setErr(null);
    return api.get('/attendance-register/' + reg.id + '/day?date=' + date).then((d) => { setData(d); setDraft({}); }).catch((e) => setErr(e.message));
  }, [reg.id, date]);
  useEffect(() => { load(); }, [load]);
  if (!data) return err ? <div className="error-banner" role="alert">{err}</div> : <p className="dk-muted">{tr('Loading…')}</p>;
  const locked = data.editFrom && date < data.editFrom;
  const canEdit = (data.keeper || data.canManage) && !locked;
  const markOf = (p) => (p.person.id in draft ? draft[p.person.id].mark : p.mark);
  const noteOf = (p) => (p.person.id in draft ? draft[p.person.id].note : p.note);
  const changed = Object.keys(draft).length;
  const set = (p, mark) => setDraft((d) => ({ ...d, [p.person.id]: { mark: markOf(p) === mark ? null : mark, note: noteOf(p) } }));
  const setNote = (p, note) => setDraft((d) => ({ ...d, [p.person.id]: { mark: markOf(p), note } }));
  const blank = data.people.filter((p) => !markOf(p));
  function allPresent() { setDraft((d) => { const n = { ...d }; blank.forEach((p) => { n[p.person.id] = { mark: 'P', note: noteOf(p) }; }); return n; }); }
  const counts = MARKS.reduce((o, m) => ({ ...o, [m]: data.people.filter((p) => markOf(p) === m).length }), {});
  async function save() {
    setBusy(true); setErr(null); setMsg(null);
    try {
      const r = await api.post('/attendance-register/' + reg.id + '/marks', { date, marks: Object.keys(draft).map((id) => ({ employeeId: id, mark: draft[id].mark, note: draft[id].note || '' })) });
      setData(r); setDraft({});
      setMsg(tr('{n} saved for {day}.', { n: r.changed, day: dayLong(date) }));
      if (onSaved) onSaved();
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  }
  return (
    <div className="arg-day">
      <div className="arg-day-bar">
        <button type="button" className="arg-step" onClick={() => setDate(addDays(date, -1))} aria-label={tr('Day before')}>‹</button>
        <input type="date" className="input" value={date} max={data.today} onChange={(e) => e.target.value && setDate(e.target.value)} />
        <button type="button" className="arg-step" disabled={date >= data.today} onClick={() => setDate(addDays(date, 1))} aria-label={tr('Day after')}>›</button>
        <strong className="arg-day-name">{dayLong(date)}</strong>
        <span className="arg-fill" />
        <span className="arg-tally">{MARKS.filter((m) => counts[m]).map((m) => <span key={m} className={'arg-mk is-' + m}>{m} {counts[m]}</span>)}{blank.length > 0 && <span className="arg-mk is-none">{tr('{n} not marked', { n: blank.length })}</span>}</span>
        {canEdit && blank.length > 0 && <button type="button" className="btn btn-secondary" onClick={allPresent}>✓ {tr('Mark the rest present')}</button>}
      </div>
      {locked && <p className="arg-locked">🔒 {tr('Days before {date} can only be changed by HR.', { date: fmtDate(data.editFrom) })}</p>}
      {!data.people.length && <p className="dk-muted">{tr('Nobody is on this register yet.')}</p>}
      <ul className="arg-people">
        {data.people.map((p) => {
          const m = markOf(p), dirty = p.person.id in draft;
          return (
            <li key={p.person.id} className={'arg-person' + (dirty ? ' is-dirty' : '') + (p.issue ? ' has-issue is-' + p.issue.tone : '')}>
              <Photo id={p.person.id} name={p.person.name} photo={p.person.photo} size={38} />
              <span className="arg-who"><b>{p.person.name}</b><small>{[p.person.code, p.person.jobTitle].filter(Boolean).join(' · ')}</small></span>
              <span className="arg-marks" role="radiogroup" aria-label={tr('Mark for {name}', { name: p.person.name })}>
                {MARKS.map((x) => (
                  <button key={x} type="button" role="radio" aria-checked={m === x} title={markName(x)} disabled={!canEdit} className={'arg-mk is-' + x + (m === x ? ' is-on' : '')} onClick={() => set(p, x)}>{x}</button>
                ))}
              </span>
              {(m === 'A' || m === 'L' || noteOf(p)) && canEdit && (
                <input className="input arg-note" value={noteOf(p) || ''} maxLength={300} placeholder={tr('Note (why)')} onChange={(e) => setNote(p, e.target.value)} />
              )}
              {data.seesKiosk && (
                <span className={'arg-kiosk' + (p.kiosk && p.kiosk.came ? ' is-in' : '')}>{kioskText(p.kiosk, p.leave)}</span>
              )}
              {p.issue && <span className={'arg-flag is-' + p.issue.tone}>⚠ {kindText(p.issue.kind)}</span>}
            </li>
          );
        })}
      </ul>
      {err && <div className="error-banner" role="alert">{err}</div>}
      {msg && <p className="arg-saved" role="status">✅ {msg}</p>}
      {canEdit && (
        <div className={'arg-savebar' + (changed ? ' is-on' : '')}>
          <span>{changed ? tr('{n} changes not saved yet', { n: changed }) : tr('Tap P, A, H, L or O for each person. Tap again to clear.')}</span>
          <button type="button" className="btn btn-secondary" disabled={busy || !changed} onClick={() => setDraft({})}>{tr('Undo')}</button>
          <button type="button" className="btn btn-primary" disabled={busy || !changed} onClick={save}>{busy ? tr('Saving…') : tr('Save the day')}</button>
        </div>
      )}
    </div>
  );
}

// ── The month, as the sheet showed it ────────────────────────────────
function MonthGrid({ data, onDay, onIssue }) {
  const k = data.seesKiosk;
  return (
    <div className="arg-grid-wrap">
      <table className="arg-grid">
        <thead>
          <tr>
            <th className="arg-sticky">{tr('Name')}</th>
            {data.days.map((d) => <th key={d} className={d === data.today ? 'is-today' : ''}><button type="button" onClick={() => onDay(d)} title={dayLong(d)}><small>{dayShort(d).slice(0, 2)}</small>{Number(d.slice(8, 10))}</button></th>)}
            <th className="arg-tot">P</th><th className="arg-tot">A</th><th className="arg-tot">H</th>
            {k && <th className="arg-tot" title={tr('Days clocked in at the kiosk')}>{tr('Kiosk')}</th>}
            {k && <th className="arg-tot">⚠</th>}
          </tr>
        </thead>
        <tbody>
          {data.rows.map((r) => (
            <tr key={r.person.id}>
              <th className="arg-sticky"><span className="arg-gname">{r.person.name}</span><small>{r.person.code}</small></th>
              {data.days.map((d) => {
                const c = r.cells[d];
                const issue = c.issue;
                const cls = ['arg-cell', c.mark ? 'is-' + c.mark : '', issue ? (issue.checked ? 'was-checked' : 'is-issue is-' + issue.tone) : '', d > data.today ? 'is-future' : ''].join(' ');
                const title = [dayLong(d), c.mark ? markName(c.mark) : tr('Not marked'), k ? tr('Kiosk') + ': ' + kioskText(c.kiosk, c.leave) : null, issue ? '⚠ ' + kindText(issue.kind) : null, c.note || null].filter(Boolean).join('\n');
                return (
                  <td key={d} className={cls}>
                    <button type="button" title={title} onClick={() => (issue ? onIssue(r, d) : onDay(d))}>
                      {c.mark || ''}
                      {k && c.kiosk && c.kiosk.came && <i className="arg-dot" aria-hidden="true" />}
                    </button>
                  </td>
                );
              })}
              <td className="arg-tot"><b>{r.totals.P}</b></td><td className="arg-tot">{r.totals.A || ''}</td><td className="arg-tot">{r.totals.H || ''}</td>
              {k && <td className="arg-tot">{r.totals.kiosk}</td>}
              {k && <td className={'arg-tot' + (r.totals.issues ? ' is-bad' : '')}>{r.totals.issues || ''}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function IssueList({ data, onOpen }) {
  const [showChecked, setShowChecked] = useState(false);
  const open = data.issues.filter((i) => !i.checked);
  const checked = data.issues.filter((i) => i.checked);
  const list = showChecked ? checked : open;
  return (
    <div className="arg-issues">
      <div className="arg-issues-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={!showChecked} className={!showChecked ? 'is-on' : ''} onClick={() => setShowChecked(false)}>{tr('To look into')} <b>{open.length}</b></button>
        <button type="button" role="tab" aria-selected={showChecked} className={showChecked ? 'is-on' : ''} onClick={() => setShowChecked(true)}>{tr('Looked into')} <b>{checked.length}</b></button>
      </div>
      {data.unfilled.length > 0 && !showChecked && (
        <p className="arg-unfilled">📋 {tr('The register was not filled in on {n} working days: {days}', { n: data.unfilled.length, days: data.unfilled.slice(-6).map((d) => dayShort(d) + ' ' + Number(d.slice(8, 10))).join(', ') + (data.unfilled.length > 6 ? '…' : '') })}</p>
      )}
      {!list.length && <p className="arg-allgood">{showChecked ? tr('Nothing looked into yet this month.') : tr('🎉 The register and the kiosk agree on every day this month.')}</p>}
      <ul>
        {list.map((i) => (
          <li key={i.employeeId + i.date + i.kind} className={'arg-issue is-' + i.tone}>
            <button type="button" onClick={() => onOpen(i)}>
              <span className="arg-issue-when"><b>{Number(i.date.slice(8, 10))}</b><small>{dayShort(i.date)}</small></span>
              <span className="arg-issue-body">
                <b>{i.name}{i.code ? <small> · {i.code}</small> : null}</b>
                <span>{kindText(i.kind)}</span>
                <small className="dk-muted">{tr('Register')}: {i.mark ? markName(i.mark) : tr('Not marked')} · {tr('Kiosk')}: {kioskText(i.kiosk, i.leave)}</small>
                {i.checked && <small className="arg-found">✔ {outcomeName(i.checked.outcome)}: {i.checked.note} <span className="dk-muted">— {i.checked.by}</span></small>}
              </span>
              <span className="arg-issue-go">{i.checked ? tr('Change') : tr('Look into it')} ›</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function AttendanceRegisterPage() {
  const [list, setList] = useState(null);
  const [regId, setRegId] = useState(() => readPref('bos.register', ''));
  const [view, setView] = useState('day');
  const [date, setDate] = useState(today());
  const [month, setMonth] = useState(monthOf(today()));
  const [mdata, setMdata] = useState(null);
  const [error, setError] = useState(null);
  const [editing, setEditing] = useState(null); // 'new' | register value
  const [importing, setImporting] = useState(false);
  const [checking, setChecking] = useState(null);
  const [people, setPeople] = useState({ employees: [], departments: [] });

  const loadList = useCallback(() => api.get('/attendance-register').then(setList).catch((e) => setError(e.message)), []);
  useEffect(() => { loadList(); }, [loadList]);
  const regs = list ? list.registers : [];
  const reg = regs.find((r) => r.id === regId) || regs[0] || null;
  useEffect(() => { if (reg && reg.id !== regId) setRegId(reg.id); }, [reg, regId]);
  function pickReg(id) { setRegId(id); writePref('bos.register', id); setMdata(null); }

  const loadMonth = useCallback(() => {
    if (!reg) return Promise.resolve();
    return api.get('/attendance-register/' + reg.id + '/month?month=' + month).then(setMdata).catch((e) => setError(e.message));
  }, [reg, month]);
  useEffect(() => { loadMonth(); }, [loadMonth]);

  const canManage = !!(list && list.canManage);
  useEffect(() => {
    if (!canManage) return;
    Promise.all([api.get('/employees'), api.get('/departments')])
      .then(([e, d]) => setPeople({ employees: e.filter((x) => x.status !== 'terminated'), departments: d }))
      .catch(() => {});
  }, [canManage]);

  async function openEdit() {
    // The register's people and keepers, from its month (people) and list (keepers).
    const m = mdata || await api.get('/attendance-register/' + reg.id + '/month?month=' + month);
    setEditing({ id: reg.id, name: reg.name, memberIds: m.rows.map((r) => r.person.id), keeperIds: reg.keepers.map((k) => k.id) });
  }
  const s = mdata ? mdata.summary : null;
  const openIssues = mdata ? mdata.issues.filter((i) => !i.checked).length : 0;
  const tabs = useMemo(() => [
    { key: 'day', label: tr('Enter a day') },
    { key: 'month', label: tr('The month') },
    ...(list && list.seesKiosk ? [{ key: 'attention', label: tr('Needs attention'), n: openIssues }] : [])
  ], [list, openIssues]);

  if (!list) return <div className="arg">{error ? <div className="error-banner" role="alert">{error}</div> : <p className="dk-muted">{tr('Loading…')}</p>}</div>;

  return (
    <div className="arg">
      <header className="arg-hero">
        <div>
          <span className="arg-eyebrow">{tr('Attendance')}</span>
          <h1>{tr('Supervisor’s register')}</h1>
          <p>{list.seesKiosk
            ? tr('The register a supervisor keeps by hand, side by side with the kiosk clock-ins. Every day they disagree is listed for you to look into.')
            : tr('Mark who came to work each day: P present, A absent, H holiday, L on leave, O off. You can change the last {n} days.', { n: list.editDays })}</p>
          <div className="arg-hero-acts">
            {canManage && <button type="button" className="btn btn-primary" onClick={() => setEditing('new')}>＋ {tr('Start a register')}</button>}
            {canManage && reg && <button type="button" className="btn btn-secondary" onClick={openEdit}>{tr('People and keepers')}</button>}
            {canManage && reg && <button type="button" className="btn btn-secondary" onClick={() => setImporting(true)}>📥 {tr('Bring in the old sheet')}</button>}
          </div>
        </div>
        {s && (
          <div className="arg-tiles">
            <div><b>{s.people}</b><span>{tr('people on the register')}</span></div>
            <div><b>{s.daysKept}</b><span>{tr('days filled in, {month}', { month: monthName(month) })}</span></div>
            {list.seesKiosk && <div className={s.agreeRate !== null && s.agreeRate < 95 ? 'is-warn' : 'is-good'}><b>{s.agreeRate === null ? '—' : s.agreeRate + '%'}</b><span>{tr('of marks agree with the kiosk')}</span></div>}
            {list.seesKiosk && <div className={s.open ? (s.serious ? 'is-bad' : 'is-warn') : 'is-good'}><b>{s.open}</b><span>{s.serious ? tr('to look into, {n} serious', { n: s.serious }) : tr('to look into')}</span></div>}
          </div>
        )}
      </header>

      {error && <div className="error-banner" role="alert">{error}</div>}

      {!regs.length ? (
        <div className="arg-empty">
          <p>{canManage ? tr('No register yet. Start one, choose the supervisor who keeps it and the people on it, then bring in the old sheet if there is one.') : tr('You do not keep a register yet. HR sets one up and names you as its keeper.')}</p>
        </div>
      ) : (
        <>
          {regs.length > 1 && (
            <div className="arg-regs" role="tablist" aria-label={tr('Registers')}>
              {regs.map((r) => <button key={r.id} type="button" role="tab" aria-selected={reg && reg.id === r.id} className={reg && reg.id === r.id ? 'is-on' : ''} onClick={() => pickReg(r.id)}>{r.name} <small>{r.people}</small></button>)}
            </div>
          )}
          {reg && (
            <p className="arg-meta">
              <b>{reg.name}</b> · {tr('kept by {names}', { names: reg.keepers.map((k) => k.name).join(', ') || '—' })}
              {reg.lastDay && <> · {tr('last filled in {date}', { date: fmtDate(reg.lastDay) })}</>}
            </p>
          )}
          <div className="arg-tabs" role="tablist">
            {tabs.map((t) => (
              <button key={t.key} type="button" role="tab" aria-selected={view === t.key} className={view === t.key ? 'is-on' : ''} onClick={() => setView(t.key)}>
                {t.label}{t.n ? <b className="arg-badge">{t.n}</b> : null}
              </button>
            ))}
            {view !== 'day' && (
              <span className="arg-month">
                <button type="button" className="arg-step" onClick={() => { setMonth(shiftMonth(month, -1)); setMdata(null); }} aria-label={tr('Month before')}>‹</button>
                <b>{monthName(month)}</b>
                <button type="button" className="arg-step" disabled={month >= monthOf(today())} onClick={() => { setMonth(shiftMonth(month, 1)); setMdata(null); }} aria-label={tr('Month after')}>›</button>
              </span>
            )}
          </div>

          {view === 'day' && reg && <DayView key={reg.id} reg={reg} date={date} setDate={setDate} onSaved={() => { loadMonth(); loadList(); }} />}
          {view === 'month' && (mdata ? (
            <>
              <MonthGrid data={mdata} onDay={(d) => { setDate(d); setView('day'); }}
                onIssue={(r, d) => setChecking(mdata.issues.find((i) => i.employeeId === r.person.id && i.date === d))} />
              <p className="arg-legend">
                {MARKS.map((m) => <span key={m}><i className={'arg-mk is-' + m}>{m}</i> {markName(m)}</span>)}
                {mdata.seesKiosk && <span><i className="arg-dot is-legend" /> {tr('clocked in at the kiosk')}</span>}
                {mdata.seesKiosk && <span><i className="arg-sq is-bad" /> {tr('disagrees: press it to look into it')}</span>}
              </p>
            </>
          ) : <p className="dk-muted">{tr('Loading…')}</p>)}
          {view === 'attention' && (mdata ? <IssueList data={mdata} onOpen={setChecking} /> : <p className="dk-muted">{tr('Loading…')}</p>)}
        </>
      )}

      {editing && (
        <RegisterDialog value={editing === 'new' ? null : editing} employees={people.employees} departments={people.departments}
          onClose={() => setEditing(null)}
          onSaved={(id) => { setEditing(null); pickReg(id); loadList(); loadMonth(); }}
          onRemoved={() => { setEditing(null); setRegId(''); loadList(); }} />
      )}
      {importing && reg && <ImportDialog reg={reg} onClose={() => setImporting(false)} onDone={() => { setImporting(false); loadMonth(); loadList(); }} />}
      {checking && reg && <CheckDialog reg={reg} issue={checking} onClose={() => setChecking(null)} onSaved={() => { setChecking(null); loadMonth(); }} />}
    </div>
  );
}
