import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import WoBoards from '../components/WoBoards';
import { WorkshopOrders } from './WorkOrdersPage';
import MaintenanceOrders from './MaintenanceOrders';
import SearchInput, { matchesQuery } from '../components/SearchInput';
import { activeIntlLocale, tr } from '../lib/i18n.jsx';
import { WO_TYPES, WO_TYPE_KEYS, boardOfType, entityName, woStatusLabel } from '../lib/workOrders.js';
import { priorityName, statusName } from '../lib/maintenance.js';
import './AllWorkOrdersPage.css';

// Work orders: one page for every kind. The switch at the top
// (components/WoBoards.jsx) picks what is below it: All, every kind in one
// list (GET /api/tasks/all); or one kind's own board — the factory's and
// Marketing's (WorkOrdersPage.jsx WorkshopOrders) or property management's
// (MaintenanceOrders.jsx). The choice is ?type=… in the address; without
// one, all of them together. A row of the All list opens its WO on its board.
const PAGE = 100;

function readPref(key, fallback) { try { return localStorage.getItem(key) || fallback; } catch { return fallback; } }
function writePref(key, value) { try { localStorage.setItem(key, value); } catch { /* remembered for this visit only */ } }
function day(iso) { return iso ? new Date(iso + 'T00:00:00Z').toLocaleDateString(activeIntlLocale(), { day: 'numeric', month: 'short', timeZone: 'UTC' }) : '—'; }
function statusOf(x) { return x.kind === 'property' ? statusName(x.status) : woStatusLabel(x.status, boardOfType(x.kind)); }
function linkOf(x) {
  if (x.kind === 'property') return '/work-orders?type=property&job=' + x.id;
  return '/work-orders?type=' + x.kind + '&open=' + x.id;
}
function validType(t) { return WO_TYPE_KEYS.includes(t) ? t : null; }

export default function AllWorkOrdersPage() {
  const { session } = useAuth();
  const myId = session && session.employee ? session.employee.id : null;
  const [params, setParams] = useSearchParams();
  // Kept here as well as in the address: the boards tidy their own
  // ?open=, ?new= … away once used, and the kind stays as it is.
  const [type, setType] = useState(() => validType(params.get('type')) || 'all');
  useEffect(() => {
    const t = validType(params.get('type')) || (params.get('made') ? 'all' : null);
    if (t && t !== type) setType(t);
  }, [params]); // eslint-disable-line react-hooks/exhaustive-deps
  function pick(t) {
    setType(t);
    if (t !== type || params.toString() !== 'type=' + t) setParams({ type: t });
  }
  // How many are open of each kind, for the switch; again on each change of kind.
  const [counts, setCounts] = useState(null);
  useEffect(() => {
    let live = true;
    api.get('/tasks/all?scope=all').then((d) => {
      if (!live) return;
      const c = { all: 0 };
      WO_TYPES.forEach((t) => { c[t.key] = 0; });
      d.items.forEach((x) => { if (x.open) { c.all += 1; c[x.kind] = (c[x.kind] || 0) + 1; } });
      setCounts(c);
    }).catch(() => { /* the switch shows its hints instead */ });
    return () => { live = false; };
  }, [type]);
  return (
    <>
      <WoBoards type={type} counts={counts} onPick={pick} />
      {type === 'all' && <AllList />}
      {type === 'factory' && <WorkshopOrders key="bpl" board="bpl" />}
      {type === 'marketing' && <WorkshopOrders key="marketing" board="marketing" />}
      {type === 'garden' && <WorkshopOrders key="garden" board="garden" />}
      {type === 'starbar' && <WorkshopOrders key="starbar" board="starbar" />}
      {type === 'property' && <MaintenanceOrders myId={myId} />}
    </>
  );
}

