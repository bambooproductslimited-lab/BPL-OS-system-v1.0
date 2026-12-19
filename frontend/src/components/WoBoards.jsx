import { useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import NavIcon from '../layout/navIcons';
import { useAuth } from '../auth/AuthContext';
import { tr, msg } from '../lib/i18n.jsx';
import './WoBoards.css';

// The kinds of work order under the one BPL WO entry in the menu
// (layout/navModel.js): all of them in one list (/work-orders), BPL's
// factory WOs (/tasks), property management's (/maintenance) and
// Marketing's (/marketing-wo). Each keeps its own address, so links in
// notifications and on phones still open it; this switch, at the top of
// each, moves between them.
const BOARDS = [
  { to: '/work-orders', label: msg('All'), icon: 'checklist' },
  { to: '/tasks', label: msg('BPL'), icon: 'toolbox' },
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

export function NewWoDialog({ onClose }) {
  const navigate = useNavigate();
  const { can } = useAuth();
  const kinds = KINDS.filter((k) => !k.manage || can('task.manage'));
  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog wob-new" role="dialog" aria-modal="true" aria-labelledby="wob-new-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="wob-new-title">{tr('New work order')}</h2>
        <p className="wob-new-ask">{tr('What kind of work order is it?')}</p>
        <div className="wob-new-kinds">
          {kinds.map((k) => (
            <button key={k.key} type="button" className={'wob-kind is-' + k.key} onClick={() => { onClose(); navigate(k.to); }}>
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
  const [choosing, setChoosing] = useState(false);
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
      <button type="button" className="btn btn-primary wob-new-btn" onClick={() => setChoosing(true)}>{tr('+ New WO')}</button>
      {choosing && <NewWoDialog onClose={() => setChoosing(false)} />}
    </div>
  );
}
