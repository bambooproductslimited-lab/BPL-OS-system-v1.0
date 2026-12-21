import Photo, { useBlobUrl } from '../components/Photo';
import RowMenu from '../components/RowMenu';
import { fmtDate } from '../components/DashKit';
import { activeIntlLocale, tr } from '../lib/i18n.jsx';
import { codeLabel } from '../lib/codeLabels.js';
import { WO_OPEN, woStatusLabel, woStatuses } from '../lib/workOrders.js';
import { Faces, ForBadge, WeekTag, addDays, daysBetween, forName, isoDay, nextLabel, nextOf, pmOf } from './WorkOrdersFun.jsx';
import './WorkOrdersDays.css';

// Work orders as cards by day, laid out as Maintenance's Jobs to do
// (MaintenanceOrders.jsx): a heading for each day with its count, "Late"
// when work due that day is still open, and its WOs' statuses as dots; then
// a card for each WO — when (the day it is due, how late or how soon, its
// week), what it is, how far along, who it is for and who is on it, and the
// buttons to move it on or mark it done. An open WO sits under the day it
// is due (none yet: last); a finished one under the day it was finished.
// Or grouped by who it is for, or by project manager. Oldest day first
// unless "Newest first" is picked on the page.

// How far along: Discussing → Issued → In process → Ready for check →
// Completed; awaiting material and suspended sit where In process is.
// Marketing has one more: Scheduled to post, between For approval and Done.
function stepsOf() { return woStatuses().filter((s) => s !== 'awaiting_material' && s !== 'waiting' && s !== 'cancelled'); }
function stepOf(status, steps) { return status === 'awaiting_material' || status === 'waiting' ? 2 : Math.max(0, steps.indexOf(status)); }
const PRIORITY_RANK = { high: 0, medium: 1, low: 2 };
function dayOf(ts) { return ts ? isoDay(new Date(ts)) : null; }
function shortDay(iso) { return new Date(iso + 'T00:00').toLocaleDateString(activeIntlLocale(), { weekday: 'short', day: 'numeric', month: 'short' }); }
// The day a WO is under: open, the day it is due; finished, the day it was finished (or called off).
function dayKey(t) { return WO_OPEN(t) ? t.dueDate || null : dayOf(t.completedAt || t.cancelledAt) || t.dueDate || null; }

// When, in words, and how it sits with today.
function woWhen(t, today) {
  const day = dayKey(t);
  if (t.status === 'completed') {
    return { day: day ? shortDay(day) : woStatusLabel('completed'), due: t.onTime === false ? tr('Finished after the date due') : t.onTime ? tr('Finished on time') : woStatusLabel('completed'), tone: t.onTime === false ? 'warn' : 'done' };
  }
  if (t.status === 'cancelled') return { day: day ? shortDay(day) : '—', due: woStatusLabel('cancelled'), tone: 'none' };
  if (!t.dueDate) {
    const n = t.daysOpen || 0;
    return { day: tr('No date due'), due: n === 0 ? tr('issued today') : n === 1 ? tr('issued yesterday') : tr('issued {n} days ago', { n }), tone: 'none' };
  }
  const n = daysBetween(today, t.dueDate);
  return {
    day: shortDay(t.dueDate),
    due: n === 0 ? tr('Due today') : n === 1 ? tr('Due tomorrow') : n === -1 ? tr('1 day late') : n < 0 ? tr('Late by {n} days', { n: -n }) : tr('In {n} days', { n }),
    tone: n < 0 ? 'late' : n === 0 ? 'today' : 'soon'
  };
}

function Steps({ status }) {
  if (status === 'cancelled') return <span className="wd-cancelled">{woStatusLabel('cancelled')}</span>;
  const STEPS = stepsOf();
  const at = stepOf(status, STEPS);
  return (
    <ol className={'wd-steps is-' + status} aria-label={tr('How far along')}>
      {STEPS.map((st, i) => (
        <li key={st} className={i < at ? 'is-past' : i === at ? 'is-now' : ''} aria-current={i === at ? 'step' : undefined}>
          <i aria-hidden="true" /><span>{woStatusLabel(i === at ? status : st)}</span>
        </li>
      ))}
    </ol>
  );
}

