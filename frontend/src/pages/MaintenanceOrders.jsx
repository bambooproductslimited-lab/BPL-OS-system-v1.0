import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api/client';
import Photo, { useBlobUrl } from '../components/Photo';
import SearchInput, { matchesQuery } from '../components/SearchInput';
import { Insights, Section, fmtDate } from '../components/DashKit';
import { activeIntlLocale, tr } from '../lib/i18n.jsx';
import { KINDS, PRIORITIES, STATUSES, jobPhotoPaths, jobReportPhotoPaths, kindIcon, kindName, kindsIcon, kindsName, kindsOf, priorityName, statusName, toggleKind } from '../lib/maintenance.js';
import { WoBanner } from './WorkOrdersFun.jsx';
import MaintenancePresent from './MaintenancePresent';
import { DonePhotoField, DonePhotoStrip } from '../components/DonePhotos';
import { DAY_PARTS, byDayPartPlace, partIcon, partName, partRank } from '../lib/dayParts.js';
import './MaintenanceOrders.css';
import { staffFor } from '../lib/woStaff';

// Photos of the problem with a new job: as many as the backend keeps.
const MAX_JOB_PHOTOS = 4;

// Maintenance and IT work orders — the jobs the maintenance team does
// around our places, as the team kept them in its Google Sheet, the IT work
// order tracker (backend maintenanceWorkOrders.service.js). The sheet's tabs
// are here as tabs: the Dashboard, the open jobs (Incomplete), the last 7
// days, every job (WO Data), the routines (RT Data and RT Report) and
// Billing with its audit tick. Jobs to do are cards like the routines'
// (when, what, where and who, how far along, and the buttons to move it
// on), by day and time of day, or by place or person; the work orders the
// routines make stay on the routines tab, not with the jobs to do. Anyone can ask for a job; the work order
// managers plan it, give it to someone and import the sheet; whoever a job
// is given to moves it along. A job or a routine is marked done only with a
// photo of the finished work (components/DonePhotos.jsx); the team works
// from its phone app, My Jobs (pages/MyJobsPage.jsx, /myjobs).

const FLOW = ['new', 'scheduled', 'in_progress', 'on_hold', 'completed'];
const TABS = [
  ['dash', () => tr('Dashboard')], ['open', () => tr('Jobs to do')], ['week', () => tr('Last 7 days')],
  ['all', () => tr('Every job')], ['routines', () => tr('Routine jobs')], ['billing', () => tr('Billing')]
];
const PAGE = 60;
// Morning, afternoon or evening of its day ('' : any time).
function PartSelect({ value, onChange, id }) {
  return (
    <select id={id} className="input" value={value || ''} onChange={(e) => onChange(e.target.value)}>
      <option value="">{partIcon(null)} {partName(null)}</option>
      {DAY_PARTS.map((k) => <option key={k} value={k}>{partIcon(k)} {partName(k)}</option>)}
    </select>
  );
}
const CURRENCIES = ['GHS', 'USD', 'EUR', 'GBP', 'CNY'];

function readPref(key, fallback) { try { return localStorage.getItem(key) || fallback; } catch { return fallback; } }
function writePref(key, value) { try { localStorage.setItem(key, value); } catch { /* remembered for this visit only */ } }
function money(n, currency) {
  if (n === null || n === undefined) return '';
  try { return new Intl.NumberFormat(activeIntlLocale(), { style: 'currency', currency: currency || 'GHS', maximumFractionDigits: 2 }).format(n); } catch { return (currency || '') + ' ' + n; }
}
// Short, for a tile with little room (GHS 9.8K); the exact amount goes under it.
function moneyShort(n, currency) {
  try { return new Intl.NumberFormat(activeIntlLocale(), { style: 'currency', currency: currency || 'GHS', notation: 'compact', maximumFractionDigits: 1 }).format(n); } catch { return (currency || '') + ' ' + Math.round(n); }
}
function moneyMap(m) { const ks = Object.keys(m || {}); return ks.length ? ks.map((c) => money(m[c], c)).join(' + ') : '—'; }
function addDays(iso, n) { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function monthOf(iso) { return iso ? new Date(iso.slice(0, 7) + '-01T00:00:00Z').toLocaleDateString(activeIntlLocale(), { month: 'long', year: 'numeric', timeZone: 'UTC' }) : ''; }
function whoName(p) { return p ? p.name : ''; }
// When a job was asked for: the day and time it was added; a job brought in
// from the sheet (added on another day than it was asked for) has only its day.
function askedAt(o) {
  if (!o || !o.requestedOn) return '';
  const at = o.createdAt ? new Date(o.createdAt) : null;
  const sameDay = at && !isNaN(at) && [at.getFullYear(), String(at.getMonth() + 1).padStart(2, '0'), String(at.getDate()).padStart(2, '0')].join('-') === o.requestedOn;
  return sameDay ? fmtDate(o.requestedOn) + ', ' + at.toLocaleTimeString(activeIntlLocale(), { hour: '2-digit', minute: '2-digit' }) : fmtDate(o.requestedOn);
}
function dueWords(r) {
  if (!r.nextOn) return tr('No next date');
  if (r.dueIn === 0) return tr('Today');
  if (r.dueIn === -1) return tr('1 day late');
  if (r.dueIn < 0) return tr('Late by {n} days', { n: -r.dueIn });
  if (r.dueIn === 1) return tr('Tomorrow');
  return tr('In {n} days', { n: r.dueIn });
}

function StatusPill({ status }) { return <span className={'mw-pill is-' + status}><i aria-hidden="true" />{statusName(status)}</span>; }
function PriorityPill({ priority }) { return <span className={'mw-prio is-' + priority}>{priorityName(priority)}</span>; }
function Kind({ k }) { return <span className="mw-kind"><span aria-hidden="true">{kindIcon(k)}</span>{kindName(k)}</span>; }
function Person({ p, size }) {
  if (!p) return <span className="dk-muted">{tr('Nobody yet')}</span>;
  return <span className="mw-person">{p.id ? <Photo id={p.id} name={p.name} photo={p.photo} size={size || 22} /> : <span className="mw-initial" aria-hidden="true">{(p.name || '?').charAt(0)}</span>}{p.name}</span>;
}

// ── Jobs to do: a card for each job, laid out as the routines' ──
// New → Scheduled → In progress → Done; on hold sits where In progress is.
const STEPS = ['new', 'scheduled', 'in_progress', 'completed'];
const OPEN_STATUSES = ['new', 'scheduled', 'in_progress', 'on_hold'];
function stepOf(status) { return status === 'on_hold' ? 2 : Math.max(0, STEPS.indexOf(status)); }
function daysFrom(a, b) { return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000); }
function shortDay(iso) { return new Date(iso + 'T00:00:00Z').toLocaleDateString(activeIntlLocale(), { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }); }
// The day a job to do is planned for, in words, and how it sits with today
// (late, today, coming; no day yet: how long ago it was asked for).
function jobWhen(o, today) {
  if (!o.scheduledOn) {
    const n = o.daysOpen || 0;
    return { day: tr('No day yet'), due: n === 0 ? tr('asked today') : n === 1 ? tr('asked yesterday') : tr('asked {n} days ago', { n }), tone: n >= 14 ? 'late' : 'none' };
  }
  const n = daysFrom(today, o.scheduledOn);
  return {
    day: shortDay(o.scheduledOn),
    due: n === 0 ? tr('Today') : n === 1 ? tr('Tomorrow') : n === -1 ? tr('1 day late') : n < 0 ? tr('Late by {n} days', { n: -n }) : tr('In {n} days', { n }),
    tone: n < 0 ? 'late' : n === 0 ? 'today' : 'soon'
  };
}
// Planned day (none: last), morning before afternoon before evening, then the oldest request.
function byPlan(a, b) {
  return (a.scheduledOn || '9999').localeCompare(b.scheduledOn || '9999') || partRank(a.timeOfDay) - partRank(b.timeOfDay)
    || a.requestedOn.localeCompare(b.requestedOn) || a.ref.localeCompare(b.ref);
}
function JobSteps({ status }) {
  const at = stepOf(status);
  return (
    <ol className="mw-steps" aria-label={tr('How far along')}>
      {STEPS.map((st, i) => (
        <li key={st} className={i < at ? 'is-past' : i === at ? 'is-now' : ''} aria-current={i === at ? 'step' : undefined}>
          <i aria-hidden="true" /><span>{statusName(i === at ? status : st)}</span>
        </li>
      ))}
    </ol>
  );
}
// How many of each status, as coloured dots (a day's, a place's or a person's jobs).
function StatusMix({ jobs }) {
  const n = {};
  jobs.forEach((o) => { n[o.status] = (n[o.status] || 0) + 1; });
  return <span className="mw-plan-mix">{OPEN_STATUSES.filter((st) => n[st]).map((st) => <span key={st} className={'is-' + st}><i aria-hidden="true" />{n[st]} {statusName(st).toLowerCase()}</span>)}</span>;
}
// The first photo of the problem, small; the rest are counted.
function JobThumb({ job, onOpen }) {
  const paths = jobReportPhotoPaths(job);
  const url = useBlobUrl(paths[0] || null);
  if (!paths.length) return null;
  return (
    <button type="button" className="mw-todo-thumb" onClick={onOpen} aria-label={tr('Photos from when it was added')}>
      {url ? <img src={url} alt="" /> : <span aria-hidden="true">📷</span>}
      {paths.length > 1 && <b>+{paths.length - 1}</b>}
    </button>
  );
}
function TodoCard({ o, today, can, busy, onOpen, onStart, onEdit }) {
  const w = jobWhen(o, today);
  const moves = can.manage || !!(o.mine && o.mine.given);
  const asker = o.requestedBy && o.requestedBy.name;
  const hot = o.priority === 'urgent' || o.priority === 'high';
  return (
    <article className={'mw-todo is-' + o.status + (o.overdue ? ' is-overdue' : '') + (hot ? ' is-hot' : '')}>
      <div className={'mw-todo-when is-' + w.tone}>
        <strong>{w.day}</strong>
        <small>{w.due}</small>
        {o.timeOfDay && <span>{partIcon(o.timeOfDay)} {partName(o.timeOfDay)}</span>}
      </div>
      <div className="mw-todo-main">
        <div className="mw-todo-text">
          <h4><button type="button" className="mw-todo-title" onClick={() => onOpen(o)}>
            <span className="mw-ref">{o.ref}</span> <span aria-hidden="true">{kindsIcon(o)}</span> {o.description}
          </button></h4>
          <div className="mw-todo-tags">
            <JobSteps status={o.status} />
            {o.priority !== 'medium' && <PriorityPill priority={o.priority} />}
            {o.overdue && <span className="mw-late-tag">{tr('Overdue')}</span>}
          </div>
          <p className="mw-todo-meta">
            <span className="mw-todo-place">📍 {o.location || '—'}{o.companyName && o.companyName !== o.location ? <small> · {o.companyName}</small> : null}</span>
            {o.assignedTo ? <Person p={o.assignedTo} size={20} /> : <span className="mw-todo-nobody">👤 {tr('Nobody yet')}</span>}
            <span>{kindsName(o)}</span>
            {asker && <span>🙋 {tr('asked by {name} on {date}', { name: asker, date: askedAt(o) })}</span>}
            {o.daysOpen > 0 && <span>⏳ {o.daysOpen === 1 ? tr('open 1 day') : tr('open {n} days', { n: o.daysOpen })}</span>}
            {o.estimatedCost !== null && <span>💰 ~{money(o.estimatedCost, o.currency)}</span>}
            {o.map && o.map.mapUrl && <a href={o.map.mapUrl} target="_blank" rel="noopener noreferrer">🗺️ {tr('Map')}</a>}
          </p>
          {o.notes && <p className="mw-todo-note">{o.notes}</p>}
        </div>
        <JobThumb job={o} onOpen={() => onOpen(o)} />
      </div>
      <div className="mw-todo-acts">
        {moves && o.status !== 'in_progress' && <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => onStart(o)}>▶ {tr('Start')}</button>}
        {moves && <button type="button" className="btn btn-primary" disabled={busy} onClick={() => onOpen(o, 'done')}>✓ {tr('Done…')}</button>}
        {moves && !o.scheduledOn && <button type="button" className="btn btn-secondary" onClick={() => onOpen(o, 'schedule')}>📅 {tr('Schedule…')}</button>}
        {can.manage && !o.assignedTo && <button type="button" className="btn btn-secondary" onClick={() => onEdit(o)}>👤 {tr('Give it to…')}</button>}
        <button type="button" className="pos-link" onClick={() => onOpen(o)}>{tr('Open')}</button>
        {can.manage && o.assignedTo && <button type="button" className="pos-link" onClick={() => onEdit(o)}>{tr('Edit')}</button>}
      </div>
    </article>
  );
}

