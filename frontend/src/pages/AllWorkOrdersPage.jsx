import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api/client';
import WoBoards from '../components/WoBoards';
import SearchInput, { matchesQuery } from '../components/SearchInput';
import { activeIntlLocale, tr, msg } from '../lib/i18n.jsx';
import { woStatusLabel } from '../lib/workOrders.js';
import { priorityName, statusName } from '../lib/maintenance.js';
import './AllWorkOrdersPage.css';

// BPL WO → All: every kind of work order in one list (GET /api/tasks/all),
// with a Type filter. A row opens the WO on its own board.
const TYPES = [
  { key: '', label: msg('All types') },
  { key: 'factory', label: msg('Factory') },
  { key: 'property', label: msg('Property') },
  { key: 'marketing', label: msg('Marketing') }
];
const TYPE_NAME = { factory: msg('Factory'), property: msg('Property'), marketing: msg('Marketing') };
const PAGE = 100;

function readPref(key, fallback) { try { return localStorage.getItem(key) || fallback; } catch { return fallback; } }
function writePref(key, value) { try { localStorage.setItem(key, value); } catch { /* remembered for this visit only */ } }
function day(iso) { return iso ? new Date(iso + 'T00:00:00Z').toLocaleDateString(activeIntlLocale(), { day: 'numeric', month: 'short', timeZone: 'UTC' }) : '—'; }
function statusOf(x) { return x.kind === 'property' ? statusName(x.status) : woStatusLabel(x.status, x.kind); }
function linkOf(x) {
  if (x.kind === 'property') return '/maintenance?job=' + x.id;
  return (x.kind === 'marketing' ? '/marketing-wo' : '/tasks') + '?open=' + x.id;
}

export default function AllWorkOrdersPage() {
  const navigate = useNavigate();
  // ?made=<ref>: back from a board's New WO form, started here. Everything I
  // can see, of every type, so the new one is in the list; it is marked.
  const [params, setParams] = useSearchParams();
  const [made, setMade] = useState(() => params.get('made') || '');
  const [scope, setScope] = useState(() => (made || readPref('bos.allWoScope', 'mine') === 'all' ? 'all' : 'mine'));
  const [type, setType] = useState(() => (made ? '' : readPref('bos.allWoType', '')));
  useEffect(() => {
    const ref = params.get('made');
    if (!ref) return;
    setMade(ref); setScope('all'); setType(''); setShow('open'); setQ('');
    setParams({}, { replace: true });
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
  const counts = useMemo(() => {
    const c = { '': 0, factory: 0, property: 0, marketing: 0 };
    items.forEach((x) => { if (show === 'all' || (show === 'open') === x.open) { c[''] += 1; c[x.kind] += 1; } });
    return c;
  }, [items, show]);
  const rows = items.filter((x) =>
    (!type || x.kind === type) &&
    (show === 'all' || (show === 'open') === x.open) &&
    (!q || matchesQuery(q, x.ref, x.title, x.forWhom, x.people.join(' '))));

  function pickScope(s) { setScope(s); writePref('bos.allWoScope', s); setShown(PAGE); }
  function pickType(t) { setType(t); writePref('bos.allWoType', t); setShown(PAGE); }

  return (
    <>
      <WoBoards />
      <div className="awo">
        <div className="awo-tools">
          <div className="awo-types" role="group" aria-label={tr('Type')}>
            {TYPES.map((t) => (
              <button key={t.key || 'all'} type="button" className={'awo-chip' + (type === t.key ? ' is-on' : '') + (t.key ? ' is-' + t.key : '')} aria-pressed={type === t.key} onClick={() => pickType(t.key)}>
                {tr(t.label)} <span className="awo-n">{counts[t.key]}</span>
              </button>
            ))}
          </div>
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
                  <th>{tr('WO')}</th><th>{tr('Type')}</th><th>{tr('What')}</th><th>{tr('Status')}</th>
                  <th>{tr('Priority')}</th><th>{tr('Who')}</th><th>{tr('Due')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, shown).map((x) => (
                  <tr key={x.kind + x.id} className={(x.overdue ? 'is-late' : '') + (made && x.ref === made ? ' is-new' : '')} tabIndex={0} onClick={() => navigate(linkOf(x))} onKeyDown={(e) => { if (e.key === 'Enter') navigate(linkOf(x)); }}>
                    <td className="awo-ref">{x.ref}</td>
                    <td><span className={'awo-type is-' + x.kind}>{tr(TYPE_NAME[x.kind])}</span></td>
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
    </>
  );
}