// How many of each status, as coloured dots.
function StatusMix({ wos }) {
  const n = {};
  wos.forEach((t) => { n[t.status] = (n[t.status] || 0) + 1; });
  return <span className="wd-mix">{woStatuses().filter((s) => n[s]).map((s) => <span key={s} className={'is-' + s}><i aria-hidden="true" />{n[s]} {woStatusLabel(s).toLowerCase()}</span>)}</span>;
}

// The first photo of the finished work, small; the rest are counted.
function Thumb({ t, onOpen }) {
  const shots = t.donePhotos || [];
  const url = useBlobUrl(shots.length ? '/tasks/' + t.id + '/photos/' + shots[0].n : null);
  if (!shots.length) return null;
  return (
    <button type="button" className="wd-thumb" onClick={onOpen} aria-label={tr('Photos of the finished work')}>
      {url ? <img src={url} alt="" /> : <span aria-hidden="true">📷</span>}
      {shots.length > 1 && <b>+{shots.length - 1}</b>}
    </button>
  );
}

function Flame() {
  return (
    <span className="wo-flame" title={tr('{p} priority', { p: codeLabel('high') })}>
      <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12.5 2.5c.6 3.2-1.2 4.9-2.6 6.5C8.4 10.7 7 12.4 7 15a5 5 0 0 0 10 0c0-1.9-.8-3.4-1.7-4.6-.2 1.3-.9 2.3-1.9 2.8.3-3.3-.1-7.6-.9-10.7z" /></svg>
      {codeLabel('high')}
    </span>
  );
}

function DayCard({ t, today, canManage, menu, onOpen, onEdit, onStatus }) {
  const w = woWhen(t, today);
  const open = WO_OPEN(t);
  const next = nextOf(t.status);
  const who = forName(t);
  const pm = pmOf(t);
  const note = t.specification || t.description || t.process;
  const by = t.preparedByName || t.createdByName;
  return (
    <article className={'wd-card is-' + t.status + (t.overdue ? ' is-overdue' : '')}>
      <div className={'wd-when is-' + w.tone}>
        <strong>{w.day}</strong>
        <small>{w.due}</small>
        <WeekTag t={t} />
      </div>
      <div className="wd-main">
        <div className="wd-text">
          <h4><button type="button" className="wd-title" onClick={() => onOpen(t)}>
            <span className="wd-no">{t.number}</span> {t.title}
          </button></h4>
          <div className="wd-tags">
            <Steps status={t.status} />
            {t.priority === 'high' && <Flame />}
            {t.priority === 'low' && <span className="wd-prio is-low">{codeLabel('low')}</span>}
            {t.overdue && <span className="wd-late-tag">{tr('Overdue')}</span>}
          </div>
          <p className="wd-meta">
            {who && <span className="wd-for"><ForBadge name={who} />{who}</span>}
            {pm ? (
              <span className="wd-person" title={tr('Project manager: {name}', { name: pm })}>
                {t.projectManager ? <Photo id={t.projectManager.id} name={t.projectManager.name} photo={t.projectManager.photo} size={20} /> : null}
                {pm} <small>{tr('PM')}</small>
              </span>
            ) : <span className="wd-nobody">👤 {tr('No project manager yet')}</span>}
            {((t.assignees || []).length > 0 || t.teamNames) && <Faces people={t.assignees || []} size={20} max={4} extra={t.teamNames} />}
            {t.quantity && <span title={tr('Quantity')}>× <b>{t.quantity}</b></span>}
            {t.itemCode && <span>{t.itemCode}</span>}
            {t.projectName && t.projectName !== '—' && <span>📁 {t.projectName}</span>}
            {t.issuedOn && <span>🗓️ {by ? tr('issued by {name} on {date}', { name: by, date: fmtDate(t.issuedOn) }) : tr('issued {date}', { date: fmtDate(t.issuedOn) })}</span>}
            {open && t.daysOpen > 0 && <span>⏳ {t.daysOpen === 1 ? tr('open 1 day') : tr('open {n} days', { n: t.daysOpen })}</span>}
            {t.status === 'completed' && t.daysToClose !== null && <span>⏱️ {t.daysToClose === 0 ? tr('Done the same day') : t.daysToClose === 1 ? tr('took 1 day') : tr('took {n} days', { n: t.daysToClose })}</span>}
            {t.commentCount > 0 && <span>💬 {t.commentCount}</span>}
          </p>
          {note && <p className="wd-note">{note}</p>}
        </div>
        <Thumb t={t} onOpen={() => onOpen(t)} />
      </div>
      <div className="wd-acts">
        {open && next && next !== 'completed' && (
          <button type="button" className="btn btn-secondary" onClick={() => onStatus(t, next)} title={tr('Move to {status}', { status: woStatusLabel(next) })}>
            {next === 'in_progress' ? '▶ ' : ''}{nextLabel(t.status)}
          </button>
        )}
        {open && t.status !== 'discussing' && <button type="button" className="btn btn-primary" onClick={() => onStatus(t, 'completed')}>✓ {tr('Done…')}</button>}
        <button type="button" className="wd-link" onClick={() => onOpen(t)}>{tr('Open')}</button>
        {canManage && <button type="button" className="wd-link" onClick={() => onEdit(t)}>{tr('Edit')}</button>}
        <RowMenu actions={menu(t)} />
      </div>
    </article>
  );
}