function downloadCsv(rows, name) {
  const head = [tr('Work order'), tr('Request date'), tr('Requested by'), tr('Place'), tr('Kind of job'), tr('Description'), tr('Priority'), tr('Status'),
    tr('Given to'), tr('Scheduled'), tr('Completed'), tr('Days taken'), tr('Currency'), tr('Estimated cost'), tr('Actual cost'), tr('Days open'), tr('Notes'), tr('Checked for billing')];
  const cell = (v) => '"' + String(v === null || v === undefined ? '' : v).replace(/"/g, '""') + '"';
  const lines = rows.map((o) => [o.ref, o.requestedOn, whoName(o.requestedBy), o.location, kindsName(o), o.description, priorityName(o.priority), statusName(o.status),
    whoName(o.assignedTo), o.scheduledOn, o.completedOn, o.daysTaken, o.currency, o.estimatedCost, o.actualCost, o.daysOpen, o.notes, o.audited ? '✓' : ''].map(cell).join(','));
  const blob = new Blob(['﻿' + [head.map(cell).join(',')].concat(lines).join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name + '.csv';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ── a bar list: how many, with the open ones picked out ──
function Bars({ rows, label, total, open, onPick, icon }) {
  const max = Math.max(1, ...rows.map(total));
  return (
    <ul className="mw-bars">
      {rows.map((r) => (
        <li key={label(r)}>
          <button type="button" className="mw-bar-row" onClick={onPick ? () => onPick(r) : undefined} disabled={!onPick}>
            <span className="mw-bar-name">{icon && <span aria-hidden="true">{icon(r)}</span>}{label(r)}</span>
            <span className="mw-bar-track" aria-hidden="true">
              <span className="mw-bar-all" style={{ width: (total(r) / max * 100) + '%' }} />
              <span className="mw-bar-open" style={{ width: (open(r) / max * 100) + '%' }} />
            </span>
            <span className="mw-bar-n"><strong>{total(r)}</strong>{open(r) > 0 && <small>{tr('{n} open', { n: open(r) })}</small>}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

// ── the job: everything on it, and what this person can do with it ──
function JobPanel({ job, can, myId, busy, onAct, onEdit, onDelete, onClose, startWith }) {
  const [doing, setDoing] = useState(startWith || null); // 'done' | 'schedule' | 'note'; startWith: opened from a job's card for one of them
  const [day, setDay] = useState(new Date().toISOString().slice(0, 10));
  const [cost, setCost] = useState(job.actualCost === null ? '' : String(job.actualCost));
  const [note, setNote] = useState('');
  const [photos, setPhotos] = useState([]);
  const [part, setPart] = useState(job.timeOfDay || '');
  const given = job.assignedTo && job.assignedTo.id === myId;
  const moves = can.manage || given;
  const asked = job.requestedBy && job.requestedBy.id === myId;
  const go = (status, extra) => onAct(job, { status, ...extra }).then(() => { setDoing(null); setNote(''); });
  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog mw-job" role="dialog" aria-modal="true" aria-labelledby="mw-job-title" onClick={(e) => e.stopPropagation()}>
        <div className="mw-job-top">
          <span className="mw-job-ref">{job.ref}</span>
          <StatusPill status={job.status} />
          <PriorityPill priority={job.priority} />
          {kindsOf(job).map((k) => <Kind key={k} k={k} />)}
          {job.overdue && <span className="mw-late-tag">{tr('Overdue')}</span>}
          {job.audited && <span className="mw-audit-tag">✓ {tr('Checked for billing')}</span>}
        </div>
        <h2 id="mw-job-title" className="mw-job-title">{job.description}</h2>
        <dl className="mw-job-grid">
          <div><dt>{tr('Place')}</dt><dd>📍 {job.location || '—'}{job.companyName && job.companyName !== job.location ? <small> · {job.companyName}</small> : null}{job.map && job.map.mapUrl ? <> · <a href={job.map.mapUrl} target="_blank" rel="noopener noreferrer">🗺️ {tr('Open in Google Maps')}</a></> : null}</dd></div>
          <div><dt>{tr('Asked for by')}</dt><dd><Person p={job.requestedBy && job.requestedBy.name ? job.requestedBy : null} /> <small>{askedAt(job)}</small></dd></div>
          <div><dt>{tr('Given to')}</dt><dd><Person p={job.assignedTo} /></dd></div>
          <div><dt>{tr('Scheduled')}</dt><dd className={job.overdue ? 'is-late' : ''}>{job.scheduledOn ? fmtDate(job.scheduledOn) : '—'}{job.timeOfDay && <small> · {partIcon(job.timeOfDay)} {partName(job.timeOfDay)}</small>}</dd></div>
          <div><dt>{tr('Completed')}</dt><dd>{job.completedOn ? fmtDate(job.completedOn) : '—'}</dd></div>
          <div><dt>{tr('Days open')}</dt><dd>{job.daysOpen === null ? '—' : job.daysOpen}{job.daysTaken !== null && <small> · {job.daysTaken === 0 ? tr('done on its planned day') : tr('{n} days from its planned day', { n: job.daysTaken })}</small>}</dd></div>
          {(job.estimatedCost !== null || job.actualCost !== null) && <div><dt>{tr('Cost')}</dt><dd>{job.estimatedCost !== null && <span>{tr('Estimated')} {money(job.estimatedCost, job.currency)}</span>}{job.actualCost !== null && <strong> {tr('Actual')} {money(job.actualCost, job.currency)}</strong>}</dd></div>}
          {job.routineName && <div><dt>{tr('Routine')}</dt><dd>🔁 {job.routineName}{job.autoMade && <small> · {tr('made by itself as its day came close')}</small>}</dd></div>}
        </dl>
        {job.notes && <p className="mw-job-notes">{job.notes}</p>}
        {job.photos && job.photos.length > 0 && (
          <div className="mw-done-photos">
            <h4>📷 {job.routineId ? tr('Photos of the routine') : tr('Photos from when it was added')}</h4>
            <DonePhotoStrip paths={jobReportPhotoPaths(job)} altFor={(n) => tr('Photo {n}', { n })} />
          </div>
        )}
        {job.donePhotos && job.donePhotos.length > 0 && (
          <div className="mw-done-photos">
            <h4>📷 {tr('Photos of the finished work')}</h4>
            <DonePhotoStrip paths={jobPhotoPaths(job)} />
          </div>
        )}

        {doing === 'done' && (
          <div className="mw-inline">
            <label><span>{tr('Done on')}</span><input type="date" className="input" value={day} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setDay(e.target.value)} /></label>
            <label><span>{tr('Actual cost')} ({job.currency})</span><input className="input" inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} placeholder="0.00" /></label>
            <label className="is-wide"><span>{tr('Note (optional)')}</span><input className="input" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} /></label>
            <div className="is-wide"><DonePhotoField value={photos} onChange={setPhotos} disabled={busy} required={false} /></div>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => go('completed', { completedOn: day, actualCost: cost, note, photos })}>✓ {tr('Mark done')}</button>
          </div>
        )}
        {doing === 'schedule' && (
          <div className="mw-inline">
            <label><span>{tr('Planned for')}</span><input type="date" className="input" value={day} onChange={(e) => setDay(e.target.value)} /></label>
            <label><span>{tr('Time of day')}</span><PartSelect value={part} onChange={setPart} /></label>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => go('scheduled', { scheduledOn: day, timeOfDay: part || null })}>📅 {tr('Schedule')}</button>
          </div>
        )}
        {doing === 'note' && (
          <div className="mw-inline">
            <label className="is-wide"><span>{tr('Note')}</span><input className="input" value={note} maxLength={300} autoFocus onChange={(e) => setNote(e.target.value)} /></label>
            <button type="button" className="btn btn-primary" disabled={busy || !note.trim()} onClick={() => go(job.status, { note })}>{tr('Add note')}</button>
          </div>
        )}

        <div className="mw-job-acts">
          {moves && job.open && <>
            {job.status !== 'in_progress' && <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => go('in_progress')}>▶ {tr('Start the job')}</button>}
            {job.status !== 'on_hold' && <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => go('on_hold')}>⏸ {tr('On hold')}</button>}
            <button type="button" className={'btn btn-secondary' + (doing === 'schedule' ? ' is-on' : '')} onClick={() => setDoing(doing === 'schedule' ? null : 'schedule')}>📅 {tr('Schedule…')}</button>
            <button type="button" className={'btn btn-primary' + (doing === 'done' ? ' is-on' : '')} onClick={() => setDoing(doing === 'done' ? null : 'done')}>✓ {tr('Done…')}</button>
          </>}
          {moves && <button type="button" className="btn btn-secondary" onClick={() => setDoing(doing === 'note' ? null : 'note')}>✎ {tr('Add a note')}</button>}
          {can.manage && !job.open && <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => go('in_progress')}>↺ {tr('Open again')}</button>}
          {(can.manage || (asked && job.status === 'new')) && job.open && <button type="button" className="pos-link is-bad" disabled={busy} onClick={() => { if (window.confirm(tr('Call off {ref}?', { ref: job.ref }))) go('cancelled'); }}>{tr('Call it off')}</button>}
        </div>
        <div className="dialog-actions">
          {can.manage && <button type="button" className="pos-link is-bad" onClick={() => { if (window.confirm(tr('Delete {ref} for good?', { ref: job.ref }))) onDelete(job); }}>{tr('Delete')}</button>}
          {can.manage && <button type="button" className="btn btn-secondary" onClick={() => onEdit(job)}>{tr('Edit')}</button>}
          <button type="button" className="btn btn-primary" onClick={onClose}>{tr('Close')}</button>
        </div>
      </div>
    </div>
  );
}

