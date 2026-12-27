import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import NavIcon from '../layout/navIcons';
import { useAuth } from '../auth/AuthContext';
import { tr, msg } from '../lib/i18n.jsx';
import { WO_TYPES } from '../lib/workOrders.js';
import './WoBoards.css';

// Work orders is one page (pages/AllWorkOrdersPage.jsx, /work-orders) with
// a big button for each kind to tap: All of them in one list, the
// factory's, property management's and Marketing's. The choice is
// ?type=… in the address, so a link opens the right one; the old
// addresses (/tasks, /maintenance, /marketing-wo) are sent on here.

// The one "+ New WO": first which entity it is for (there is no default:
// it has to be picked), then that entity's own form. BPL's, Marketing's,
// Bamboo Garden's and Star Bar's WOs are issued by those who plan work
// (task.manage); anyone may ask Property Management for a job.
const KINDS = [
  { key: 'factory', to: '/work-orders?type=factory&new=1', label: msg('BPL'), hint: msg('Something to make or fix in the BPL factory workshop.'), icon: 'toolbox', manage: true },
  { key: 'property', to: '/work-orders?type=property&new=1', label: msg('Property Management'), hint: msg('A job around our places: repairs, maintenance, IT.'), icon: 'gear', manage: false },
  { key: 'marketing', to: '/work-orders?type=marketing&new=1', label: msg('Marketing'), hint: msg('Design, posts, campaigns and customer follow-up.'), icon: 'megaphone', manage: true },
  { key: 'garden', to: '/work-orders?type=garden&new=1', label: msg('Bamboo Garden'), hint: msg('A job for the Bamboo Garden restaurant.'), icon: 'leaf', manage: true },
  { key: 'starbar', to: '/work-orders?type=starbar&new=1', label: msg('Star Bar'), hint: msg('A job for the Star Bar restaurant.'), icon: 'utensils', manage: true }
];

function NewWoDialog({ kinds, onPick, onClose }) {
  const first = useRef(null);
  useEffect(() => {
    if (first.current) first.current.focus();
    function onKey(e) { if (e.key === 'Escape') onClose(); }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog wob-new" role="dialog" aria-modal="true" aria-labelledby="wob-new-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="wob-new-title">{tr('New work order')}</h2>
        <p className="wob-new-ask">{tr('Which entity is the work order for?')}</p>
        <div className="wob-new-kinds">
          {kinds.map((k, i) => (
            <button key={k.key} ref={i === 0 ? first : null} type="button" className={'wob-kind is-' + k.key} onClick={() => onPick(k)}>
              <span className="wob-kind-icon"><NavIcon name={k.icon} /></span>
              <span className="wob-kind-words"><b>{tr(k.label)}</b><small>{tr(k.hint)}</small></span>
            </button>
          ))}
        </div>
        <div className="dialog-actions"><button type="button" className="btn btn-secondary" onClick={onClose}>{tr('Cancel')}</button></div>
      </div>
    </div>
  );
}

// The filter: one button saying what is shown (All, at first: every kind
// together); pressed, it opens the list of kinds to pick from, each with
// how many are open. Beside it the one "+ New WO". type is the kind on
// screen; counts, open WOs per kind (null while they load).
export default function WoBoards({ type, counts, onPick }) {
  const navigate = useNavigate();
  const { can } = useAuth();
  const [choosing, setChoosing] = useState(false);
  const closeChooser = useCallback(() => setChoosing(false), []);
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  const btn = useRef(null);
  const kinds = KINDS.filter((k) => !k.manage || can('task.manage'));
  const now = WO_TYPES.find((t) => t.key === type) || WO_TYPES[0];
  // Started from the All list: the board sends you back there afterwards.
  function go(k) {
    setChoosing(false);
    navigate(k.to + (type === 'all' ? '&from=all' : ''));
  }
  // Only one kind open to you (staff ask Property for a job): no question to ask.
  function start() { if (kinds.length === 1) go(kinds[0]); else setChoosing(true); }
  function countOf(key) { const n = counts ? counts[key] || 0 : null; return n === null ? '' : n === 1 ? tr('1 open') : tr('{n} open', { n }); }
  function choose(key) { setOpen(false); onPick(key); if (btn.current) btn.current.focus(); }
  // Open: the one shown has the focus; a click outside or Escape closes it.
  useEffect(() => {
    if (!open) return undefined;
    const on = box.current && box.current.querySelector('.wob-item[aria-selected="true"]');
    if (on) on.focus();
    function away(e) { if (box.current && !box.current.contains(e.target)) setOpen(false); }
    function esc(e) { if (e.key === 'Escape') { setOpen(false); if (btn.current) btn.current.focus(); } }
    document.addEventListener('mousedown', away);
    document.addEventListener('touchstart', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('touchstart', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  // Up and down move through the list.
  function onListKey(e) {
    const items = Array.from(box.current.querySelectorAll('.wob-item'));
    const at = items.indexOf(document.activeElement);
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    items[(at + step + items.length) % items.length].focus();
  }
  return (
    <div className="wob-bar">
      <div className="wob-filter" ref={box}>
        <button type="button" ref={btn} className={'wob-filter-btn is-' + now.key + (open ? ' is-open' : '')} aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen(!open)}
          onKeyDown={(e) => { if (e.key === 'ArrowDown' && !open) { e.preventDefault(); setOpen(true); } }}>
          <span className="wob-filter-icon"><NavIcon name={now.icon} /></span>
          <span className="wob-filter-words"><small>{tr('Showing')}</small><b>{type === 'all' ? tr('All work orders') : tr(now.label)}</b></span>
          {counts && <span className="wob-filter-n">{counts[now.key] || 0}</span>}
          <svg className="wob-filter-caret" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
        </button>
        {open && (
          <div className="wob-menu" role="listbox" aria-label={tr('Which work orders?')} onKeyDown={onListKey}>
            {WO_TYPES.map((t) => (
              <button key={t.key} type="button" role="option" aria-selected={type === t.key} className={'wob-item is-' + t.key + (type === t.key ? ' is-on' : '')} onClick={() => choose(t.key)}>
                <span className="wob-item-icon"><NavIcon name={t.icon} /></span>
                <span className="wob-item-words"><b>{tr(t.label)}</b><small>{tr(t.hint)}</small></span>
                <span className="wob-item-n">{countOf(t.key)}</span>
                <span className="wob-item-tick" aria-hidden="true">{type === t.key && <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      <button type="button" className="btn btn-primary wob-new-btn" onClick={start}>{kinds.length === 1 && !kinds[0].manage ? tr('+ Ask for a job') : tr('+ New WO')}</button>
      {choosing && <NewWoDialog kinds={kinds} onPick={go} onClose={closeChooser} />}
    </div>
  );
}