// rows: the WOs to show (already filtered); group: 'day' | 'for' | 'pm';
// order: 'oldest' | 'newest'; limit: how many cards (onMore shows step more).
export default function WorkOrdersDays({ rows, today, order, group, onGroup, limit, step, onMore, canManage, menu, onOpen, onEdit, onStatus, onSay }) {
  const dir = order === 'newest' ? -1 : 1;
  // Day by day (no date: last); in a day, open before finished, high priority first, then by number.
  const byDay = (a, b) => {
    const x = dayKey(a), y = dayKey(b);
    if (x !== y) return !x ? 1 : !y ? -1 : (x < y ? -1 : 1) * dir;
    const oa = WO_OPEN(a) ? 0 : 1, ob = WO_OPEN(b) ? 0 : 1;
    return oa - ob || (PRIORITY_RANK[a.priority] ?? 1) - (PRIORITY_RANK[b.priority] ?? 1) || a.woNo - b.woNo;
  };
  const nameOf = (t) => (group === 'for' ? forName(t) : group === 'pm' ? pmOf(t) : '');
  // Who it is for A to Z, those not said last; project managers A to Z, those without one first.
  const byName = (a, b) => {
    const x = nameOf(a), y = nameOf(b);
    if (x === y) return byDay(a, b);
    if (!x) return group === 'pm' ? -1 : 1;
    if (!y) return group === 'pm' ? 1 : -1;
    return x.localeCompare(y);
  };
  const sorted = rows.slice().sort(group === 'day' ? byDay : byName);
  const shown = sorted.slice(0, limit);
  const keyOf = (t) => (group === 'day' ? dayKey(t) || '' : nameOf(t));
  // The whole of each group (for its count and dots), and the groups in the order shown.
  const whole = new Map();
  sorted.forEach((t) => { const k = keyOf(t); if (!whole.has(k)) whole.set(k, []); whole.get(k).push(t); });
  const groups = [];
  shown.forEach((t) => {
    const k = keyOf(t);
    const last = groups[groups.length - 1];
    if (last && last.k === k) last.wos.push(t); else groups.push({ k, wos: [t], all: whole.get(k) });
  });

  const dayTitle = (d) => {
    if (!d) return tr('No date due yet');
    const name = d === today ? tr('Today') : d === addDays(today, 1) ? tr('Tomorrow') : d === addDays(today, -1) ? tr('Yesterday')
      : new Date(d + 'T00:00').toLocaleDateString(activeIntlLocale(), { weekday: 'long' });
    return name + ' · ' + fmtDate(d);
  };
  const groupTitle = (g) => {
    if (group === 'day') return <>📅 {dayTitle(g.k)}</>;
    if (group === 'for') return g.k ? <><ForBadge name={g.k} /> {g.k}</> : <>🏢 {tr('Not said who it is for')}</>;
    const pm = g.all.find((t) => t.projectManager);
    return g.k ? <>{pm ? <Photo id={pm.projectManager.id} name={pm.projectManager.name} photo={pm.projectManager.photo} size={26} /> : '👤'} {g.k}</> : <>👤 {tr('No project manager yet')}</>;
  };
  const groupWords = (k) => (group === 'day' ? dayTitle(k) : k || (group === 'for' ? tr('Not said who it is for') : tr('No project manager yet')));
  const card = (t) => <DayCard key={t.id} t={t} today={today} canManage={canManage} menu={menu} onOpen={onOpen} onEdit={onEdit} onStatus={onStatus} />;

  function copy() {
    const text = tr('Work orders') + ' (' + fmtDate(today) + ')\n' + Array.from(whole.entries()).map(([k, wos]) => {
      const late = group === 'day' && k && k < today && wos.some(WO_OPEN);
      return '\n== ' + groupWords(k) + (late ? ' (' + tr('Late') + ')' : '') + ' ==\n' + wos.map((t) => '• ' + t.number + ' ' + t.title + ' — ' + woStatusLabel(t.status).toLowerCase()
        + (group !== 'for' && forName(t) ? ', ' + tr('for {name}', { name: forName(t) }) : '') + (group !== 'pm' && pmOf(t) ? ', ' + tr('PM') + ' ' + pmOf(t) : '')
        + (group !== 'day' && WO_OPEN(t) && t.dueDate ? ', ' + tr('due {date}', { date: fmtDate(t.dueDate) }) : '')).join('\n');
    }).join('\n');
    navigator.clipboard.writeText(text).then(() => onSay(tr('Copied: paste it in WhatsApp or an email.'))).catch(() => onSay(tr('Could not copy here: select the list and copy it by hand.')));
  }

  return (
    <div className="wd">
      <div className="wd-bar">
        <div className="wd-group" role="group" aria-label={tr('Group the work orders')}>
          {[['day', '📅', tr('By day')], ['for', '🏢', tr('By who it is for')], ['pm', '👤', tr('By project manager')]].map(([g, icon, label]) => (
            <button key={g} type="button" className={group === g ? 'is-on' : ''} aria-pressed={group === g} onClick={() => onGroup(g)}><span aria-hidden="true">{icon}</span> {label}</button>
          ))}
        </div>
        <button type="button" className="btn btn-secondary" onClick={copy}>📋 {tr('Copy as text')}</button>
      </div>
      <div className="wd-plan">
        {groups.map((g) => {
          const lateDay = group === 'day' && g.k && g.k < today && g.all.some(WO_OPEN);
          const late = g.all.filter((t) => t.overdue).length;
          const todo = g.wos.filter(WO_OPEN);
          const shut = g.wos.filter((t) => !WO_OPEN(t));
          return (
            <section key={g.k || 'none'} className={'wd-day' + (lateDay ? ' is-late' : '') + (group === 'day' && g.k === today ? ' is-today' : '')}>
              <h3 className="wd-day-title">
                {groupTitle(g)} <small>{g.all.length}</small>
                {lateDay && <span className="wd-late-tag">{tr('Late')}</span>}
                {group !== 'day' && late > 0 && <span className="wd-late-tag">{late === 1 ? tr('1 overdue') : tr('{n} overdue', { n: late })}</span>}
                <StatusMix wos={g.all} />
              </h3>
              {group === 'day' ? [['todo', tr('Still to do'), todo], ['done', tr('Finished'), shut]].filter(([, , list]) => list.length).map(([k, label, list]) => (
                <div key={k} className={'wd-part is-' + k}>
                  <h4 className="wd-part-title">{label} <small>{list.length}</small></h4>
                  <div className="wd-list">{list.map(card)}</div>
                </div>
              )) : <div className="wd-list">{g.wos.map(card)}</div>}
            </section>
          );
        })}
      </div>
      {sorted.length > shown.length && (
        <button type="button" className="btn btn-secondary wd-more" onClick={onMore}>
          {tr('Show {n} more of {total}', { n: Math.min(step, sorted.length - shown.length), total: sorted.length })}
        </button>
      )}
    </div>
  );
}