// A routine done by hand: a photo of the finished work if one is taken.
function RoutineDoneDialog({ routine, busy, onDone, onClose }) {
  const [photos, setPhotos] = useState([]);
  const [note, setNote] = useState('');
  const [day, setDay] = useState(new Date().toISOString().slice(0, 10));
  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog mw-job" role="dialog" aria-modal="true" aria-labelledby="mw-rtd-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="mw-rtd-title" className="mw-job-title">✓ {routine.name}</h2>
        <p className="dk-muted">{tr('Mark it done and its next day moves on. A photo of the finished work is welcome, but not needed.')}</p>
        <div className="mw-inline">
          <label><span>{tr('Done on')}</span><input type="date" className="input" value={day} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setDay(e.target.value)} /></label>
          <label className="is-wide"><span>{tr('Note (optional)')}</span><input className="input" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} /></label>
          <div className="is-wide"><DonePhotoField value={photos} onChange={setPhotos} disabled={busy} required={false} /></div>
        </div>
        <div className="dialog-actions">
          <button type="button" className="btn btn-secondary" onClick={onClose}>{tr('Cancel')}</button>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => onDone({ on: day, note, photos })}>✓ {tr('Mark done')}</button>
        </div>
      </div>
    </div>
  );
}

// The team's phone app: where it is, and — for the work order managers —
// the team code each phone needs once before people sign in with their
// kiosk code (backend myJobsAccess.service.js), with a link that brings it.
// Who sees and works on every job in My Jobs, and who gives jobs out: two
// switches per person (backend myjobs_rights). Managers and supervisors
// (task.manage) already do both by their role.
function RightsSwitch({ on, disabled, label, onChange }) {
  return (
    <label className={'mw-switch' + (disabled ? ' is-fixed' : '')}>
      <input type="checkbox" role="switch" checked={on} disabled={disabled} aria-label={label} onChange={(e) => onChange(e.target.checked)} />
      <span className="mw-switch-track" aria-hidden="true"><span className="mw-switch-thumb" /></span>
    </label>
  );
}
function MyJobsRights({ onClose }) {
  const [people, setPeople] = useState(null);
  const [err, setErr] = useState(null);
  const [q, setQ] = useState('');
  const [busyId, setBusyId] = useState(null);
  const [said, setSaid] = useState(null);
  useEffect(() => { api.get('/maint-work-orders/myjobs-rights').then(setPeople).catch((e) => setErr(e.message)); }, []);
  async function flip(p, field, on) {
    setBusyId(p.id); setErr(null);
    try {
      const out = await api.put('/maint-work-orders/myjobs-rights/' + p.id, { [field]: on });
      setPeople((list) => list.map((x) => (x.id === out.id ? out : x)));
      setSaid(out.giveOut ? tr('{name} sees and works on every job, and gives jobs out.', { name: out.name })
        : out.everyJob ? tr('{name} sees and works on every job.', { name: out.name })
          : tr('{name} sees only their own jobs.', { name: out.name }));
    } catch (e) { setErr(e.message); }
    setBusyId(null);
  }
  // Those switched on first, then the maintenance & IT team, then everyone;
  // the managers, who need no switch, last.
  const rank = (p) => (p.manages ? 3 : p.everyJob ? 0 : p.team ? 1 : 2);
  const shown = useMemo(() => (people || [])
    .filter((p) => !q || matchesQuery(q, p.name, p.position))
    .slice().sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)), [people, q]);
  const onCount = (people || []).filter((p) => p.everyJob && !p.manages).length;
  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog mw-form mw-rights" role="dialog" aria-modal="true" aria-labelledby="mw-rights-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="mw-rights-title">👀 {tr('Who sees every job in My Jobs')}</h2>
        <p className="mw-rights-intro">{tr('Everyone sees the jobs given to them. Switch someone on to let them do more in My Jobs, on their phone:')}</p>
        <ul className="mw-rights-key">
          <li><b>{tr('Every job')}</b> — {tr('the Team tab shows every open job, and they can start it, put it on hold, add notes and mark it done.')}</li>
          <li><b>{tr('Gives jobs out')}</b> — {tr('also adds jobs and routines for others and hands a job to someone else, like a supervisor (in My Jobs only).')}</li>
        </ul>
        <SearchInput value={q} onChange={setQ} placeholder={tr('Search people…')} />
        {err && <p className="mw-app-err" role="alert">{err}</p>}
        {!people && !err && <p className="mw-muted">{tr('Loading…')}</p>}
        {people && (
          <div className="mw-rights-list" role="table" aria-label={tr('Who sees every job in My Jobs')}>
            <div className="mw-rights-row is-head" role="row">
              <span role="columnheader">{tr('Person')}</span>
              <span role="columnheader">{tr('Every job')}</span>
              <span role="columnheader">{tr('Gives jobs out')}</span>
            </div>
            {shown.map((p) => (
              <div key={p.id} className={'mw-rights-row' + (p.manages ? ' is-role' : p.everyJob ? ' is-on' : '')} role="row">
                <span className="mw-rights-who" role="cell">
                  <b>{p.name}</b>
                  <small>
                    {p.position}
                    {p.team && <span className="mw-rights-tag">{tr('Maintenance & IT team')}</span>}
                    {p.manages && <span className="mw-rights-tag is-role">{tr('Manager: by their role')}</span>}
                    {!p.manages && p.everyJob && p.changedBy && <span className="mw-rights-by">{tr('Switched on by {name}', { name: p.changedBy })}</span>}
                  </small>
                </span>
                <span role="cell"><RightsSwitch on={p.manages || p.everyJob} disabled={p.manages || busyId === p.id} label={tr('{name}: every job', { name: p.name })} onChange={(on) => flip(p, 'everyJob', on)} /></span>
                <span role="cell"><RightsSwitch on={p.manages || p.giveOut} disabled={p.manages || busyId === p.id} label={tr('{name}: gives jobs out', { name: p.name })} onChange={(on) => flip(p, 'giveOut', on)} /></span>
              </div>
            ))}
            {!shown.length && <p className="mw-muted">{tr('Nobody by that name.')}</p>}
          </div>
        )}
        <div className="dialog-actions">
          <span className="mw-rights-said" role="status">{said || (onCount ? tr('{n} switched on', { n: onCount }) : '')}</span>
          <button type="button" className="btn btn-primary" onClick={onClose}>{tr('Done')}</button>
        </div>
      </div>
    </div>
  );
}

