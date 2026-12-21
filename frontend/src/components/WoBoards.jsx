import { useCallback, useEffect, useRef, useState } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import NavIcon from '../layout/navIcons';
import { useAuth } from '../auth/AuthContext';
import { tr, msg } from '../lib/i18n.jsx';
import './WoBoards.css';

// The kinds of work order under the one BPL WO entry in the menu
// (layout/navModel.js): all of them in one list (/work-orders), the
// factory's (/tasks), property management's (/maintenance) and
// Marketing's (/marketing-wo). Each keeps its own address, so links in
// notifications and on phones still open it; this switch, at the top of
// each, moves between them. The tabs use the same names as the New WO
// chooser and the All list's Type filter: Factory, Property, Marketing.
const BOARDS = [
  { to: '/work-orders', label: msg('All'), icon: 'checklist' },
  { to: '/tasks', label: msg('Factory'), icon: 'toolbox' },
  { to: '/maintenance', label: msg('Property Mgmt.'), icon: 'gear' },
  { to: '/marketing-wo', label: msg('Marketing'), icon: 'megaphone' }
];

// The one "+ New WO": first what kind it is, then that kind's own form.
// Factory and Marketing WOs are issued by those who plan work
// (task.manage); anyone may ask Property for a job.
const KINDS = [
  { key: 'factory', to: '/tasks?new=1', label: msg('Factory'), hint: msg('Something to make or fix in the BPL workshop.'), icon: 'toolbox', manage: true },
  { key: 'property', to: '/maintenance?new=1', label: msg('Property'), hint: msg('A job around our places: repairs, maintenance, IT.'), icon: 'gear', manage: false },
  { key: 'marketing', to: '/marketing-wo?new=1', label: msg('Marketing'), hint: msg('Design, posts, campaigns and customer follow-up.'), icon: 'megaphone', manage: true }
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

export default function WoBoards() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { can } = useAuth();
  const [choosing, setChoosing] = useState(false);
  const closeChooser = useCallback(() => setChoosing(false), []);
  const kinds = KINDS.filter((k) => !k.manage || can('task.manage'));
  // Started from the All list: the board sends you back there afterwards.
  function go(k) {
    setChoosing(false);
    navigate(k.to + (pathname === '/work-orders' ? '&from=all' : ''));
  }
  // Only one kind open to you (staff ask Property for a job): no question to ask.
  function start() { if (kinds.length === 1) go(kinds[0]); else setChoosing(true); }
  return (
    <div className="wob-bar">
      <nav className="wob-tabs" aria-label={tr('Work orders')}>
        {BOARDS.map((b) => (
          <NavLink key={b.to} to={b.to} className={({ isActive }) => 'wob-tab' + (isActive ? ' is-on' : '')}>
            <NavIcon name={b.icon} />
            <span>{tr(b.label)}</span>
          </NavLink>
        ))}
      </nav>
      <button type="button" className="btn btn-primary wob-new-btn" onClick={start}>{kinds.length === 1 && !kinds[0].manage ? tr('+ Ask for a job') : tr('+ New WO')}</button>
      {choosing && <NewWoDialog kinds={kinds} onPick={go} onClose={closeChooser} />}
    </div>
  );
}
