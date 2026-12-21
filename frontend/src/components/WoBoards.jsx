import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import NavIcon from '../layout/navIcons';
import { useAuth } from '../auth/AuthContext';
import { tr, msg } from '../lib/i18n.jsx';
import { WO_TYPES, WO_TYPE_KEYS } from '../lib/workOrders.js';
import './WoBoards.css';

// Work orders is one page (pages/AllWorkOrdersPage.jsx, /work-orders) with
// a big button for each kind to tap: All of them in one list, the
// factory's, property management's and Marketing's. The choice is
// ?type=… in the address, so a link opens the right one; the old
// addresses (/tasks, /maintenance, /marketing-wo) are sent on here.

// The one "+ New WO": first what kind it is, then that kind's own form.
// Factory and Marketing WOs are issued by those who plan work
// (task.manage); anyone may ask Property for a job.
const KINDS = [
  { key: 'factory', to: '/work-orders?type=factory&new=1', label: msg('Factory'), hint: msg('Something to make or fix in the BPL workshop.'), icon: 'toolbox', manage: true },
  { key: 'property', to: '/work-orders?type=property&new=1', label: msg('Property'), hint: msg('A job around our places: repairs, maintenance, IT.'), icon: 'gear', manage: false },
  { key: 'marketing', to: '/work-orders?type=marketing&new=1', label: msg('Marketing'), hint: msg('Design, posts, campaigns and customer follow-up.'), icon: 'megaphone', manage: true }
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
        <p className="wob-new-ask">{tr('What kind of work order is it?')}</p>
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

// The switch: a big button per kind, with how many are open, and the one
// "+ New WO". type is the kind on screen; counts, open WOs per kind (null
// while they load).
export default function WoBoards({ type, counts, onPick }) {
  const navigate = useNavigate();
  const { can } = useAuth();
  const [choosing, setChoosing] = useState(false);
  const closeChooser = useCallback(() => setChoosing(false), []);
  const kinds = KINDS.filter((k) => !k.manage || can('task.manage'));
  // Started from the All list: the board sends you back there afterwards.
  function go(k) {
    setChoosing(false);
    navigate(k.to + (type === 'all' ? '&from=all' : ''));
  }
  // Only one kind open to you (staff ask Property for a job): no question to ask.
  function start() { if (kinds.length === 1) go(kinds[0]); else setChoosing(true); }
  function onKey(e) {
    // Arrow keys move between the buttons, as in any group of choices.
    const at = WO_TYPE_KEYS.indexOf(type);
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = WO_TYPE_KEYS[(at + step + WO_TYPE_KEYS.length) % WO_TYPE_KEYS.length];
    onPick(next);
    const el = e.currentTarget.querySelector('[data-type="' + next + '"]');
    if (el) el.focus();
  }
  return (
    <div className="wob-bar">
      <div className="wob-head">
        <span className="wob-ask">{tr('Which work orders?')}</span>
        <button type="button" className="btn btn-primary wob-new-btn" onClick={start}>{kinds.length === 1 && !kinds[0].manage ? tr('+ Ask for a job') : tr('+ New WO')}</button>
      </div>
      <div className="wob-pick" role="radiogroup" aria-label={tr('Which work orders?')} onKeyDown={onKey}>
        {WO_TYPES.map((t) => {
          const on = type === t.key;
          const n = counts ? counts[t.key] || 0 : null;
          return (
            <button key={t.key} type="button" role="radio" aria-checked={on} tabIndex={on ? 0 : -1} data-type={t.key}
              className={'wob-opt is-' + t.key + (on ? ' is-on' : '')} onClick={() => onPick(t.key)}>
              <span className="wob-opt-icon"><NavIcon name={t.icon} /></span>
              <span className="wob-opt-words">
                <b>{tr(t.label)}</b>
                <small>{n === null ? tr(t.hint) : n === 1 ? tr('1 open') : tr('{n} open', { n })}</small>
              </span>
              {on && <span className="wob-opt-tick" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5" /></svg></span>}
            </button>
          );
        })}
      </div>
      {choosing && <NewWoDialog kinds={kinds} onPick={go} onClose={closeChooser} />}
    </div>
  );
}