// All: every kind in one list.
function AllList() {
  const navigate = useNavigate();
  // ?made=<ref>: back from a board's New WO form, started here. Everything I
  // can see, of every kind, so the new one is in the list; it is marked.
  const [params, setParams] = useSearchParams();
  const [made, setMade] = useState(() => params.get('made') || '');
  const [scope, setScope] = useState(() => (made || readPref('bos.allWoScope', 'all') === 'all' ? 'all' : 'mine'));
  useEffect(() => {
    const ref = params.get('made');
    if (!ref) return;
    setMade(ref); setScope('all'); setShow('open'); setQ('');
    setParams({ type: 'all' }, { replace: true });
  }, [params]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!made) return undefined;
    const t = setTimeout(() => setMade(''), 8000);
    return () => clearTimeout(t);
  }, [made]);
  const [show, setShow] = useState('open');
  const [q, setQ] = useState('');
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [shown, setShown] = useState(PAGE);

  useEffect(() => {
    let live = true;
    setData(null); setError(null);
    api.get('/tasks/all?scope=' + scope).then((d) => { if (live) setData(d); }).catch((e) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [scope]);

  const items = useMemo(() => (data ? data.items : []), [data]);
  const rows = items.filter((x) =>
    (show === 'all' || (show === 'open') === x.open) &&
    (!q || matchesQuery(q, x.ref, x.title, x.forWhom, x.people.join(' '))));

  function pickScope(s) { setScope(s); writePref('bos.allWoScope', s); setShown(PAGE); }

  return (
    <div className="awo">
        {data && data.summary && <OutstandingDashboard summary={data.summary} onOpen={(kind) => navigate('/work-orders?type=' + kind)} />}
        <div className="awo-tools">
          <span className="awo-count">{data ? (rows.length === 1 ? tr('1 work order') : tr('{n} work orders', { n: rows.length })) : ''}</span>
          <div className="awo-right">
            <select className="awo-select" value={show} onChange={(e) => { setShow(e.target.value); setShown(PAGE); }} aria-label={tr('Show')}>
              <option value="open">{tr('Open')}</option>
              <option value="done">{tr('Finished')}</option>
              <option value="all">{tr('Open and finished')}</option>
            </select>
            <select className="awo-select" value={scope} onChange={(e) => pickScope(e.target.value)} aria-label={tr('Whose')}>
              <option value="mine">{tr('Mine')}</option>
              <option value="all">{tr('Everyone I can see')}</option>
            </select>
            <SearchInput value={q} onChange={(v) => { setQ(v); setShown(PAGE); }} placeholder={tr('Find a WO, title, place or person')} />
          </div>
        </div>

        {made && <div className="awo-made" role="status">✅ {tr('{ref} added.', { ref: made })}</div>}
        {error && <div className="alert alert-error">{error}</div>}
        {!data && !error && <p className="awo-muted">{tr('Loading…')}</p>}
        {data && !rows.length && <p className="awo-empty">{tr('No work orders here.')}</p>}

        {rows.length > 0 && (
          <div className="awo-table-wrap">
            <table className="awo-table">
              <thead>
                <tr>
                  <th>{tr('WO')}</th><th>{tr('Entity')}</th><th>{tr('What')}</th><th>{tr('Status')}</th>
                  <th>{tr('Priority')}</th><th>{tr('Who')}</th><th>{tr('Due')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, shown).map((x) => (
                  <tr key={x.kind + x.id} className={(x.overdue ? 'is-late' : '') + (made && x.ref === made ? ' is-new' : '')} tabIndex={0} onClick={() => navigate(linkOf(x))} onKeyDown={(e) => { if (e.key === 'Enter') navigate(linkOf(x)); }}>
                    <td className="awo-ref">{x.ref}</td>
                    <td><span className={'awo-type is-' + x.kind}>{entityName(x.kind)}</span></td>
                    <td className="awo-what"><span>{x.title}</span>{x.forWhom && <small>{x.forWhom}</small>}</td>
                    <td><span className={'awo-status is-' + x.status}>{statusOf(x)}</span></td>
                    <td>{x.priority ? priorityName(x.priority) : '—'}</td>
                    <td className="awo-who">{x.people.length ? x.people.join(', ') : '—'}</td>
                    <td className="awo-due">{x.open ? day(x.dueDate) : day(x.doneOn)}{x.overdue && <small>{tr('Late')}</small>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {rows.length > shown && <button type="button" className="btn btn-secondary awo-more" onClick={() => setShown(shown + PAGE)}>{tr('Show more ({n} left)', { n: rows.length - shown })}</button>}
    </div>
  );
}

// Everything outstanding, entity by entity: how many are open, late, due
// in the next 7 days and ready to be checked (GET /api/tasks/all's summary).
// A card opens that entity's own board.
function OutstandingDashboard({ summary, onOpen }) {
  const t = summary.total;
  return (
    <section className="awo-dash" aria-label={tr('Outstanding work orders')}>
      <div className="awo-dash-total">
        <b>{t.open}</b><span>{t.open === 1 ? tr('open work order') : tr('open work orders')}</span>
        <small>{tr('{late} late · {week} due in 7 days · {check} to check', { late: t.late, week: t.dueThisWeek, check: t.forCheck })}</small>
      </div>
      {summary.entities.map((e) => (
        <button key={e.kind} type="button" className={'awo-dash-card is-' + e.kind + (e.late ? ' has-late' : '')} onClick={() => onOpen(e.kind)}>
          <span className="awo-dash-name">{entityName(e.kind)}</span>
          <b className="awo-dash-n">{e.open}</b>
          <span className="awo-dash-facts">
            <span className={e.late ? 'is-bad' : ''}>{tr('{n} late', { n: e.late })}</span>
            <span>{tr('{n} due in 7 days', { n: e.dueThisWeek })}</span>
            {e.kind !== 'property' && <span>{tr('{n} to check', { n: e.forCheck })}</span>}
          </span>
        </button>
      ))}
    </section>
  );
}
