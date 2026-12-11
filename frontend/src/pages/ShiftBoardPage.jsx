import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api/client';
import Photo from '../components/Photo';
import { CompanySwitcher, fmtDate, useCompany } from '../components/DashKit';
import { activeIntlLocale, tr } from '../lib/i18n.jsx';
import './ShiftBoardPage.css';

// The shift board, management's side (backend shiftBoard.service.js): a
// restaurant's kinds of shift with their times and pay, and the week by
// week board of places. Management fills its weeks (by hand, or copying the
// week before); from the week after, the staff pick their own on the staff
// page (pages/StaffPage.jsx, Shifts), and a place taken is gone for
// everyone else. What a worked shift pays is the person's pay for that day
// on the payslip.

function today() { return new Date().toISOString().slice(0, 10); }
function addDays(d, n) { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); }
function mondayOf(d) { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7)); return x.toISOString().slice(0, 10); }
function dayName(d, long) { return new Date(d + 'T00:00:00Z').toLocaleDateString(activeIntlLocale(), { weekday: long ? 'long' : 'short', timeZone: 'UTC' }); }
function dayNum(d) { return new Date(d + 'T00:00:00Z').toLocaleDateString(activeIntlLocale(), { day: 'numeric', month: 'short', timeZone: 'UTC' }); }
function wdName(w) { return new Date(Date.UTC(2024, 0, 7 + w)).toLocaleDateString(activeIntlLocale(), { weekday: 'short', timeZone: 'UTC' }); }
function money(n) { try { return new Intl.NumberFormat(activeIntlLocale(), { style: 'currency', currency: 'GHS', maximumFractionDigits: 2 }).format(n || 0); } catch { return 'GHS ' + Number(n || 0).toFixed(2); } }
const WEEK = [1, 2, 3, 4, 5, 6, 0];
const EMPTY = { name: '', starts: '07:00', ends: '15:00', pay: '', places: '1', weekdays: [0, 1, 2, 3, 4, 5, 6], role: '' };

function ShiftForm({ value, busy, onSave, onCancel, onRemove }) {
  const [f, setF] = useState(value);
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  const toggle = (w) => set('weekdays', f.weekdays.includes(w) ? f.weekdays.filter((x) => x !== w) : f.weekdays.concat(w));
  return (
    <div className="sbd-form">
      <div className="sbd-form-grid">
        <label><span>{tr('Shift name')}</span><input className="input" value={f.name} maxLength={40} placeholder={tr('Such as Morning or Evening')} onChange={(e) => set('name', e.target.value)} /></label>
        <label><span>{tr('Starts')}</span><input className="input" type="time" value={f.starts} onChange={(e) => set('starts', e.target.value)} /></label>
        <label><span>{tr('Ends')}</span><input className="input" type="time" value={f.ends} onChange={(e) => set('ends', e.target.value)} /></label>
        <label><span>{tr('Pays (GHS)')}</span><input className="input" inputMode="decimal" value={f.pay} placeholder="0.00" onChange={(e) => set('pay', e.target.value)} /></label>
        <label><span>{tr('People on it')}</span><input className="input" type="number" min="1" max="50" value={f.places} onChange={(e) => set('places', e.target.value)} /></label>
        <label><span>{tr('Role (optional)')}</span><input className="input" value={f.role} maxLength={40} placeholder={tr('Such as Waiter or Kitchen')} onChange={(e) => set('role', e.target.value)} /></label>
      </div>
      <div className="sbd-days" role="group" aria-label={tr('Days it runs')}>
        <span>{tr('Days it runs')}</span>
        {WEEK.map((w) => <button key={w} type="button" className={f.weekdays.includes(w) ? 'is-on' : ''} aria-pressed={f.weekdays.includes(w)} onClick={() => toggle(w)}>{wdName(w)}</button>)}
      </div>
      <div className="sbd-form-acts">
        {onRemove && <button type="button" className="sbd-link is-bad" disabled={busy} onClick={onRemove}>{tr('Take this shift off the board')}</button>}
        <span className="sbd-fill" />
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={onCancel}>{tr('Cancel')}</button>
        <button type="button" className="btn btn-primary" disabled={busy || !f.name.trim() || f.pay === ''} onClick={() => onSave({ ...f, pay: Number(f.pay), places: Number(f.places) })}>{busy ? tr('Saving…') : tr('Save shift')}</button>
      </div>
    </div>
  );
}