function MyJobsCard({ manage }) {
  const [rights, setRights] = useState(false);
  const [copied, setCopied] = useState(null);
  const [team, setTeam] = useState(null);
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (manage) api.get('/maint-work-orders/myjobs-team').then(setTeam).catch((e) => setErr(e.message)); }, [manage]);
  const plain = window.location.origin + '/myjobs';
  const link = team ? plain + '?team=' + team.code.replace('-', '') : plain;
  async function copy(what, text) {
    try { await navigator.clipboard.writeText(text); setCopied(what); setTimeout(() => setCopied(null), 2500); } catch { window.prompt(tr('Copy this link:'), text); }
  }
  async function renew() {
    if (!window.confirm(tr('Make a new team code? Every phone signed in with the old one is signed out, and the team needs the new code.'))) return;
    setBusy(true);
    try { setTeam(await api.post('/maint-work-orders/myjobs-team/renew', {})); setErr(null); } catch (e) { setErr(e.message); }
    setBusy(false);
  }
  return (
    <div className="mw-app-card">
      <span className="mw-app-ico" aria-hidden="true">📱</span>
      <div className="mw-app-text">
        <strong>{tr('My Jobs: the team’s phone app')}</strong>
        <small>{manage
          ? tr('Send the team the link: on their phone it brings the team code, and each person signs in with their kiosk code (the 4 digits they clock in with), then adds it to the home screen. Every morning they see the jobs given to them, by morning, afternoon and evening, and mark each one done when it is finished. Routines become work orders by themselves as their day comes close.')
          : tr('Each person opens {link} on their phone, signs in once and adds it to the home screen. Every morning they see the jobs given to them, by morning, afternoon and evening, and mark each one done when it is finished. Routines become work orders by themselves as their day comes close.', { link: plain.replace(/^https?:\/\//, '') })}</small>
        {manage && team && (
          <span className="mw-app-code">{tr('Team code')}: <b>{team.code}</b> <button type="button" className="pos-link" disabled={busy} onClick={renew}>{tr('Make a new one')}</button></span>
        )}
        {err && <span className="mw-app-err" role="alert">{err}</span>}
      </div>
      <div className="mw-app-acts">
        <a className="btn btn-primary" href="/myjobs">{tr('Open My Jobs')}</a>
        <button type="button" className="btn btn-secondary" onClick={() => copy('link', link)}>{copied === 'link' ? '✓ ' + tr('Copied') : manage ? tr('Copy the team’s link') : tr('Copy link')}</button>
        {manage && <button type="button" className="btn btn-secondary" onClick={() => setRights(true)}>👀 {tr('Who sees every job')}</button>}
      </div>
      {rights && <MyJobsRights onClose={() => setRights(false)} />}
    </div>
  );
}

// ── asking for a job, or recording one in full ──
const EMPTY = { description: '', location: '', categories: ['other'], priority: 'medium', status: '', requestedById: '', requestedByName: '', requestedOn: '',
  assignedToId: '', assignedToName: '', scheduledOn: '', timeOfDay: '', completedOn: '', currency: 'GHS', estimatedCost: '', actualCost: '', notes: '' };
// A new job is asked for by whoever adds it (they can pick someone else),
// on the day and at the time it is added; its status moves from its card
// and its window (Start, On hold, Done…), not here.
function JobForm({ job, can, myId, employees, places, busy, onSave, onClose }) {
  const [f, setF] = useState(() => job ? {
    ...EMPTY, description: job.description, location: job.location, categories: kindsOf(job), priority: job.priority, status: job.status,
    requestedById: job.requestedBy && job.requestedBy.id ? job.requestedBy.id : '', requestedByName: job.requestedBy && !job.requestedBy.id ? job.requestedBy.name : '',
    requestedOn: job.requestedOn || '', assignedToId: job.assignedTo && job.assignedTo.id ? job.assignedTo.id : '', assignedToName: job.assignedTo && !job.assignedTo.id ? job.assignedTo.name : '',
    scheduledOn: job.scheduledOn || '', timeOfDay: job.timeOfDay || '', completedOn: job.completedOn || '', currency: job.currency, estimatedCost: job.estimatedCost === null ? '' : String(job.estimatedCost),
    actualCost: job.actualCost === null ? '' : String(job.actualCost), notes: job.notes
  } : { ...EMPTY, requestedById: myId || '' });
  const [photos, setPhotos] = useState([]);
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  const full = can.manage;
  // Property Management's staff and BPL's only (lib/woStaff.js); whoever has it already stays.
  const staff = staffFor(employees, 'property', [job && job.assignedTo && job.assignedTo.id]).sort((a, b) => (a.firstName + a.lastName).localeCompare(b.firstName + b.lastName));
  function save() {
    const body = { description: f.description, location: f.location, categories: f.categories, priority: f.priority, notes: f.notes };
    if (full) Object.assign(body, {
      scheduledOn: f.scheduledOn, timeOfDay: f.timeOfDay || null,
      requestedById: f.requestedById || null, requestedByName: f.requestedById ? '' : f.requestedByName,
      assignedToId: f.assignedToId || null, assignedToName: f.assignedToId ? '' : f.assignedToName,
      currency: f.currency, estimatedCost: f.estimatedCost, actualCost: f.actualCost
    });
    if (full && !job && !f.requestedById && !f.requestedByName) { delete body.requestedById; delete body.requestedByName; }
    // Photos of the problem: only with a new job.
    if (!job && photos.length) body.photos = photos;
    onSave(body);
  }
  const personField = (idKey, nameKey, label) => (
    <label className="mw-field">
      <span>{label}</span>
      <select className="input" value={f[idKey] || (f[nameKey] ? '__name' : '')} onChange={(e) => { set(idKey, e.target.value === '__name' ? '' : e.target.value); if (e.target.value !== '__name') set(nameKey, ''); else set(nameKey, f[nameKey] || ' '); }}>
        <option value="">{tr('Nobody')}</option>
        {staff.map((e) => <option key={e.id} value={e.id}>{e.firstName} {e.lastName}</option>)}
        {f[idKey] && f[idKey] === myId && !staff.some((e) => e.id === myId) && <option value={myId}>{tr('Me')}</option>}
        <option value="__name">{tr('Someone not in the directory…')}</option>
      </select>
      {!f[idKey] && f[nameKey] !== '' && <input className="input" value={f[nameKey].trim() ? f[nameKey] : ''} maxLength={80} placeholder={tr('Their name')} onChange={(e) => set(nameKey, e.target.value)} />}
    </label>
  );
  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog mw-form" role="dialog" aria-modal="true" aria-labelledby="mw-form-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="mw-form-title">{job ? tr('Edit {ref}', { ref: job.ref }) : full ? tr('New job') : tr('Ask for a job')}</h2>
        {!full && <p className="dk-muted wo-small">{tr('Say what is wrong and where. The maintenance team plans it, gives it to someone and you hear when it is done.')}</p>}
        <label className="mw-field">
          <span>{tr('What needs doing?')}</span>
          <textarea className="input" rows={3} value={f.description} maxLength={2000} autoFocus placeholder={tr('Such as: the kitchen tap is leaking')} onChange={(e) => set('description', e.target.value)} />
        </label>
        <label className="mw-field">
          <span>{tr('Where?')}</span>
          <input className="input" list="mw-places" value={f.location} maxLength={80} placeholder={tr('Such as BPL, Star Bar, Poki…')} onChange={(e) => set('location', e.target.value)} />
          <datalist id="mw-places">{places.map((p) => <option key={p} value={p} />)}</datalist>
        </label>
        {!job && (
          <div className="mw-field"><span>{tr('Photos of the problem (optional)')}</span>
            <DonePhotoField value={photos} onChange={setPhotos} disabled={busy} max={MAX_JOB_PHOTOS} label={false} required={false}
              altFor={(n) => tr('Photo {n} of the problem', { n })} />
          </div>
        )}
        <div className="mw-field"><span>{tr('Kind of job')} <small className="dk-muted">{tr('pick all that apply')}</small></span>
          <div className="mw-chips">{KINDS.map((k) => <button key={k} type="button" className={'mw-chip' + (f.categories.includes(k) ? ' is-on' : '')} aria-pressed={f.categories.includes(k)} onClick={() => set('categories', toggleKind(f.categories, k))}><span aria-hidden="true">{kindIcon(k)}</span> {kindName(k)}</button>)}</div>
        </div>
        <div className="mw-field"><span>{tr('How urgent?')}</span>
          <div className="mw-chips">{PRIORITIES.map((p) => <button key={p} type="button" className={'mw-chip is-prio-' + p + (f.priority === p ? ' is-on' : '')} onClick={() => set('priority', p)}>{priorityName(p)}</button>)}</div>
        </div>
        {full && <>
          <div className="mw-two">
            {personField('assignedToId', 'assignedToName', tr('Given to'))}
            <div className="mw-two">
              <label className="mw-field"><span>{tr('Scheduled for')}</span><input type="date" className="input" value={f.scheduledOn} onChange={(e) => set('scheduledOn', e.target.value)} /></label>
              <label className="mw-field"><span>{tr('Time of day')}</span><PartSelect value={f.timeOfDay} onChange={(v) => set('timeOfDay', v)} /></label>
            </div>
          </div>
          <div className="mw-two">
            {personField('requestedById', 'requestedByName', tr('Asked for by'))}
            <div className="mw-field"><span>{tr('Asked for on')}</span><p className="mw-asked-at">{job ? askedAt(job) : tr('Now, when it is added')}</p></div>
          </div>
          <div className="mw-three">
            <label className="mw-field"><span>{tr('Currency')}</span>
              <select className="input" value={f.currency} onChange={(e) => set('currency', e.target.value)}>{CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}</select>
            </label>
            <label className="mw-field"><span>{tr('Estimated cost')}</span><input className="input" inputMode="decimal" value={f.estimatedCost} onChange={(e) => set('estimatedCost', e.target.value)} placeholder="0.00" /></label>
            <label className="mw-field"><span>{tr('Actual cost')}</span><input className="input" inputMode="decimal" value={f.actualCost} onChange={(e) => set('actualCost', e.target.value)} placeholder="0.00" /></label>
          </div>
        </>}
        <label className="mw-field">
          <span>{tr('Notes')}</span>
          <textarea className="input" rows={2} value={f.notes} maxLength={2000} onChange={(e) => set('notes', e.target.value)} />
        </label>
        <div className="dialog-actions">
          <button type="button" className="btn btn-secondary" onClick={onClose}>{tr('Cancel')}</button>
          <button type="button" className="btn btn-primary" disabled={busy || !f.description.trim()} onClick={save}>{busy ? tr('Saving…') : job ? tr('Save') : full ? tr('Add the job') : tr('Send the request')}</button>
        </div>
      </div>
    </div>
  );
}

// ── a routine: what it is, who does it, every how many days ──
function RoutineForm({ routine, employees, places, busy, onSave, onClose }) {
  const r = routine || {};
  const [f, setF] = useState({
    name: r.name || '', description: r.description || '', location: r.location || '', category: r.category || 'other', scheduleNote: r.scheduleNote || '', timeOfDay: r.timeOfDay || '',
    assignedToId: r.assignedTo && r.assignedTo.id ? r.assignedTo.id : '', assignedToName: r.assignedTo && !r.assignedTo.id ? r.assignedTo.name : '',
    everyDays: r.everyDays ? String(r.everyDays) : '', lastDoneOn: r.lastDoneOn || '', nextOn: '', notes: r.notes || '', link: r.link || ''
  });
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  const staff = staffFor(employees, 'property', [r.assignedTo && r.assignedTo.id]).sort((a, b) => (a.firstName + a.lastName).localeCompare(b.firstName + b.lastName));
  const next = f.nextOn || (f.everyDays && f.lastDoneOn ? addDays(f.lastDoneOn, Number(f.everyDays) || 0) : '');
  function save() {
    const body = { ...f, timeOfDay: f.timeOfDay || null, everyDays: f.everyDays === '' ? null : Number(f.everyDays), assignedToId: f.assignedToId || null, assignedToName: f.assignedToId ? '' : f.assignedToName };
    if (!f.nextOn) delete body.nextOn;
    onSave(body);
  }
  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog mw-form" role="dialog" aria-modal="true" aria-labelledby="mw-rt-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="mw-rt-title">{routine ? tr('Edit routine {ref}', { ref: routine.ref }) : tr('New routine job')}</h2>
        <p className="dk-muted wo-small">{tr('A job that comes round again every so many days, such as cleaning the A/C units. Mark it done and its next day moves on by itself.')}</p>
        <div className="mw-two">
          <label className="mw-field"><span>{tr('Name')}</span><input className="input" value={f.name} maxLength={120} autoFocus placeholder={tr('Such as A/C cleaning')} onChange={(e) => set('name', e.target.value)} /></label>
          <label className="mw-field"><span>{tr('Where?')}</span><input className="input" list="mw-rt-places" value={f.location} maxLength={80} onChange={(e) => set('location', e.target.value)} /><datalist id="mw-rt-places">{places.map((p) => <option key={p} value={p} />)}</datalist></label>
        </div>
        <label className="mw-field"><span>{tr('What is done')}</span><textarea className="input" rows={2} value={f.description} maxLength={1000} onChange={(e) => set('description', e.target.value)} /></label>
        <div className="mw-field"><span>{tr('Kind of job')}</span>
          <div className="mw-chips">{KINDS.map((k) => <button key={k} type="button" className={'mw-chip' + (f.category === k ? ' is-on' : '')} onClick={() => set('category', k)}><span aria-hidden="true">{kindIcon(k)}</span> {kindName(k)}</button>)}</div>
        </div>
        <div className="mw-two">
          <label className="mw-field"><span>{tr('Who does it')}</span>
            <select className="input" value={f.assignedToId} onChange={(e) => set('assignedToId', e.target.value)}>
              <option value="">{f.assignedToName ? f.assignedToName : tr('Nobody')}</option>
              {staff.map((e) => <option key={e.id} value={e.id}>{e.firstName} {e.lastName}</option>)}
            </select>
          </label>
          <label className="mw-field"><span>{tr('Time of day')}</span><PartSelect value={f.timeOfDay} onChange={(v) => set('timeOfDay', v)} /></label>
        </div>
        <label className="mw-field"><span>{tr('When in the day or week')}</span><input className="input" value={f.scheduleNote} maxLength={80} placeholder={tr('Such as Wednesday morning')} onChange={(e) => set('scheduleNote', e.target.value)} /></label>
        <div className="mw-three">
          <label className="mw-field"><span>{tr('Every how many days')}</span><input className="input" inputMode="numeric" value={f.everyDays} onChange={(e) => set('everyDays', e.target.value.replace(/\D/g, '').slice(0, 4))} placeholder="30" /></label>
          <label className="mw-field"><span>{tr('Last done')}</span><input type="date" className="input" value={f.lastDoneOn} onChange={(e) => set('lastDoneOn', e.target.value)} /></label>
          <label className="mw-field"><span>{tr('Next time')}</span><input type="date" className="input" value={f.nextOn || next} onChange={(e) => set('nextOn', e.target.value)} /></label>
        </div>
        <div className="mw-two">
          <label className="mw-field"><span>{tr('Notes')}</span><input className="input" value={f.notes} maxLength={1000} onChange={(e) => set('notes', e.target.value)} /></label>
          <label className="mw-field"><span>{tr('Web link')}</span><input className="input" value={f.link} maxLength={500} placeholder="https://" onChange={(e) => set('link', e.target.value)} /></label>
        </div>
        <div className="dialog-actions">
          <button type="button" className="btn btn-secondary" onClick={onClose}>{tr('Cancel')}</button>
          <button type="button" className="btn btn-primary" disabled={busy || !f.name.trim()} onClick={save}>{busy ? tr('Saving…') : tr('Save routine')}</button>
        </div>
      </div>
    </div>
  );
}

// ── the team's Google Sheet into the OS ──
function ImportSheet({ employees, onClose, onDone }) {
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [aliases, setAliases] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const staff = employees.slice().sort((a, b) => (a.firstName + a.lastName).localeCompare(b.firstName + b.lastName));
  const form = useCallback((f) => {
    const fd = new FormData();
    fd.append('file', f);
    const given = {};
    Object.keys(aliases).forEach((k) => { if (aliases[k]) given[k] = aliases[k]; });
    fd.append('aliases', JSON.stringify(given));
    return fd;
  }, [aliases]);
  async function pick(f) {
    setFile(f); setPreview(null); setError(null);
    if (!f) return;
    setBusy(true);
    try { setPreview(await api.upload('/maint-work-orders/import/preview', form(f))); } catch (err) { setError(err.message); } finally { setBusy(false); }
  }
  useEffect(() => {
    if (!file || !preview) return undefined;
    const t = setTimeout(() => { api.upload('/maint-work-orders/import/preview', form(file)).then(setPreview).catch((err) => setError(err.message)); }, 300);
    return () => clearTimeout(t);
  }, [aliases]); // eslint-disable-line react-hooks/exhaustive-deps
  async function run() {
    setBusy(true); setError(null);
    try { onDone(await api.upload('/maint-work-orders/import', form(file))); } catch (err) { setError(err.message); } finally { setBusy(false); }
  }
  const KINDS_READ = { orders: () => tr('work orders'), routines: () => tr('routines'), archived: () => tr('routines put away') };
  const unknown = preview ? preview.names.filter((n) => !n.matched || aliases[n.name]) : [];
  const known = preview ? preview.names.filter((n) => n.matched && !aliases[n.name]) : [];
  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog wo-import mw-import" onClick={(e) => e.stopPropagation()}>
        <h2>{tr('Import the IT work order sheet')}</h2>
        <p className="dk-muted wo-small">{tr('In Google Sheets use File → Download → Microsoft Excel (.xlsx), then choose that file here. The WO Data tab brings the jobs, RT Data the routines, and a tab named Arc… the routines put away. Importing again later adds only what is new and brings the rest up to date.')}</p>
        <label className="wo-drop">
          <input type="file" accept=".xlsx" onChange={(e) => pick(e.target.files && e.target.files[0])} />
          <span className="wo-drop-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 15V4M7.5 8.5 12 4l4.5 4.5M4.5 15v3.5a1.5 1.5 0 0 0 1.5 1.5h12a1.5 1.5 0 0 0 1.5-1.5V15" /></svg></span>
          <span>{file ? file.name : tr('Choose the .xlsx file')}</span>
        </label>
        {busy && !preview && <p className="dk-muted wo-small">{tr('Reading the workbook…')}</p>}
        {error && <div className="error-banner" role="alert">{error}</div>}
        {preview && (
          <div className="wo-import-body">
            <div className="wo-import-heads is-four">
              <div><strong>{preview.orders.add}</strong><span>{tr('new jobs to add')}</span></div>
              <div className={preview.orders.update ? 'is-update' : ''}><strong>{preview.orders.update}</strong><span>{tr('changed on the sheet since: brought up to date')}</span></div>
              <div><strong>{preview.orders.same}</strong><span>{tr('in the OS, nothing new')}</span></div>
              <div><strong>{preview.routines.add + preview.routines.update}</strong><span>{tr('routines to add or bring up to date')}</span></div>
            </div>
            <p className="wo-small">{tr('Tabs read:')} {preview.sheets.map((x) => tr('“{name}” — {kind}, {n} rows', { name: x.name, kind: (KINDS_READ[x.kind] || (() => x.kind))(), n: x.rows })).join(' · ')}</p>
            {Object.keys(preview.byStatus).length > 0 && <div className="wo-import-statuses"><span className="dk-muted wo-small">{tr('New ones:')}</span> {Object.keys(preview.byStatus).map((s) => <span key={s} className="wo-import-status"><StatusPill status={s} /> {preview.byStatus[s]}</span>)}</div>}
            {preview.orders.kept > 0 && <p className="wo-note">{tr('{n} jobs were changed in the OS since the last import: the OS keeps what it has for them.', { n: preview.orders.kept })}</p>}
            {unknown.length > 0 && (
              <section className="wo-import-section is-open">
                <h3 className="wo-small"><strong>{tr('Names not found in the staff directory')}</strong></h3>
                <p className="dk-muted wo-small">{tr('Say who each one is, and the OS remembers it for next time. Left as written, the name still shows on the job.')}</p>
                <ul className="mw-names">
                  {unknown.map((n) => (
                    <li key={n.name}>
                      <strong>{n.name}</strong>
                      <select className="input" value={aliases[n.name] || ''} onChange={(e) => setAliases({ ...aliases, [n.name]: e.target.value })} aria-label={tr('Who is {name}?', { name: n.name })}>
                        <option value="">{tr('Keep as written')}</option>
                        {(n.couldBe || []).length > 0 && <optgroup label={tr('Could be')}>{n.couldBe.map((c) => <option key={'c' + c.id} value={c.id}>{c.name}</option>)}</optgroup>}
                        <optgroup label={tr('Everyone')}>{staff.map((e) => <option key={e.id} value={e.id}>{e.firstName} {e.lastName}</option>)}</optgroup>
                      </select>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {known.length > 0 && <p className="wo-small"><span className="dk-muted">{tr('Matched to staff:')}</span> {known.map((n) => n.name).join(', ')}</p>}
            {preview.places.length > 0 && <p className="wo-small"><span className="dk-muted">{tr('Places:')}</span> {preview.places.map((p) => p.location + (p.ours ? ' ✓' : '')).join(' · ')} <span className="dk-muted">{tr('(✓ one of our companies)')}</span></p>}
          </div>
        )}
        <div className="dialog-actions">
          <button type="button" className="btn btn-secondary" onClick={onClose}>{tr('Cancel')}</button>
          <button type="button" className="btn btn-primary" disabled={!preview || busy || (!preview.orders.add && !preview.orders.update && !preview.routines.add && !preview.routines.update)} onClick={run}>{busy ? tr('Importing…') : tr('Import')}</button>
        </div>
      </div>
    </div>
  );
}

export default function MaintenanceOrders({ myId }) {
  const [data, setData] = useState(null);
  const [employees, setEmployees] = useState([]);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState(() => readPref('bos.mwTab', 'dash'));
  const [openId, setOpenId] = useState(() => new URLSearchParams(window.location.search).get('job') || null);
  const [form, setForm] = useState(null); // { job? }
  // /maintenance?new=1 (the one "+ New WO", components/WoBoards.jsx) opens a
  // new one, also while this page is already open; &from=all: started from
  // the All list, so saving or cancelling goes back there.
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const fromAll = useRef(false);
  useEffect(() => {
    if (params.get('new') !== '1') return;
    fromAll.current = params.get('from') === 'all';
    setForm({});
    const rest = new URLSearchParams(params);
    rest.delete('new'); rest.delete('from');
    setParams(rest, { replace: true });
  }, [params]); // eslint-disable-line react-hooks/exhaustive-deps
  function closeForm() {
    setForm(null);
    if (fromAll.current) { fromAll.current = false; navigate('/work-orders?type=all'); }
  }
  const [routineForm, setRoutineForm] = useState(null); // { routine? }
  const [routineDoing, setRoutineDoing] = useState(null); // a routine being marked done (with its photo)
  const [importing, setImporting] = useState(false);
  const [presenting, setPresenting] = useState(false);
  // All jobs: the filters.
  const [q, setQ] = useState('');
  const [fStatus, setFStatus] = useState('');
  const [fKind, setFKind] = useState('');
  const [fPlace, setFPlace] = useState('');
  const [fWho, setFWho] = useState('');
  const [shown, setShown] = useState(PAGE);
  const [openChip, setOpenChip] = useState('all');
  // Jobs to do: words to find, and how the cards are grouped (day, place, person).
  const [todoQ, setTodoQ] = useState('');
  const [todoGroup, setTodoGroup] = useState(() => readPref('bos.mwTodoGroup', 'day'));
  const [openDo, setOpenDo] = useState(null); // the job opened from its card to mark done or schedule
  const [billOnly, setBillOnly] = useState(false);

  const load = useCallback(() => api.get('/maint-work-orders').then(setData).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); api.get('/employees').then((list) => setEmployees(list.filter((e) => e.status !== 'terminated'))).catch(() => {}); }, [load]);
  function pickTab(t) { setTab(t); writePref('bos.mwTab', t); }
  function say(text) { setNotice(text); setTimeout(() => setNotice(null), 4000); }

  async function act(fn, text) {
    setBusy(true); setError(null);
    try { const out = await fn(); await load(); if (text) say(text); return out; } catch (e) { setError(e.message); throw e; } finally { setBusy(false); }
  }
  const moveJob = (job, body) => { setOpenDo(null); return act(() => api.post('/maint-work-orders/' + job.id + '/status', body), tr('{ref} is now {status}.', { ref: job.ref, status: statusName(body.status).toLowerCase() })).catch(() => {}); };
  // A new job like one already open at that place is refused (the server's
  // woDuplicates.js): asked whether it is a separate job, it is sent again.
  const postJob = (body) => api.post('/maint-work-orders', body).catch((e) => {
    if (e.code !== 'duplicate' || !window.confirm(e.message + '\n\n' + tr('Is it a separate job? OK saves it anyway.'))) throw e;
    return api.post('/maint-work-orders', { ...body, allowDuplicate: true });
  });
  const saveJob = (body) => act(() => (form.job ? api.patch('/maint-work-orders/' + form.job.id, body) : postJob(body)),
    form.job ? tr('{ref} saved.', { ref: form.job.ref }) : data.can.manage ? tr('Job added.') : tr('Your request is in: the maintenance team has been told.'))
    .then((o) => {
      setForm(null);
      if (fromAll.current) { fromAll.current = false; navigate('/work-orders?made=' + encodeURIComponent((o && o.ref) || '')); return; }
      if (o && o.id) setOpenId(o.id);
    }).catch(() => {});
  const deleteJob = (job) => act(() => api.del('/maint-work-orders/' + job.id), tr('{ref} deleted.', { ref: job.ref })).then(() => setOpenId(null)).catch(() => {});
  const audit = (job, on) => act(() => api.post('/maint-work-orders/' + job.id + '/audit', { audited: on })).catch(() => {});
  const saveRoutine = (body) => act(() => (routineForm.routine ? api.patch('/maint-work-orders/routines/' + routineForm.routine.id, body) : api.post('/maint-work-orders/routines', body)), tr('Routine job saved.'))
    .then(() => setRoutineForm(null)).catch(() => {});
  const routineDone = (r, body) => act(() => api.post('/maint-work-orders/routines/' + r.id + '/done', body), tr('{name} done today: next time moved on.', { name: r.name })).then(() => setRoutineDoing(null));
  const routineOrder = (r) => act(() => api.post('/maint-work-orders/routines/' + r.id + '/order', {}), tr('A work order is made for {name}.', { name: r.name })).then((o) => o && setOpenId(o.id)).catch(() => {});
  const routineArchive = (r, on) => act(() => api.post('/maint-work-orders/routines/' + r.id + '/archive', { archived: on }), on ? tr('{name} put away.', { name: r.name }) : tr('{name} brought back.', { name: r.name })).catch(() => {});

  const orders = useMemo(() => (data ? data.orders : []), [data]);
  const today = data ? data.today : new Date().toISOString().slice(0, 10);
  const weekAgo = addDays(today, -7);
  // Jobs to do leave out the work orders the routines make: those are on the routines tab.
  const open = orders.filter((o) => o.open && !o.routineId);
  const routineOpen = orders.filter((o) => o.open && o.routineId);
  const lastWeek = orders.filter((o) => o.status === 'completed' && o.completedOn >= weekAgo);
  const done = orders.filter((o) => o.status === 'completed');
  const places = data ? data.options.places : [];
  const people = useMemo(() => Array.from(new Set(orders.map((o) => whoName(o.assignedTo)).filter(Boolean))).sort(), [orders]);

  if (!data) return <div className="dk wo mw">{error ? <div className="error-banner" role="alert">{error}</div> : <p className="dk-muted">{tr('Loading…')}</p>}</div>;
  const s = data.summary;
  // The open-job numbers, without the routines' work orders (as the Jobs to do tab).
  const js = { open: open.length, overdue: 0, unassigned: 0, openByPriority: {} };
  open.forEach((o) => { if (o.overdue) js.overdue++; if (!o.assignedTo) js.unassigned++; js.openByPriority[o.priority] = (js.openByPriority[o.priority] || 0) + 1; });
  const can = data.can;
  const job = openId ? orders.find((o) => o.id === openId) : null;
  const routines = data.routines.filter((r) => !r.archived);
  const putAway = data.routines.filter((r) => r.archived);
  const firstCurrency = Object.keys(s.actual)[0];

  function showAll(filter) {
    setFStatus(filter.status || ''); setFKind(filter.kind || ''); setFPlace(filter.place || ''); setFWho(filter.who || ''); setQ(''); setShown(PAGE);
    pickTab('all');
  }
  const tiles = [
    { icon: 'wrench', value: String(js.open), label: tr('open jobs'), note: js.unassigned ? tr('{n} not given to anyone', { n: js.unassigned }) : tr('all given to someone'), onClick: () => pickTab('open'), active: tab === 'open' },
    { icon: 'warn', value: String(js.overdue), label: tr('overdue'), note: tr('still open after their planned day'), tone: js.overdue ? 'late' : '', onClick: () => { setOpenChip('late'); pickTab('open'); } },
    { icon: 'check', value: String(s.doneLast7), label: tr('done this week'), note: tr('{n} asked for in the same 7 days', { n: s.askedLast7 }), onClick: () => pickTab('week'), active: tab === 'week' },
    { icon: 'clock', value: s.avgDaysToClose === null ? '—' : String(s.avgDaysToClose), label: tr('days to close'), note: tr('on average, jobs done in the last 90 days') },
    { icon: 'calendar', value: String(s.routinesLate + s.routinesDueWeek), label: tr('routines due'), note: s.routinesLate ? (s.routinesLate === 1 ? tr('1 past its next day') : tr('{n} past their next day', { n: s.routinesLate })) : tr('in the next 7 days'), tone: s.routinesLate ? 'late' : '', onClick: () => pickTab('routines'), active: tab === 'routines' },
    { icon: 'cash', value: firstCurrency ? moneyShort(s.actual[firstCurrency], firstCurrency) : '—', label: tr('spent on jobs'), note: firstCurrency ? moneyMap(s.actual) : tr('actual costs recorded'), onClick: () => pickTab('billing'), active: tab === 'billing' }
  ];

  const insights = [];
  if (js.overdue) insights.push({ tone: 'bad', icon: 'warn', text: js.overdue === 1 ? tr('1 job is still open after its planned day.') : tr('{n} jobs are still open after their planned day.', { n: js.overdue }), action: { label: tr('Show them'), run: () => { setOpenChip('late'); pickTab('open'); } } });
  if (js.openByPriority.urgent) insights.push({ tone: 'bad', icon: 'warn', text: js.openByPriority.urgent === 1 ? tr('1 urgent job open.') : tr('{n} urgent jobs open.', { n: js.openByPriority.urgent }), action: { label: tr('Show them'), run: () => { setOpenChip('urgent'); pickTab('open'); } } });
  if (js.unassigned) insights.push({ tone: 'warn', icon: 'people', text: js.unassigned === 1 ? tr('1 open job is not given to anyone yet.') : tr('{n} open jobs are not given to anyone yet.', { n: js.unassigned }), action: { label: tr('Show them'), run: () => { setOpenChip('nobody'); pickTab('open'); } } });
  if (s.routinesLate) insights.push({ tone: 'warn', icon: 'calendar', text: s.routinesLate === 1 ? tr('1 routine is past its next day.') : tr('{n} routines are past their next day.', { n: s.routinesLate }), action: { label: tr('Routine jobs'), run: () => pickTab('routines') } });
  if (can.manage && s.toAudit) insights.push({ tone: 'info', icon: 'receipt', text: s.toAudit === 1 ? tr('1 done job not yet checked for billing.') : tr('{n} done jobs not yet checked for billing.', { n: s.toAudit }), action: { label: tr('Billing'), run: () => { setBillOnly(true); pickTab('billing'); } } });
  const oldest = open.slice().sort((a, b) => b.daysOpen - a.daysOpen)[0];
  if (oldest && oldest.daysOpen >= 14) insights.push({ tone: 'info', icon: 'clock', text: tr('The oldest open job, {ref} at {place}, has waited {n} days.', { ref: oldest.ref, place: oldest.location || '—', n: oldest.daysOpen }), action: { label: tr('Open it'), run: () => setOpenId(oldest.id) } });

  // Jobs to do: the chip picked (with how many each would show) and the words to find.
  const chipOk = {
    all: () => true, late: (o) => o.overdue, urgent: (o) => o.priority === 'urgent' || o.priority === 'high', nobody: (o) => !o.assignedTo,
    mine: (o) => !!(o.mine && o.mine.given), new: (o) => o.status === 'new', scheduled: (o) => o.status === 'scheduled', in_progress: (o) => o.status === 'in_progress', on_hold: (o) => o.status === 'on_hold'
  };
  const chips = [['all', tr('All')], ['late', tr('Overdue')], ['urgent', tr('Urgent and high')], ['nobody', tr('Not given to anyone')], ['mine', tr('Given to me')]]
    .concat(OPEN_STATUSES.map((st) => [st, statusName(st)]))
    .map(([k, label]) => ({ k, label, n: open.filter(chipOk[k] || chipOk.all).length }))
    .filter((c) => c.k === 'all' || c.n > 0 || c.k === openChip);
  // Open jobs by their planned day (no day yet: last), then the morning,
  // afternoon and evening of it, then by place; in each place the oldest
  // request first. Or by place, or by who has them, each by planned day.
  const openShown = open.filter(chipOk[openChip] || chipOk.all)
    .filter((o) => !todoQ || matchesQuery(todoQ, o.ref, o.description, o.location, o.companyName, whoName(o.assignedTo), whoName(o.requestedBy), o.notes))
    .sort((a, b) => a.requestedOn.localeCompare(b.requestedOn) || a.ref.localeCompare(b.ref));
  const openDays = byDayPartPlace(openShown, (o) => o.scheduledOn || null);
  const todoGroups = [];
  if (todoGroup === 'place' || todoGroup === 'person') {
    const m = new Map();
    openShown.slice().sort(byPlan).forEach((o) => {
      const k = todoGroup === 'place' ? (o.location || '—') : (o.assignedTo ? o.assignedTo.name : '');
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(o);
    });
    // Places A to Z; people A to Z with the jobs nobody has yet first.
    Array.from(m.keys()).sort((a, b) => (a === '' ? -1 : b === '' ? 1 : a.localeCompare(b))).forEach((k) => {
      const jobs = m.get(k);
      todoGroups.push({ key: k || 'nobody', place: todoGroup === 'place' ? k : null, person: todoGroup === 'person' && k ? jobs[0].assignedTo : null, jobs, late: jobs.filter((o) => o.overdue).length });
    });
  }
  function pickGroup(g) { setTodoGroup(g); writePref('bos.mwTodoGroup', g); }
  const openJob = (o, what) => { setOpenDo(what || null); setOpenId(o.id); };
  const card = (o) => <TodoCard key={o.id} o={o} today={today} can={can} busy={busy} onOpen={openJob} onStart={(x) => moveJob(x, { status: 'in_progress' })} onEdit={(x) => setForm({ job: x })} />;
  const dayTitle = (d) => {
    if (!d) return tr('No day set yet');
    const name = d === today ? tr('Today') : d === addDays(today, 1) ? tr('Tomorrow') : d === addDays(today, -1) ? tr('Yesterday')
      : new Date(d + 'T00:00:00Z').toLocaleDateString(activeIntlLocale(), { weekday: 'long', timeZone: 'UTC' });
    return name + ' · ' + fmtDate(d);
  };
  function copyOpen() {
    const text = tr('Jobs to do') + ' (' + fmtDate(today) + ')\n' + openDays.map((d) => '\n== ' + dayTitle(d.day) + (d.day && d.day < today ? ' (' + tr('Late') + ')' : '') + ' ==' +
      d.parts.map((pt) => '\n' + partName(pt.part) + pt.places.map((pl) => '\n  ' + pl.place + '\n' + pl.jobs.map((o) => '  • ' + o.description + ' — ' + statusName(o.status).toLowerCase() + (o.assignedTo ? ', ' + o.assignedTo.name : '')).join('\n')).join('')).join('')).join('\n');
    navigator.clipboard.writeText(text).then(() => say(tr('Copied: paste it in WhatsApp or an email.'))).catch(() => setError(tr('Could not copy here: select the list and copy it by hand.')));
  }
  // Routine work orders open but not on a routine card (its routine put away, or an older one).
  const cardOrders = new Set(routines.map((r) => r.openOrderId).filter(Boolean));
  const routineLoose = routineOpen.filter((o) => !cardOrders.has(o.id));

  // The last 7 days, as the sheet's Last 7 tab: by place.
  const weekPlaces = {};
  lastWeek.forEach((o) => { (weekPlaces[o.location || '—'] = weekPlaces[o.location || '—'] || []).push(o); });
  const weekKeys = Object.keys(weekPlaces).sort((a, b) => a.localeCompare(b));
  function copyWeek() {
    const text = tr('Done in the last 7 days') + ' (' + fmtDate(weekAgo) + ' – ' + fmtDate(today) + ')\n' + weekKeys.map((p) => '\n' + p + '\n' + weekPlaces[p].map((o) => '• ' + o.description + (o.assignedTo ? ' — ' + o.assignedTo.name : '')).join('\n')).join('\n');
    navigator.clipboard.writeText(text).then(() => say(tr('Copied: paste it in WhatsApp or an email.'))).catch(() => setError(tr('Could not copy here: select the list and copy it by hand.')));
  }

  // Every job, as the sheet's WO Data tab.
  const all = orders.filter((o) => (!fStatus || (fStatus === 'open' ? o.open : o.status === fStatus)) && (!fKind || kindsOf(o).includes(fKind)) && (!fPlace || o.location === fPlace)
    && (!fWho || whoName(o.assignedTo) === fWho) && (!q || matchesQuery(q, o.ref, o.description, o.location, whoName(o.assignedTo), whoName(o.requestedBy), o.notes)));

  // Billing: done jobs by the month they were done, newest first.
  const billRows = done.filter((o) => !billOnly || !o.audited).sort((a, b) => b.completedOn.localeCompare(a.completedOn) || b.ref.localeCompare(a.ref));
  const months = [];
  billRows.forEach((o) => { const m = o.completedOn.slice(0, 7); const last = months[months.length - 1]; if (last && last.m === m) last.rows.push(o); else months.push({ m, rows: [o] }); });

  const row = (o, cols) => (
    <tr key={o.id} className={'mw-row' + (o.overdue ? ' is-late' : '')} onClick={() => setOpenId(o.id)} tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter') setOpenId(o.id); }}>
      {cols(o)}
    </tr>
  );

  return (
    <div className="dk wo mw">
      {error && <div className="error-banner" role="alert">{error}</div>}
      {notice && <div className="mw-toast" role="status">✅ {notice}</div>}

      <WoBanner
        eyebrow={new Date().toLocaleDateString(activeIntlLocale(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
        title={tr('Property Mgmt. WO')}
        sub={can.seeAll
          ? tr('Every job around our places — IT, electrical, plumbing, A/C and the rest: who asked, who is on it, what is late, and the routines that come round. Press a number to see those jobs.')
          : tr('The jobs you asked for and the ones given to you. Ask for a job when something needs fixing: the maintenance team plans it and you hear when it is done.')}
        actions={<>
          {can.manage && <button type="button" className="btn btn-secondary" onClick={() => setRoutineForm({})}>{tr('+ New routine')}</button>}
          {can.manage && <button type="button" className="btn btn-secondary" onClick={() => setImporting(true)}>{tr('Import from the sheet')}</button>}
          <button type="button" className="btn btn-secondary wo-present-btn" onClick={() => setPresenting(true)} title={tr('This week’s jobs done, still open and coming up, as slides for the Saturday meeting')}>
            <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z" /></svg>
            {tr('Saturday review')}
          </button>
        </>}
        tiles={tiles} />

      <nav className="mw-tabs" aria-label={tr('Maintenance views')}>
        {TABS.map(([k, label]) => {
          const n = k === 'open' ? js.open : k === 'week' ? lastWeek.length : k === 'all' ? orders.length : k === 'routines' ? s.routinesLate + s.routinesDueWeek : k === 'billing' && can.manage ? s.toAudit : 0;
          return (
            <button key={k} type="button" className={'mw-tab' + (tab === k ? ' is-on' : '')} aria-current={tab === k ? 'page' : undefined} onClick={() => pickTab(k)}>
              {label()}{n > 0 && <span className={'mw-tab-n' + ((k === 'routines' && s.routinesLate) || (k === 'open' && js.overdue) ? ' is-late' : '')}>{n}</span>}
            </button>
          );
        })}
      </nav>

      {tab === 'dash' && (
        <>
          <MyJobsCard manage={can.manage} />
          <nav className="mw-flow" aria-label={tr('Jobs by status')}>
            {FLOW.map((st, i) => (
              <Fragment key={st}>
                <button type="button" className={'mw-flow-node is-' + st + (s.byStatus[st] ? '' : ' is-zero')} onClick={() => showAll({ status: st })}>
                  <span className="mw-flow-n">{s.byStatus[st] || 0}</span>
                  <span className="mw-flow-label">{statusName(st)}</span>
                </button>
                {i < FLOW.length - 1 && <span className="mw-flow-arrow" aria-hidden="true">→</span>}
              </Fragment>
            ))}
          </nav>
          <Insights items={insights} />
          <div className="mw-grid">
            <Section card title={tr('Open jobs by priority')} sub={tr('How urgent the open jobs are.')}>
              <ul className="mw-prio-list">
                {PRIORITIES.slice().reverse().map((p) => {
                  const n = js.openByPriority[p] || 0;
                  return (
                    <li key={p} className={'is-' + p}>
                      <PriorityPill priority={p} />
                      <span className="mw-bar-track" aria-hidden="true"><span className="mw-bar-open" style={{ width: (n / Math.max(1, js.open) * 100) + '%' }} /></span>
                      <strong>{n}</strong>
                    </li>
                  );
                })}
              </ul>
            </Section>
            <Section card title={tr('Kinds of job')} sub={tr('Every job by its kind; the darker part is still open. Press one to see its jobs.')}>
              <Bars rows={s.byCategory} label={(r) => kindName(r.key)} icon={(r) => kindIcon(r.key)} total={(r) => r.total} open={(r) => r.open} onPick={(r) => showAll({ kind: r.key })} />
            </Section>
            <Section card title={tr('Places')} sub={tr('Where the jobs are. Press a place to see its jobs.')}>
              <Bars rows={s.byLocation.slice(0, 10)} label={(r) => r.location} total={(r) => r.total} open={(r) => r.open} onPick={(r) => showAll({ place: r.location })} />
            </Section>
            <Section card title={tr('Who does them')} sub={tr('Open jobs, late ones, and jobs done in the last 30 days.')}>
              {s.byPerson.length ? (
                <ul className="mw-people">
                  {s.byPerson.slice(0, 8).map((p) => (
                    <li key={p.id || p.name}>
                      <button type="button" onClick={() => showAll({ who: p.name, status: 'open' })}>
                        <Person p={p} size={30} />
                        <span className="mw-people-n"><strong>{p.open}</strong><small>{tr('to do')}</small></span>
                        <span className={'mw-people-n' + (p.late ? ' is-late' : '')}><strong>{p.late}</strong><small>{tr('overdue')}</small></span>
                        <span className="mw-people-n"><strong>{p.doneLast30}</strong><small>{tr('done, 30 days')}</small></span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : <p className="dk-muted">{tr('No jobs given to anyone yet.')}</p>}
            </Section>
          </div>
        </>
      )}

      {tab === 'open' && (
        <Section title={tr('Jobs to do')} sub={tr('Everything not done yet, one card each as the routines: by day, then morning, afternoon and evening, then place — or by place, or by who has them. Start a job or mark it done from its card. Routine jobs are on the Routine jobs tab.')}
          action={openShown.length > 0 && <button type="button" className="btn btn-secondary" onClick={copyOpen}>📋 {tr('Copy as text')}</button>}>
          <div className="mw-todo-bar">
            <div className="mw-todo-chips" role="group" aria-label={tr('Show')}>
              {chips.map((c) => (
                <button key={c.k} type="button" className={'mw-todo-chip' + (OPEN_STATUSES.includes(c.k) ? ' is-' + c.k : c.k === 'late' || c.k === 'urgent' ? ' is-hot' : '') + (openChip === c.k ? ' is-on' : '')}
                  aria-pressed={openChip === c.k} onClick={() => setOpenChip(c.k)}>
                  {(OPEN_STATUSES.includes(c.k) || c.k === 'late' || c.k === 'urgent') && <i aria-hidden="true" />}{c.label}<b>{c.n}</b>
                </button>
              ))}
            </div>
            <div className="mw-todo-find">
              <SearchInput value={todoQ} onChange={setTodoQ} placeholder={tr('Search jobs, places, people…')} />
              <div className="mw-todo-group" role="group" aria-label={tr('Group the jobs')}>
                {[['day', '📅', tr('By day')], ['place', '📍', tr('By place')], ['person', '👤', tr('By person')]].map(([g, icon, label]) => (
                  <button key={g} type="button" className={todoGroup === g ? 'is-on' : ''} aria-pressed={todoGroup === g} onClick={() => pickGroup(g)}><span aria-hidden="true">{icon}</span> {label}</button>
                ))}
              </div>
            </div>
            {(openChip !== 'all' || todoQ) && open.length > 0 && <p className="dk-muted wo-small">{tr('{n} of {total} jobs', { n: openShown.length, total: open.length })}</p>}
          </div>
          {!openShown.length ? <p className="mw-empty">{todoQ ? tr('No jobs match.') : '🎉 ' + tr('Nothing here: every job like this is done.')}</p> : todoGroup === 'day' ? (
            <div className="mw-plan">
              {openDays.map((d) => {
                const jobs = d.parts.flatMap((pt) => pt.places.flatMap((pl) => pl.jobs));
                return (
                  <section key={d.day || 'none'} className={'mw-plan-day' + (d.day && d.day < today ? ' is-late' : '') + (d.day === today ? ' is-today' : '')}>
                    <h3 className="mw-plan-title">📅 {dayTitle(d.day)} <small>{jobs.length}</small>{d.day && d.day < today && <span className="mw-late-tag">{tr('Late')}</span>}<StatusMix jobs={jobs} /></h3>
                    {d.parts.map((pt) => (
                      <div key={pt.part || 'any'} className={'mw-part is-' + (pt.part || 'any')}>
                        <h4 className="mw-part-title"><span aria-hidden="true">{partIcon(pt.part)}</span> {partName(pt.part)} <small>{pt.places.reduce((n, pl) => n + pl.jobs.length, 0)}</small></h4>
                        <div className="mw-todo-list">{pt.places.flatMap((pl) => pl.jobs).map(card)}</div>
                      </div>
                    ))}
                  </section>
                );
              })}
            </div>
          ) : (
            <div className="mw-plan">
              {todoGroups.map((g) => (
                <section key={g.key} className="mw-plan-day">
                  <h3 className="mw-plan-title">
                    {g.place !== null ? <>📍 {g.place}</> : g.person ? <Person p={g.person} size={26} /> : <>👤 {tr('Nobody yet')}</>}
                    <small>{g.jobs.length}</small>
                    {g.late > 0 && <span className="mw-late-tag">{g.late === 1 ? tr('1 overdue') : tr('{n} overdue', { n: g.late })}</span>}
                    <StatusMix jobs={g.jobs} />
                  </h3>
                  <div className="mw-todo-list">{g.jobs.map(card)}</div>
                </section>
              ))}
            </div>
          )}
        </Section>
      )}

      {tab === 'week' && (
        <Section title={tr('Done in the last 7 days')} sub={tr('{from} to {to}, by place, as the sheet’s Last 7 tab: ready for the weekly review.', { from: fmtDate(weekAgo), to: fmtDate(today) })}
          action={lastWeek.length > 0 && <button type="button" className="btn btn-secondary" onClick={copyWeek}>📋 {tr('Copy as text')}</button>}>
          {!lastWeek.length ? <p className="mw-empty">{tr('No jobs done in the last 7 days.')}</p> : (
            <div className="mw-week">
              {weekKeys.map((p) => (
                <article key={p} className="mw-week-place">
                  <h4>📍 {p} <small>{weekPlaces[p].length}</small></h4>
                  <ul>
                    {weekPlaces[p].map((o) => (
                      <li key={o.id}><button type="button" onClick={() => setOpenId(o.id)}>
                        <span className="mw-week-tick" aria-hidden="true">✓</span>
                        <strong className="mw-week-desc">{o.description}</strong>
                        <small className="mw-week-kind">{kindsIcon(o)} {kindsName(o)}</small>
                        <small className="mw-week-who">{o.assignedTo ? o.assignedTo.name : tr('Nobody yet')}</small>
                        <small className="mw-week-date">{fmtDate(o.completedOn)}</small>
                      </button></li>
                    ))}
                  </ul>
                </article>
              ))}
            </div>
          )}
        </Section>
      )}

      {tab === 'all' && (
        <Section title={tr('Every job')} sub={tr('Every job, newest request first, with the sheet’s columns. Press a job to open it.')}
          action={<button type="button" className="btn btn-secondary" onClick={() => downloadCsv(all, 'maintenance-work-orders')}>⬇ {tr('Download CSV')}</button>}>
          <div className="mw-filters">
            <SearchInput value={q} onChange={(v) => { setQ(v); setShown(PAGE); }} placeholder={tr('Search jobs, places, people…')} />
            <select className="input" value={fStatus} onChange={(e) => { setFStatus(e.target.value); setShown(PAGE); }} aria-label={tr('Status')}>
              <option value="">{tr('Every status')}</option><option value="open">{tr('Open (not done)')}</option>
              {STATUSES.map((st) => <option key={st} value={st}>{statusName(st)}</option>)}
            </select>
            <select className="input" value={fKind} onChange={(e) => { setFKind(e.target.value); setShown(PAGE); }} aria-label={tr('Kind of job')}>
              <option value="">{tr('Every kind')}</option>{KINDS.map((k) => <option key={k} value={k}>{kindIcon(k)} {kindName(k)}</option>)}
            </select>
            <select className="input" value={fPlace} onChange={(e) => { setFPlace(e.target.value); setShown(PAGE); }} aria-label={tr('Place')}>
              <option value="">{tr('Every place')}</option>{places.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
            <select className="input" value={fWho} onChange={(e) => { setFWho(e.target.value); setShown(PAGE); }} aria-label={tr('Given to')}>
              <option value="">{tr('Everyone')}</option>{people.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </div>
          <p className="dk-muted wo-small">{tr('{n} of {total} jobs', { n: all.length, total: orders.length })}</p>
          {!all.length ? <p className="mw-empty">{tr('No jobs match.')}</p> : (
            <div className="mw-table-wrap">
              <table className="mw-table is-wide">
                <thead><tr><th>{tr('WO')}</th><th>{tr('Asked on')}</th><th>{tr('Asked by')}</th><th>{tr('Place')}</th><th>{tr('Kind')}</th><th>{tr('Description')}</th><th>{tr('Priority')}</th><th>{tr('Status')}</th><th>{tr('Given to')}</th><th>{tr('Scheduled')}</th><th>{tr('Completed')}</th><th className="is-num">{tr('Days')}</th><th className="is-num">{tr('Cost')}</th><th className="is-num">{tr('Days open')}</th></tr></thead>
                <tbody>
                  {all.slice(0, shown).map((o) => row(o, (x) => <>
                    <td className="mw-ref">{x.ref}</td>
                    <td>{fmtDate(x.requestedOn)}</td>
                    <td>{whoName(x.requestedBy)}</td>
                    <td>{x.location}</td>
                    <td title={kindsName(x)}>{kindsIcon(x)}</td>
                    <td className="mw-desc">{x.description}</td>
                    <td><PriorityPill priority={x.priority} /></td>
                    <td><StatusPill status={x.status} /></td>
                    <td>{whoName(x.assignedTo)}</td>
                    <td className={x.overdue ? 'is-late' : ''}>{x.scheduledOn ? fmtDate(x.scheduledOn) : ''}</td>
                    <td>{x.completedOn ? fmtDate(x.completedOn) : ''}</td>
                    <td className="is-num">{x.daysTaken === null ? '' : x.daysTaken}</td>
                    <td className="is-num">{x.actualCost !== null ? money(x.actualCost, x.currency) : x.estimatedCost !== null ? <span className="dk-muted">~{money(x.estimatedCost, x.currency)}</span> : ''}</td>
                    <td className="is-num">{x.daysOpen === null ? '' : x.daysOpen}</td>
                  </>))}
                </tbody>
              </table>
            </div>
          )}
          {all.length > shown && <button type="button" className="btn btn-secondary mw-more" onClick={() => setShown(shown + PAGE)}>{tr('Show {n} more', { n: Math.min(PAGE, all.length - shown) })}</button>}
        </Section>
      )}

      {tab === 'routines' && (
        <Section title={tr('Routine jobs')} sub={tr('Jobs that come round every so many days, the next one first. Mark one done and its next day moves on; or make it a work order to plan and give out.')}
          action={can.manage && <button type="button" className="btn btn-primary" onClick={() => setRoutineForm({})}>{tr('+ New routine')}</button>}>
          {!routines.length ? <p className="mw-empty">{tr('No routines yet.')}</p> : (
            <div className="mw-routines">
              {routines.map((r) => {
                const mine = r.assignedTo && r.assignedTo.id === myId;
                return (
                  <article key={r.id} className={'mw-rt' + (r.late ? ' is-late' : r.dueIn !== null && r.dueIn <= 7 ? ' is-soon' : '')}>
                    <div className="mw-rt-when">
                      <strong>{r.nextOn ? fmtDate(r.nextOn) : '—'}</strong>
                      <small>{dueWords(r)}</small>
                    </div>
                    <div className="mw-rt-main">
                      <h4><span className="mw-ref">{r.ref}</span> {kindIcon(r.category)} {r.name}</h4>
                      {r.description && <p>{r.description}</p>}
                      <p className="mw-rt-meta">
                        {r.location && <span>📍 {r.location}</span>}
                        {r.assignedTo && <span>👤 {r.assignedTo.name}</span>}
                        <span>🔁 {r.everyDays ? tr('every {n} days', { n: r.everyDays }) : tr('not repeating yet')}</span>
                        {r.scheduleNote && <span>🕘 {r.scheduleNote}</span>}
                        <span>{r.lastDoneOn ? tr('last done {date}', { date: fmtDate(r.lastDoneOn) }) : tr('never done yet')}</span>
                      </p>
                      {r.notes && <p className="dk-muted wo-small">{r.notes}</p>}
                      {r.link && <a className="wo-small" href={r.link} target="_blank" rel="noreferrer">🔗 {tr('Web link')}</a>}
                      {r.openOrderId && (() => {
                        const wo = orders.find((o) => o.id === r.openOrderId);
                        return wo ? (
                          <p className="mw-rt-wo">
                            <span>{tr('Work order')} <span className="mw-ref">{wo.ref}</span></span>
                            <StatusPill status={wo.status} />
                            <span>👤 {wo.assignedTo ? wo.assignedTo.name : tr('Nobody yet')}</span>
                            {wo.scheduledOn && <span className={wo.overdue ? 'is-late' : ''}>🗓 {fmtDate(wo.scheduledOn)}</span>}
                          </p>
                        ) : null;
                      })()}
                    </div>
                    <div className="mw-rt-acts">
                      {(can.manage || mine) && !r.openOrderId && <button type="button" className="btn btn-primary" disabled={busy} onClick={() => setRoutineDoing(r)}>✓ {tr('Done today')}</button>}
                      {r.openOrderId && (can.manage || mine) && <button type="button" className="btn btn-secondary" onClick={() => setOpenId(r.openOrderId)}>{tr('Its work order')}</button>}
                      {can.manage && !r.openOrderId && <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => routineOrder(r)}>{tr('Make a work order')}</button>}
                      {can.manage && <button type="button" className="pos-link" onClick={() => setRoutineForm({ routine: r })}>{tr('Edit')}</button>}
                      {can.manage && <button type="button" className="pos-link" onClick={() => routineArchive(r, true)}>{tr('Put it away')}</button>}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
          {routineLoose.length > 0 && (
            <div className="mw-rt-loose">
              <h4>{tr('Other routine work orders still open')}</h4>
              <ul>
                {routineLoose.map((o) => (
                  <li key={o.id}><button type="button" onClick={() => setOpenId(o.id)}>
                    <span className="mw-ref">{o.ref}</span>
                    <span className="mw-rt-loose-d">{o.description}{o.location ? ' · 📍 ' + o.location : ''}</span>
                    <StatusPill status={o.status} />
                  </button></li>
                ))}
              </ul>
            </div>
          )}
          {putAway.length > 0 && (
            <details className="mw-away">
              <summary>{tr('{n} routines put away', { n: putAway.length })}</summary>
              <ul>{putAway.map((r) => <li key={r.id}><span>{r.ref} {r.name}{r.description ? ' — ' + r.description : ''}</span>{can.manage && <button type="button" className="pos-link" onClick={() => routineArchive(r, false)}>{tr('Bring back')}</button>}</li>)}</ul>
            </details>
          )}
        </Section>
      )}

      {tab === 'billing' && (
        <Section title={tr('Billing')} sub={tr('Done jobs by the month they were done, with what each cost. Tick a job once it has been checked, as the sheet’s Audit column.')}
          action={<div className="mw-bill-acts">
            <label className="mw-check"><input type="checkbox" checked={billOnly} onChange={(e) => setBillOnly(e.target.checked)} /> {tr('Only not checked yet')}</label>
            <button type="button" className="btn btn-secondary" onClick={() => downloadCsv(billRows, 'maintenance-billing')}>⬇ {tr('Download CSV')}</button>
          </div>}>
          {!months.length ? <p className="mw-empty">{billOnly ? tr('Every done job is checked.') : tr('No done jobs yet.')}</p> : months.map((m) => {
            const cost = {};
            m.rows.forEach((o) => { if (o.actualCost !== null) cost[o.currency] = (cost[o.currency] || 0) + o.actualCost; });
            const left = m.rows.filter((o) => !o.audited).length;
            return (
              <div key={m.m} className="mw-month">
                <h4>{monthOf(m.m)} <small>{tr('{n} jobs', { n: m.rows.length })} · {moneyMap(cost)}{left ? ' · ' + tr('{n} to check', { n: left }) : ' · ✓'}</small></h4>
                <div className="mw-table-wrap">
                  <table className="mw-table">
                    <thead><tr><th>{tr('Completed')}</th><th>{tr('Place')}</th><th>{tr('Description')}</th><th>{tr('Kind')}</th><th>{tr('Done by')}</th><th className="is-num">{tr('Days taken')}</th><th className="is-num">{tr('Actual cost')}</th><th>{tr('Checked')}</th></tr></thead>
                    <tbody>
                      {m.rows.map((o) => (
                        <tr key={o.id} className="mw-row">
                          <td onClick={() => setOpenId(o.id)}>{fmtDate(o.completedOn)}</td>
                          <td onClick={() => setOpenId(o.id)}>{o.location}</td>
                          <td className="mw-desc" onClick={() => setOpenId(o.id)}>{o.description}</td>
                          <td onClick={() => setOpenId(o.id)}>{kindsIcon(o)} {kindsName(o)}</td>
                          <td onClick={() => setOpenId(o.id)}>{whoName(o.assignedTo)}</td>
                          <td className="is-num" onClick={() => setOpenId(o.id)}>{o.daysTaken === null ? '' : o.daysTaken}</td>
                          <td className="is-num" onClick={() => setOpenId(o.id)}>{o.actualCost !== null ? money(o.actualCost, o.currency) : ''}</td>
                          <td>{can.manage
                            ? <input type="checkbox" className="mw-audit" checked={o.audited} disabled={busy} onChange={(e) => audit(o, e.target.checked)} aria-label={tr('Checked for billing: {ref}', { ref: o.ref })} />
                            : o.audited ? '✓' : ''}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })}
        </Section>
      )}

      {presenting && <MaintenancePresent orders={orders} routines={data.routines} today={today} scopeName={can.seeAll ? tr('All places') : tr('My jobs')}
        onClose={() => setPresenting(false)} onOpen={(o) => setOpenId(o.id)} paused={!!job || !!form || !!routineForm || importing} />}
      {job && <JobPanel key={job.id + job.status} job={job} can={can} myId={myId} busy={busy} startWith={openDo} onAct={moveJob} onDelete={deleteJob} onEdit={(j) => { setOpenId(null); setOpenDo(null); setForm({ job: j }); }} onClose={() => { setOpenId(null); setOpenDo(null); }} />}
      {form && <JobForm job={form.job} can={can} myId={myId} employees={employees} places={places} busy={busy} onSave={saveJob} onClose={closeForm} />}
      {routineForm && <RoutineForm routine={routineForm.routine} employees={employees} places={places} busy={busy} onSave={saveRoutine} onClose={() => setRoutineForm(null)} />}
      {routineDoing && <RoutineDoneDialog routine={routineDoing} busy={busy} onDone={(body) => routineDone(routineDoing, body).catch(() => {})} onClose={() => setRoutineDoing(null)} />}
      {importing && <ImportSheet employees={employees} onClose={() => setImporting(false)} onDone={(r) => { setImporting(false); load(); say(tr('Imported: {a} jobs added, {u} brought up to date, {r} routines added.', { a: r.orders.added, u: r.orders.updated, r: r.routines.added })); }} />}
    </div>
  );
}
