import { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client';
import PeoplePicker from '../components/PeoplePicker';
import { staffFor } from '../lib/woStaff';
import { Section, fmtDate } from '../components/DashKit';
import { tr } from '../lib/i18n.jsx';
import { codeLabel } from '../lib/codeLabels.js';
import { woStatusLabel } from '../lib/workOrders.js';
import './MaintenanceOrders.css';

// Routines of BPL's and Marketing's work orders (WorkOrdersPage.jsx, the
// API's /tasks/routines): work that comes round every so many days, laid out
// as Property Mgmt. WO's routine jobs (MaintenanceOrders.jsx). As its day
// comes close a routine becomes a work order by itself; completing that work
// order, or "Done today" with none open, moves its next day on.

function isoDay(d) { return d.toISOString().slice(0, 10); }
function addDays(iso, n) { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return isoDay(d); }

function dueWords(r) {
  if (!r.nextOn) return tr('No next date');
  if (r.dueIn === 0) return tr('Today');
  if (r.dueIn === -1) return tr('1 day late');
  if (r.dueIn < 0) return tr('Late by {n} days', { n: -r.dueIn });
  if (r.dueIn === 1) return tr('Tomorrow');
  return tr('In {n} days', { n: r.dueIn });
}

// ── a routine: what the work is, for whom, who does it, every how many days ──
function RoutineForm({ routine, board, employees, options, busy, error, onSave, onClose }) {
  const r = routine || {};
  const [f, setF] = useState({
    name: r.name || '', description: r.description || '', forCompanyId: r.forCompanyId || '', customerId: r.customerId || '',
    projectManagerId: r.projectManager ? r.projectManager.id : '', assigneeIds: r.assigneeIds || [], priority: r.priority || 'medium',
    scheduleNote: r.scheduleNote || '', everyDays: r.everyDays ? String(r.everyDays) : '', lastDoneOn: r.lastDoneOn || '', nextOn: '', notes: r.notes || ''
  });
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  // Only BPL's staff and this entity's own (lib/woStaff.js); whoever is on it already stays.
  const staff = staffFor(employees, board, [...(r.assigneeIds || []), r.projectManager && r.projectManager.id]).sort((a, b) => (a.firstName + a.lastName).localeCompare(b.firstName + b.lastName));
  const next = f.nextOn || (f.everyDays && f.lastDoneOn ? addDays(f.lastDoneOn, Number(f.everyDays) || 0) : (routine ? r.nextOn || '' : ''));
  // "For": one of our companies, or a customer ("c:<id>").
  const forValue = f.forCompanyId ? f.forCompanyId : f.customerId ? 'c:' + f.customerId : '';
  function pickFor(v) {
    if (v.startsWith('c:')) setF((x) => ({ ...x, forCompanyId: '', customerId: v.slice(2) }));
    else setF((x) => ({ ...x, forCompanyId: v, customerId: '' }));
  }
  function save() {
    const body = {
      ...f, everyDays: f.everyDays === '' ? null : Number(f.everyDays), lastDoneOn: f.lastDoneOn || null,
      forCompanyId: f.forCompanyId || null, customerId: f.customerId || null, projectManagerId: f.projectManagerId || null
    };
    if (!f.nextOn) delete body.nextOn;
    onSave(body);
  }
  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog mw-form" role="dialog" aria-modal="true" aria-labelledby="wo-rt-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="wo-rt-title">{routine ? tr('Edit routine {ref}', { ref: routine.ref }) : tr('New routine')}</h2>
        <p className="dk-muted wo-small">{tr('Work that comes round again every so many days. As its day comes close it becomes a work order by itself, for the people on it; completing that work order moves its next day on.')}</p>
        {error && <div className="error-banner" role="alert">{error}</div>}
        <label className="mw-field"><span>{tr('Description of the work')}</span><input className="input" value={f.name} maxLength={200} autoFocus placeholder={tr('Such as Weekly social media posts')} onChange={(e) => set('name', e.target.value)} /></label>
        <label className="mw-field"><span>{tr('Notes')}</span><textarea className="input" rows={2} value={f.description} maxLength={4000} onChange={(e) => set('description', e.target.value)} /></label>
        <div className="mw-two">
          <label className="mw-field"><span>{tr('Who it is for')}</span>
            <select className="input" value={forValue} onChange={(e) => pickFor(e.target.value)}>
              <option value="">{tr('Nobody in particular')}</option>
              <optgroup label={tr('Our companies')}>{(options.companies || []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</optgroup>
              {(options.customers || []).length > 0 && <optgroup label={tr('Customers')}>{options.customers.map((c) => <option key={c.id} value={'c:' + c.id}>{c.name}</option>)}</optgroup>}
            </select>
          </label>
          <label className="mw-field"><span>{tr('Priority')}</span>
            <select className="input" value={f.priority} onChange={(e) => set('priority', e.target.value)}>
              {['low', 'medium', 'high'].map((p) => <option key={p} value={p}>{codeLabel(p)}</option>)}
            </select>
          </label>
        </div>
        <div className="mw-field"><span>{tr('Team')}</span>
          <PeoplePicker employees={staff} value={f.assigneeIds} onChange={(ids) => set('assigneeIds', ids)} emptyText={tr('Nobody picked: the work order goes to whoever added the routine.')} />
        </div>
        <div className="mw-two">
          <label className="mw-field"><span>{tr('Project manager')}</span>
            <select className="input" value={f.projectManagerId} onChange={(e) => set('projectManagerId', e.target.value)}>
              <option value="">{tr('Nobody')}</option>
              {staff.map((e) => <option key={e.id} value={e.id}>{e.firstName} {e.lastName}</option>)}
            </select>
          </label>
          <label className="mw-field"><span>{tr('When in the day or week')}</span><input className="input" value={f.scheduleNote} maxLength={80} placeholder={tr('Such as Monday morning')} onChange={(e) => set('scheduleNote', e.target.value)} /></label>
        </div>
        <div className="mw-three">
          <label className="mw-field"><span>{tr('Every how many days')}</span><input className="input" inputMode="numeric" value={f.everyDays} onChange={(e) => set('everyDays', e.target.value.replace(/\D/g, '').slice(0, 4))} placeholder="7" /></label>
          <label className="mw-field"><span>{tr('Last done')}</span><input type="date" className="input" value={f.lastDoneOn} max={isoDay(new Date())} onChange={(e) => set('lastDoneOn', e.target.value)} /></label>
          <label className="mw-field"><span>{tr('Next time')}</span><input type="date" className="input" value={f.nextOn || next} onChange={(e) => set('nextOn', e.target.value)} /></label>
        </div>
        <label className="mw-field"><span>{tr('Other notes')}</span><input className="input" value={f.notes} maxLength={1000} onChange={(e) => set('notes', e.target.value)} /></label>
        <div className="dialog-actions">
          <button type="button" className="btn btn-secondary" onClick={onClose}>{tr('Cancel')}</button>
          <button type="button" className="btn btn-primary" disabled={busy || !f.name.trim()} onClick={save}>{busy ? tr('Saving…') : tr('Save routine')}</button>
        </div>
      </div>
    </div>
  );
}

export default function WoRoutines({ board, canManage, myId, employees, options, newSignal, tasks, onOpenWo, onChanged, onSay }) {
  const [routines, setRoutines] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(null);
  const [form, setForm] = useState(null); // { routine? }
  const [formError, setFormError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(null);

  const load = useCallback(() => api.get('/tasks/routines?board=' + board)
    .then((rows) => { setRoutines(rows); setError(null); })
    .catch((e) => setError(e.message))
    .finally(() => setLoaded(true)), [board]);
  // Again whenever the page's work orders reload: a routine's work order completed there moves its card on.
  useEffect(() => { load(); }, [load, tasks]);
  // The banner's "+ New routine".
  useEffect(() => { if (newSignal) { setFormError(null); setForm({}); } }, [newSignal]);

  async function act(fn, said) {
    setBusy(true); setError(null);
    try { const r = await fn(); await load(); if (said) onSay(said); return r; } catch (e) { setError(e.message); onSay(e.message); throw e; } finally { setBusy(false); }
  }
  async function save(body) {
    setBusy(true); setFormError(null);
    try {
      if (form.routine) await api.patch('/tasks/routines/' + form.routine.id, body);
      else await api.post('/tasks/routines', { ...body, board });
      setForm(null); await load(); onSay(tr('Routine saved.'));
    } catch (e) { setFormError(e.message); } finally { setBusy(false); }
  }
  const done = (r) => act(() => api.post('/tasks/routines/' + r.id + '/done', {}), tr('{name} done today: next time moved on.', { name: r.name })).catch(() => {});
  const order = (r) => act(() => api.post('/tasks/routines/' + r.id + '/order', {}), tr('A work order is made for {name}.', { name: r.name }))
    .then((wo) => { onChanged(); if (wo) onOpenWo(wo.id); }).catch(() => {});
  const archive = (r, on) => act(() => api.post('/tasks/routines/' + r.id + '/archive', { archived: on }), on ? tr('{name} put away.', { name: r.name }) : tr('{name} brought back.', { name: r.name })).catch(() => {});
  const remove = (r) => act(() => api.del('/tasks/routines/' + r.id), tr('Routine {ref} deleted. The work orders it made stay.', { ref: r.ref })).then(() => setDeleting(null)).catch(() => setDeleting(null));

  const live = routines.filter((r) => !r.archived);
  const putAway = routines.filter((r) => r.archived);
  const late = live.filter((r) => r.late).length;
  if (!loaded) return null;

  return (
    <div className="mw">
      <Section id="wo-routines" title={tr('Routines')}
        sub={tr('Work that comes round every so many days, the next one first. Each becomes a work order by itself as its day comes close; completing that work order, or Done today, moves its next day on.') + (late ? ' ' + (late === 1 ? tr('1 is past its next day.') : tr('{n} are past their next day.', { n: late })) : '')}
        action={canManage && <button type="button" className="btn btn-primary" onClick={() => { setFormError(null); setForm({}); }}>{tr('+ New routine')}</button>}>
        {error && <div className="error-banner" role="alert">{error}</div>}
        {!live.length ? <p className="mw-empty">{canManage ? tr('No routines yet. Add one for work that comes round again, such as a weekly report.') : tr('No routines you are on.')}</p> : (
          <div className="mw-routines">
            {live.map((r) => {
              const mine = r.assigneeIds.includes(myId) || (r.projectManager && r.projectManager.id === myId);
              return (
                <article key={r.id} className={'mw-rt' + (r.late ? ' is-late' : r.dueIn !== null && r.dueIn <= 7 ? ' is-soon' : '')}>
                  <div className="mw-rt-when">
                    <strong>{r.nextOn ? fmtDate(r.nextOn) : '—'}</strong>
                    <small>{dueWords(r)}</small>
                  </div>
                  <div className="mw-rt-main">
                    <h4><span className="mw-ref">{r.ref}</span> 🔁 {r.name}</h4>
                    {r.description && <p>{r.description}</p>}
                    <p className="mw-rt-meta">
                      {r.requestedFor && <span>🏷 {r.requestedFor}</span>}
                      {r.team.length > 0 && <span>👥 {r.team.map((p) => p.name).join(', ')}</span>}
                      {r.projectManager && <span>{tr('PM')}: {r.projectManager.name}</span>}
                      <span>🔁 {r.everyDays ? tr('every {n} days', { n: r.everyDays }) : tr('not repeating yet')}</span>
                      {r.scheduleNote && <span>🕘 {r.scheduleNote}</span>}
                      {r.priority === 'high' && <span>🔥 {codeLabel('high')}</span>}
                      <span>{r.lastDoneOn ? tr('last done {date}', { date: fmtDate(r.lastDoneOn) }) : tr('never done yet')}</span>
                    </p>
                    {r.notes && <p className="dk-muted wo-small">{r.notes}</p>}
                    {r.openTask && (
                      <p className="mw-rt-wo">
                        <span>{tr('Work order')} <span className="mw-ref">{r.openTask.number}</span></span>
                        <span>{woStatusLabel(r.openTask.status)}</span>
                        {r.openTask.dueDate && <span>🗓 {fmtDate(r.openTask.dueDate)}</span>}
                      </p>
                    )}
                  </div>
                  <div className="mw-rt-acts">
                    {(canManage || mine) && !r.openTask && <button type="button" className="btn btn-primary" disabled={busy} onClick={() => done(r)}>✓ {tr('Done today')}</button>}
                    {r.openTask && <button type="button" className="btn btn-secondary" onClick={() => onOpenWo(r.openTask.id)}>{tr('Its work order')}</button>}
                    {canManage && !r.openTask && <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => order(r)}>{tr('Make a work order')}</button>}
                    {canManage && <button type="button" className="pos-link" onClick={() => { setFormError(null); setForm({ routine: r }); }}>{tr('Edit')}</button>}
                    {canManage && <button type="button" className="pos-link" onClick={() => archive(r, true)}>{tr('Put it away')}</button>}
                    {canManage && <button type="button" className="pos-link" onClick={() => setDeleting(r)}>{tr('Delete')}</button>}
                  </div>
                </article>
              );
            })}
          </div>
        )}
        {putAway.length > 0 && (
          <details className="mw-away">
            <summary>{tr('{n} routines put away', { n: putAway.length })}</summary>
            <ul>{putAway.map((r) => <li key={r.id}><span>{r.ref} {r.name}</span>{canManage && <span><button type="button" className="pos-link" onClick={() => archive(r, false)}>{tr('Bring back')}</button> <button type="button" className="pos-link" onClick={() => setDeleting(r)}>{tr('Delete')}</button></span>}</li>)}</ul>
          </details>
        )}
      </Section>

      {form && <RoutineForm routine={form.routine} board={board} employees={employees} options={options} busy={busy} error={formError} onSave={save} onClose={() => setForm(null)} />}
      {deleting && (
        <div className="dialog-backdrop" onClick={() => setDeleting(null)}>
          <div className="dialog" role="alertdialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <h2>{tr('Delete routine {ref}?', { ref: deleting.ref })}</h2>
            <p>{tr('“{name}” will no longer make work orders. The work orders it already made stay. This cannot be undone.', { name: deleting.name })}</p>
            <div className="dialog-actions">
              <button type="button" className="btn btn-secondary" onClick={() => setDeleting(null)}>{tr('Cancel')}</button>
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => remove(deleting)}>{busy ? tr('Deleting…') : tr('Delete')}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