export default function ShiftBoardPage() {
  const { company, companies, switchTo } = useCompany('bos.shiftBoardCompany', '/shift-board/companies');
  const co = companies.find((c) => c.code === company) || null;
  const [week, setWeek] = useState(mondayOf(today()));
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [toast, setToast] = useState(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(null); // a shift's id, or 'new'
  const [setup, setSetup] = useState(null);     // the settings form

  const load = useCallback(async () => {
    if (!co) return;
    try { setError(null); setData(await api.get('/shift-board?company=' + co.id + '&week=' + week)); } catch (e) { setError(e.message); }
  }, [co, week]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (!toast) return undefined; const t = setTimeout(() => setToast(null), 3500); return () => clearTimeout(t); }, [toast]);

  async function run(fn, said) {
    setBusy(true); setError(null);
    try { await fn(); if (said) setToast(said); await load(); return true; } catch (e) { setError(e.message); return false; } finally { setBusy(false); }
  }
  const s = data && data.settings;
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(week, i)), [week]);
  // The rows of the board: each kind of shift that has places this week.
  const rows = useMemo(() => {
    if (!data) return [];
    const m = new Map();
    data.slots.forEach((x) => {
      const k = x.shiftId || x.name + x.starts;
      if (!m.has(k)) m.set(k, { key: k, name: x.name, starts: x.starts, ends: x.ends, pay: x.pay, byDay: {} });
      (m.get(k).byDay[x.day] = m.get(k).byDay[x.day] || []).push(x);
    });
    return Array.from(m.values()).sort((a, b) => a.starts.localeCompare(b.starts) || a.name.localeCompare(b.name));
  }, [data]);
  const phaseOf = (d) => (s && d >= s.pickFrom ? 'staff' : 'managed');
  const weekPhase = s ? (days[0] >= s.pickFrom ? 'staff' : days[6] < s.pickFrom ? 'managed' : 'mixed') : null;

  if (!companies.length) return <div className="dk sbd"><p className="dk-muted">{tr('Loading…')}</p></div>;
  const formSettings = setup || (s ? { startsOn: s.startsOn, managedWeeks: String(s.managedWeeks), weeksAhead: String(s.weeksAhead), giveBackHours: String(s.giveBackHours) } : { startsOn: mondayOf(today()), managedWeeks: '2', weeksAhead: '4', giveBackHours: '24' });
  const saveSettings = (f) => run(() => api.put('/shift-board/settings', { companyId: co.id, startsOn: f.startsOn, managedWeeks: Number(f.managedWeeks), weeksAhead: Number(f.weeksAhead), giveBackHours: Number(f.giveBackHours) }), tr('Saved.')).then((ok) => { if (ok) setSetup(null); });
  const settingsForm = (
    <div className="sbd-settings">
      <label><span>{tr('The board starts on')}</span><input className="input" type="date" value={formSettings.startsOn} onChange={(e) => setSetup({ ...formSettings, startsOn: e.target.value })} /></label>
      <label><span>{tr('Weeks management fills')}</span><input className="input" type="number" min="0" max="12" value={formSettings.managedWeeks} onChange={(e) => setSetup({ ...formSettings, managedWeeks: e.target.value })} /></label>
      <label><span>{tr('Weeks open ahead')}</span><input className="input" type="number" min="1" max="12" value={formSettings.weeksAhead} onChange={(e) => setSetup({ ...formSettings, weeksAhead: e.target.value })} /></label>
      <label><span>{tr('Give back up to (hours before)')}</span><input className="input" type="number" min="0" max="168" value={formSettings.giveBackHours} onChange={(e) => setSetup({ ...formSettings, giveBackHours: e.target.value })} /></label>
      <button type="button" className="btn btn-primary" disabled={busy} onClick={() => saveSettings(formSettings)}>{s ? tr('Save') : tr('Start the shift board')}</button>
    </div>
  );

  return (
    <div className="dk sbd">
      {companies.length > 1 && <CompanySwitcher companies={companies} company={company} onPick={switchTo} describe={(c) => (c.hasBoard ? tr('shift board on') : c.restaurant ? tr('restaurant') : tr('{n} staff', { n: c.staff }))} />}
      {error && <div className="error-banner" role="alert">{error}</div>}

      <header className="sbd-hero">
        <div className="sbd-hero-main">
          <p className="sbd-eyebrow">{co ? co.name : ''}</p>
          <h1>{tr('Shift board')}</h1>
          <p>{tr('Set the shifts and what each pays. You fill the first weeks; after that the staff pick their own shifts on their staff page, and a shift taken by one person is gone for everyone else. Each shift worked is paid its amount on the payslip.')}</p>
        </div>
        <ol className="sbd-steps">
          <li><b>1</b><span><strong>{tr('Set the shifts and their pay')}</strong><small>{tr('Name, times, pay, how many people, which days')}</small></span></li>
          <li><b>2</b><span><strong>{s ? (s.managedWeeks === 1 ? tr('Week 1: you fill it') : tr('Weeks 1 to {n}: you fill them', { n: s.managedWeeks })) : tr('The first weeks: you fill them')}</strong><small>{s ? tr('{from} to {to}', { from: fmtDate(mondayOf(s.startsOn)), to: fmtDate(addDays(s.pickFrom, -1)) }) : tr('By hand, or copy the week before')}</small></span></li>
          <li><b>3</b><span><strong>{tr('Then the staff pick')}</strong><small>{s ? tr('From {date}, on their staff page', { date: fmtDate(s.pickFrom) }) : tr('On their staff page')}</small></span></li>
        </ol>
      </header>

      {data && !s && (
        <section className="sbd-card">
          <h2>{tr('Start the shift board for {name}', { name: co.name })}</h2>
          <p className="dk-muted">{tr('Pick the Monday the board starts. You fill the weeks you set here; from the week after, the staff pick their own shifts.')}</p>
          {settingsForm}
        </section>
      )}

      {data && s && (
        <>
          <div className="sbd-tiles">
            <div><b>{data.totals.filled}/{data.totals.places}</b><span>{tr('places filled this week')}</span></div>
            <div className={data.totals.open ? 'is-warn' : 'is-good'}><b>{data.totals.open}</b><span>{tr('places still open')}</span></div>
            <div><b>{money(data.totals.pay)}</b><span>{tr('pay for the shifts filled')}</span></div>
            <div><b>{data.totals.picked}</b><span>{tr('picked by the staff')}</span></div>
          </div>

          <section className="sbd-card">
            <div className="sbd-card-head">
              <h2>{tr('Shifts and their pay')}</h2>
              {editing !== 'new' && <button type="button" className="btn btn-primary" onClick={() => setEditing('new')}>＋ {tr('Add a shift')}</button>}
            </div>
            {editing === 'new' && <ShiftForm value={EMPTY} busy={busy} onCancel={() => setEditing(null)} onSave={(f) => run(() => api.post('/shift-board/shifts', { ...f, companyId: co.id }), tr('{name} added to the board.', { name: f.name })).then((ok) => { if (ok) setEditing(null); })} />}
            {!data.shifts.length && editing !== 'new' && <p className="sbd-empty">{tr('No shifts yet. Add the first one, such as Morning 07:00 to 15:00.')}</p>}
            <ul className="sbd-types">
              {data.shifts.map((t) => (
                <li key={t.id} className={t.active ? '' : 'is-off'}>
                  {editing === t.id ? (
                    <ShiftForm value={{ ...t, pay: String(t.pay), places: String(t.places) }} busy={busy} onCancel={() => setEditing(null)}
                      onSave={(f) => run(() => api.put('/shift-board/shifts/' + t.id, { ...f, active: true }), tr('{name} saved.', { name: f.name })).then((ok) => { if (ok) setEditing(null); })}
                      onRemove={() => { if (window.confirm(tr('Take {name} off the board? Its open places from today go; places already taken stay.', { name: t.name }))) run(() => api.del('/shift-board/shifts/' + t.id), tr('{name} taken off.', { name: t.name })).then(() => setEditing(null)); }} />
                  ) : (
                    <>
                      <span className="sbd-type-time"><b>{t.starts}–{t.ends}</b><small>{tr('{h} h', { h: t.hours })}</small></span>
                      <span className="sbd-type-main"><strong>{t.name}</strong><small>{t.places === 1 ? tr('1 person') : tr('{n} people', { n: t.places })}{t.role ? ' · ' + t.role : ''} · {t.weekdays.length === 7 ? tr('every day') : WEEK.filter((w) => t.weekdays.includes(w)).map(wdName).join(', ')}{t.active ? '' : ' · ' + tr('off the board')}</small></span>
                      <span className="sbd-type-pay">{money(t.pay)}<small>{tr('per shift')}</small></span>
                      <button type="button" className="btn btn-secondary" onClick={() => setEditing(t.id)}>{t.active ? tr('Edit') : tr('Bring back')}</button>
                    </>
                  )}
                </li>
              ))}
            </ul>
          </section>

          <section className="sbd-card">
            <div className="sbd-card-head">
              <div className="sbd-weeknav">
                <button type="button" className="btn btn-secondary" onClick={() => setWeek(addDays(week, -7))} aria-label={tr('Week before')}>‹</button>
                <h2>{tr('Week of {date}', { date: fmtDate(week) })}</h2>
                <button type="button" className="btn btn-secondary" onClick={() => setWeek(addDays(week, 7))} aria-label={tr('Week after')}>›</button>
                {week !== mondayOf(today()) && <button type="button" className="sbd-link" onClick={() => setWeek(mondayOf(today()))}>{tr('This week')}</button>}
              </div>
              <span className={'sbd-phase is-' + weekPhase}>{weekPhase === 'staff' ? '✋ ' + tr('The staff pick this week') : weekPhase === 'managed' ? '📌 ' + tr('You fill this week') : '📌✋ ' + tr('You fill it until {date}; the staff pick from then', { date: fmtDate(s.pickFrom) })}</span>
              <button type="button" className="btn btn-secondary" disabled={busy || !rows.length} onClick={() => run(async () => { const r = await api.post('/shift-board/copy-week', { companyId: co.id, week }); setToast(tr('{n} places filled as the week before.', { n: r.copied })); })}>{tr('Copy the week before')}</button>
            </div>
            {!rows.length ? <p className="sbd-empty">{tr('No places this week. Add shifts above, or check the days they run and when the board starts.')}</p> : (
              <div className="sbd-grid-wrap">
                <table className="sbd-grid">
                  <thead>
                    <tr>
                      <th>{tr('Shift')}</th>
                      {days.map((d) => <th key={d} className={(d === data.today ? 'is-today ' : '') + 'is-' + phaseOf(d)}><span>{dayName(d)}</span><small>{dayNum(d)}</small></th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.key}>
                        <th scope="row"><strong>{r.name}</strong><small>{r.starts}–{r.ends} · {money(r.pay)}</small></th>
                        {days.map((d) => {
                          const places = r.byDay[d] || [];
                          const past = d < data.today;
                          return (
                            <td key={d} className={(d === data.today ? 'is-today ' : '') + 'is-' + phaseOf(d) + (past ? ' is-past' : '')}>
                              {!places.length ? <span className="sbd-none">—</span> : places.map((x) => (
                                <div key={x.id} className={'sbd-place' + (x.employee ? ' is-taken is-by-' + x.takenBy : ' is-open')}>
                                  {x.employee ? (
                                    <>
                                      <span className="sbd-who" title={x.takenBy === 'self' ? tr('Picked by them on the staff page') : tr('Set by management')}>
                                        <span aria-hidden="true">{x.takenBy === 'self' ? '✋' : '📌'}</span>{x.employee.name}
                                        {past && x.worked !== null && <b className={x.worked ? 'is-ok' : 'is-miss'} title={x.worked ? tr('Clocked in') : tr('No clock-in: not paid')}>{x.worked ? '✓' : '✗'}</b>}
                                      </span>
                                      {!past && <button type="button" className="sbd-x" disabled={busy} aria-label={tr('Take {name} off this shift', { name: x.employee.name })} onClick={() => run(() => api.post('/shift-board/slots/' + x.id + '/assign', { employeeId: null }), tr('Place opened.'))}>×</button>}
                                    </>
                                  ) : past ? <span className="sbd-none">{tr('Nobody')}</span> : (
                                    <select className="sbd-assign" value="" disabled={busy} aria-label={tr('Put someone on {name}, {day}', { name: x.name, day: dayName(d, true) })}
                                      onChange={(e) => { const id = e.target.value; if (id) run(() => api.post('/shift-board/slots/' + x.id + '/assign', { employeeId: id }), tr('Done.')); }}>
                                      <option value="">{phaseOf(d) === 'staff' ? tr('Open to pick') : tr('Open — put someone')}</option>
                                      {data.staff.map((p) => <option key={p.id} value={p.id}>{p.name}{p.position ? ' · ' + p.position : ''}</option>)}
                                    </select>
                                  )}
                                </div>
                              ))}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="sbd-legend">📌 {tr('set by management')} · ✋ {tr('picked by them')} · ✓ {tr('worked (clocked in)')} · ✗ {tr('missed: not paid')}</p>
          </section>

          <div className="sbd-two">
            <section className="sbd-card">
              <h2>{tr('Who works this week')}</h2>
              {!data.people.length ? <p className="sbd-empty">{tr('Nobody on a shift this week yet.')}</p> : (
                <ul className="sbd-people">
                  {data.people.map((p) => {
                    const who = data.staff.find((x) => x.id === p.id) || {};
                    return (
                      <li key={p.id}>
                        <Photo id={p.id} name={p.name} photo={who.photo} size={32} />
                        <span className="sbd-ppl-t"><strong>{p.name}</strong><small>{p.shifts === 1 ? tr('1 shift') : tr('{n} shifts', { n: p.shifts })} · {tr('{h} h', { h: p.hours })}{p.picked ? ' · ' + tr('{n} picked', { n: p.picked }) : ''}</small></span>
                        <b>{money(p.pay)}</b>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
            <section className="sbd-card">
              <h2>{tr('Board settings')}</h2>
              <p className="dk-muted">{tr('The staff pick from the week after the weeks you fill, up to the weeks open ahead. A shift they picked goes back until the hours before it you set; one you set, only you change.')}</p>
              {settingsForm}
            </section>
          </div>
        </>
      )}
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
